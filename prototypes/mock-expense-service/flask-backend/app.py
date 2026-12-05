import os
from datetime import datetime, timezone
from io import BytesIO

from bson import ObjectId
from flask import Flask, request, url_for
from PIL import Image
from pymongo import MongoClient
from pymongo.errors import PyMongoError
from pymongo.write_concern import WriteConcern
from werkzeug.exceptions import BadRequest, RequestEntityTooLarge


CATEGORIES = {"wellness", "gym", "education"}
IMAGE_TYPES = {"PNG": "image/png", "JPEG": "image/jpeg"}
MAX_RECEIPT_BYTES = 5 * 1024 * 1024
MAX_RECEIPT_PIXELS = 24_000_000


def expense_metadata(expense):
    receipt = expense["receipt"]
    submitted_at = expense["submitted_at"].isoformat(timespec="milliseconds")
    return {
        "id": str(expense["_id"]),
        "category": expense["category"],
        "status": expense["status"],
        "submitted_at": submitted_at.replace("+00:00", "Z"),
        "receipt": {
            "content_type": receipt["content_type"],
            "size_bytes": receipt["size_bytes"],
        },
    }


def error_response(status, code, message):
    return {"error": {"code": code, "message": message}}, status


def create_app(collection=None):
    app = Flask(__name__)
    app.config.update(
        MAX_CONTENT_LENGTH=MAX_RECEIPT_BYTES + 64 * 1024,
        MAX_FORM_MEMORY_SIZE=128 * 1024,
        MAX_FORM_PARTS=8,
    )
    if collection is None:
        mongo = MongoClient(
            os.environ.get("MONGODB_URI", "mongodb://127.0.0.1:27017"),
            timeoutMS=3000,
            tz_aware=True,
        )
        database = mongo[os.environ.get("MONGODB_DATABASE", "reimbursement_mock")]
        collection = database.get_collection("expenses", write_concern=WriteConcern(w="majority"))

    @app.errorhandler(PyMongoError)
    def database_error(error):
        app.logger.warning("MongoDB operation failed (%s)", type(error).__name__)
        return error_response(503, "database_unavailable", "The database could not complete the request.")

    @app.errorhandler(BadRequest)
    def bad_request(_error):
        return error_response(400, "invalid_request", "The request could not be parsed.")

    @app.errorhandler(RequestEntityTooLarge)
    def large_request(_error):
        return error_response(413, "receipt_too_large", "Upload one receipt image up to 5 MiB.")

    @app.get("/healthz")
    def health():
        collection.database.command("ping")
        return {"status": "ok"}

    @app.post("/api/expenses")
    def submit_expense():
        if request.mimetype != "multipart/form-data":
            return error_response(415, "unsupported_media_type", "Send a multipart form with a receipt and category.")

        categories = request.form.getlist("category")
        if len(categories) != 1 or categories[0] not in CATEGORIES:
            return error_response(400, "invalid_category", "Choose wellness, gym, or education.")

        receipts = request.files.getlist("receipt")
        if len(receipts) != 1:
            return error_response(400, "invalid_receipt", "Attach one receipt image.")
        receipt = receipts[0]
        data = receipt.read(MAX_RECEIPT_BYTES + 1)
        if len(data) > MAX_RECEIPT_BYTES:
            raise RequestEntityTooLarge()
        if not data:
            return error_response(400, "invalid_receipt", "The receipt image is empty.")

        declared_type = receipt.mimetype
        generic_types = {"", "application/octet-stream"}
        if declared_type not in generic_types and declared_type not in IMAGE_TYPES.values():
            return error_response(415, "unsupported_media_type", "Upload a PNG or JPEG receipt.")

        try:
            with Image.open(BytesIO(data), formats=tuple(IMAGE_TYPES)) as image:
                content_type = IMAGE_TYPES[image.format]
                if declared_type not in generic_types and declared_type != content_type:
                    return error_response(415, "unsupported_media_type", "The receipt format and file type must match.")
                if image.width * image.height > MAX_RECEIPT_PIXELS:
                    return error_response(413, "receipt_too_large", "Use a receipt image with up to 24 megapixels.")
                image.load()
        except Image.DecompressionBombError:
            return error_response(413, "receipt_too_large", "Use a receipt image with up to 24 megapixels.")
        except (OSError, SyntaxError, ValueError):
            return error_response(400, "invalid_receipt", "The receipt could not be read as PNG or JPEG.")

        expense = {
            "_id": ObjectId(),
            "category": categories[0],
            "status": "submitted",
            "submitted_at": datetime.now(timezone.utc),
            "receipt": {"content_type": content_type, "size_bytes": len(data), "data": data},
        }
        collection.insert_one(expense)
        location = url_for("get_expense", expense_id=expense["_id"])
        return expense_metadata(expense), 201, {"Location": location}

    @app.get("/api/expenses/<expense_id>")
    def get_expense(expense_id):
        if not ObjectId.is_valid(expense_id):
            return error_response(400, "invalid_expense_id", "Use the ID returned when submitting the expense.")

        expense = collection.find_one({"_id": ObjectId(expense_id)}, {"receipt.data": 0})
        if expense is None:
            return error_response(404, "expense_not_found", "No expense was found with that ID.")
        return expense_metadata(expense)

    return app


if __name__ == "__main__":
    create_app().run(host=os.environ.get("HOST", "127.0.0.1"), port=int(os.environ.get("PORT", "8000")))
