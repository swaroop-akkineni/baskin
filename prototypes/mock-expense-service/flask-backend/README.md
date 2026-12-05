# Reimbursement mock backend

This prototype predates Baskin’s Node reimbursement service. Run it separately with synthetic data.

Submit a receipt image with a category and retrieve the saved expense by ID. The API stores the original receipt and its metadata together in MongoDB.

## Start locally

With Docker running and Docker Compose installed, run from this directory:

```sh
./start.sh
```

The API listens on `http://127.0.0.1:8000`. The script builds the API, starts it and MongoDB in the background, and waits for the API to reach MongoDB. Use `PORT=8080 ./start.sh` to change the host port. From this directory, use `docker compose logs -f api` to follow the logs and `docker compose down` to stop the stack. The named MongoDB volume retains submissions between runs.

For a Python-only run with an existing MongoDB instance, use Python 3.12 or later:

```sh
python3.12 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
MONGODB_URI=mongodb://127.0.0.1:27017 python app.py
```

Set `MONGODB_DATABASE` to use a database other than `reimbursement_mock`. The app uses `HOST=127.0.0.1` and `PORT=8000` by default when started directly.

## Try the API

Check that the API can reach MongoDB:

```sh
curl -i http://127.0.0.1:8000/healthz
```

Submit a PNG or JPEG of up to 5 MiB and 24 megapixels. Choose `wellness`, `gym`, or `education`.

```sh
curl -i http://127.0.0.1:8000/api/expenses \
  -F 'category=gym' \
  -F 'receipt=@/path/to/receipt.png;type=image/png'
```

A successful request returns `201 Created` with the expense ID and a `Location` header. Fetch that URL to retrieve the saved metadata:

```sh
curl -i http://127.0.0.1:8000/api/expenses/REPLACE_WITH_EXPENSE_ID
```

| Route | Result |
| --- | --- |
| `GET /healthz` | `200` when MongoDB is reachable, otherwise `503` |
| `POST /api/expenses` | `201` with the stored expense metadata |
| `GET /api/expenses/{id}` | `200` with expense metadata or `404` if the expense is missing |

Errors use an `error` object with `code` and `message` fields. Invalid inputs and unreadable images return `400`, oversized uploads return `413`, unsupported or mismatched media types return `415`, and a database outage returns `503`.

Each POST creates a new submission, so repeating a POST after a lost response can create a duplicate. Use synthetic receipts with this local demo.

## Run the tests

With the Python dependencies installed, run `python -m unittest discover -s tests -v` from this directory.
