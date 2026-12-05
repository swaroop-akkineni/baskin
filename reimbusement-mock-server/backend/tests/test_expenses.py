import io
import unittest
from datetime import datetime, timedelta
from unittest.mock import MagicMock

from bson import ObjectId
from PIL import Image
from pymongo.errors import ConnectionFailure
from pymongo.results import InsertOneResult

from app import create_app


def image_bytes(format="PNG", size=(24, 32), mode="RGB"):
    buffer = io.BytesIO()
    Image.new(mode, size, "white").save(buffer, format=format)
    return buffer.getvalue()


class ExpenseTests(unittest.TestCase):
    def setUp(self):
        self.collection = MagicMock()
        # PyMongo collections deliberately reject truth-value checks.
        self.collection.__bool__.side_effect = NotImplementedError
        self.collection.insert_one.side_effect = lambda doc: InsertOneResult(doc["_id"], True)
        self.client = create_app(collection=self.collection).test_client()

    def upload(self, receipt, category="gym", filename="receipt.png", mime="image/png"):
        response = self.client.post("/api/expenses", data={
            "category": category,
            "receipt": (io.BytesIO(receipt), filename, mime),
        })
        response.request.input_stream.close()
        return response

    def assert_error(self, response, status, code):
        self.assertEqual(response.status_code, status, response.get_data(as_text=True))
        error = response.get_json()["error"]
        self.assertEqual(error["code"], code)
        self.assertIsInstance(error["message"], str)
        self.assertTrue(error["message"].strip())

    def test_submit_saves_image_and_get_returns_only_metadata(self):
        receipt = image_bytes()
        response = self.upload(receipt)
        self.assertEqual(response.status_code, 201)
        self.collection.insert_one.assert_called_once()
        doc = self.collection.insert_one.call_args.args[0]
        self.assertIsInstance(doc["_id"], ObjectId)
        self.assertIsInstance(doc["submitted_at"], datetime)
        self.assertEqual(doc["submitted_at"].utcoffset(), timedelta(0))
        self.assertEqual(doc["status"], "submitted")
        self.assertEqual(doc["category"], "gym")
        self.assertEqual(doc["receipt"]["data"], receipt)
        self.assertEqual(doc["receipt"]["content_type"], "image/png")
        self.assertEqual(doc["receipt"]["size_bytes"], len(receipt))

        metadata = response.get_json()
        self.assertEqual(set(metadata), {"id", "category", "status", "submitted_at", "receipt"})
        self.assertEqual(metadata["id"], str(doc["_id"]))
        self.assertEqual(metadata["status"], "submitted")
        self.assertEqual(metadata["category"], "gym")
        self.assertTrue(metadata["submitted_at"].endswith("Z"))
        self.assertEqual(metadata["receipt"], {"size_bytes": len(receipt), "content_type": "image/png"})
        path = "/api/expenses/" + metadata["id"]
        self.assertEqual(response.headers["Location"], path)

        self.collection.find_one.return_value = {**doc, "receipt": metadata["receipt"]}
        fetched = self.client.get(path)
        self.assertEqual(fetched.status_code, 200)
        self.assertEqual(fetched.get_json(), metadata)
        self.collection.find_one.assert_called_once_with({"_id": doc["_id"]}, {"receipt.data": 0})

    def test_accepts_jpeg_and_remaining_categories(self):
        receipt = image_bytes("JPEG")
        for category in ("wellness", "education"):
            with self.subTest(category=category):
                response = self.upload(receipt, category, "receipt.jpg", "image/jpeg")
                self.assertEqual(response.status_code, 201)
                self.assertEqual(response.get_json()["receipt"]["content_type"], "image/jpeg")
                self.assertEqual(response.get_json()["category"], category)

    def test_invalid_or_missing_fields_are_never_stored(self):
        self.assert_error(self.upload(image_bytes(), category="travel"), 400, "invalid_category")
        self.assert_error(self.upload(image_bytes(), category=""), 400, "invalid_category")
        missing_receipt = self.client.post("/api/expenses", data={"category": "gym"},
                                           content_type="multipart/form-data")
        self.assert_error(missing_receipt, 400, "invalid_receipt")
        self.assert_error(self.upload(b""), 400, "invalid_receipt")
        self.assert_error(self.upload(b"\x89PNG\r\n\x1a\ntruncated"), 400, "invalid_receipt")
        self.assert_error(self.upload(image_bytes("JPEG")[:-6], filename="receipt.jpg", mime="image/jpeg"),
                          400, "invalid_receipt")
        self.collection.insert_one.assert_not_called()

    def test_requires_supported_image_and_matching_content_type(self):
        self.assert_error(self.upload(image_bytes("GIF"), filename="receipt.gif", mime="image/gif"),
                          415, "unsupported_media_type")
        self.assert_error(self.upload(image_bytes("JPEG"), filename="receipt.png", mime="image/png"),
                          415, "unsupported_media_type")
        self.assert_error(self.client.post("/api/expenses", json={"category": "wellness"}),
                          415, "unsupported_media_type")
        self.collection.insert_one.assert_not_called()

    def test_rejects_file_over_five_mebibytes(self):
        png = image_bytes()
        receipt = png.ljust(5 * 1024 * 1024 + 1, b"\0")
        self.assert_error(self.upload(receipt), 413, "receipt_too_large")
        self.collection.insert_one.assert_not_called()

    def test_accepts_file_at_five_mebibyte_limit(self):
        receipt = image_bytes().ljust(5 * 1024 * 1024, b"\0")
        response = self.upload(receipt)
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.get_json()["receipt"]["size_bytes"], len(receipt))

    def test_rejects_image_over_pixel_limit(self):
        receipt = image_bytes(size=(5000, 5000), mode="1")
        self.assertLess(len(receipt), 5 * 1024 * 1024)
        self.assert_error(self.upload(receipt), 413, "receipt_too_large")
        self.collection.insert_one.assert_not_called()

    def test_malformed_and_unknown_ids(self):
        self.assert_error(self.client.get("/api/expenses/no-such-id"), 400, "invalid_expense_id")
        self.collection.find_one.assert_not_called()
        self.collection.find_one.return_value = None
        self.assert_error(self.client.get("/api/expenses/" + str(ObjectId())), 404, "expense_not_found")

    def test_unavailable_database_returns_retryable_error(self):
        details = "private database connection details"
        self.collection.insert_one.side_effect = ConnectionFailure(details)
        self.collection.find_one.side_effect = ConnectionFailure(details)
        for response in (self.upload(image_bytes()), self.client.get("/api/expenses/" + str(ObjectId()))):
            self.assert_error(response, 503, "database_unavailable")
            self.assertNotIn(details, response.get_data(as_text=True))
