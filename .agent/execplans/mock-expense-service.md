# Submit an expense and preserve its receipt in MongoDB


## Purpose / Big Picture


A teammate can send a receipt photo and a category to a local HTTP service and receive a saved expense ID. The same ID must still retrieve the submission after a restart. This is a backend for a future reimbursement workflow. It does not scan the receipt, contact an approval agent, or include a browser interface.

This is a living ExecPlan for the Baskin repository. Maintain it under the planning standard at ~/.codex/skills/execplans/references/PLANS.md.

## Progress


- [x] (2026-12-05 16:36 UTC) Inspected Baskin at abbf9fb and carried the approved submission contract into its project plan.
- [x] (2026-12-05 16:39 UTC) Implemented receipt submission, validation and metadata lookup. All nine automated tests passed.
- [x] (2026-12-05 16:39 UTC) Added the startup script, Compose services and usage instructions. Confirmed the API starts locally and reaches MongoDB.
- [x] (2026-12-05 16:40 UTC) Verified an HTTP upload, metadata lookup, matching stored bytes, outage response and persistence after recreating both containers.
- [x] (2026-12-05 16:41 UTC) Prepared the backend and its plan on codex/reimbursement-mock-backend for review against main.

## Surprises & Discoveries


The Baskin checkout initially contained only its top-level README.md. No existing HTTP routes, database configuration or test harness need to be preserved. The agreed directory spelling is reimbusement-mock-server/backend.

The first Docker run published the API port before Flask was ready, so an immediate health request got an empty reply. The startup script now waits for an API health check that pings MongoDB.

## Decision Log


On 2026-12-05 the user authorized implementing the submission and storage backend in Baskin and opening a pull request. Restrict the change to the service directory and this plan. The possible merchant and total extraction, approval policy, agent integration and client UI belong to later work.

On 2026-12-05 Codex chose Flask for HTTP requests, PyMongo for acknowledged database writes and Pillow for decoding images. Store the original image and metadata in one document. The 5 MiB limit leaves room for metadata within MongoDB's 16 MiB document limit.

On 2026-12-05 Codex chose a dedicated Docker Compose project started by a shell script. Compose starts the local dependencies in the background and waits for both to be healthy. A named volume gives MongoDB storage that survives container replacement. Publish the API only on the local machine and keep the database off the host network by default.

## Outcomes & Retrospective


The backend and startup script are ready for local use. Nine automated tests passed. A live HTTP upload returned 201 and a Location header. The saved receipt matched the submitted file byte for byte. A stopped MongoDB returned 503 and the saved expense was still available after Compose recreated both containers with the same volume.

## Context and Orientation


Use the repository whose origin is https://github.com/swaroop-akkineni/baskin.git. Its default branch is main. All backend files live in reimbusement-mock-server/backend. Run service commands from that directory. A caller uses an HTTP form upload, which can carry a binary file and a text field in the same request. MongoDB stores each submission as one document in a collection named expenses. It assigns an ObjectId, a 24-character hexadecimal identifier which the caller receives as a string.

## Plan of Work


First implement POST /api/expenses and GET /api/expenses/{id}. Accept one receipt file and one category value from wellness, gym or education. Check the byte limit and decode the image to establish that it is a readable JPEG or PNG. Bound decoded dimensions to limit memory usage. A submission has status submitted, one server-side UTC timestamp, and a receipt containing content_type, size_bytes and the original bytes as MongoDB binary data. Preserve the upload without resizing or re-encoding it. Return HTTP 201 only after MongoDB acknowledges the insert. Both routes expose the same metadata. The GET query should exclude receipt.data at the database.

Next build the backend image and run it with MongoDB under a dedicated Docker Compose project. Add an executable start.sh that is safe to rerun and document how to start, stop and inspect the local stack. The default setup should require no cloud account or credentials. Verify happy and error paths with automated tests.

Finally send a real synthetic image over HTTP to the running service. Save its ID, compare the bytes in MongoDB to the original and restart the stack with its volume intact. Look up the original ID again. Review the changed paths, commit and publish the branch codex/reimbursement-mock-backend with a pull request into main.

## Concrete Steps


From the Baskin repository root, use a machine with Docker and the Compose plugin available. Start the stack from the service directory.

    cd reimbusement-mock-server/backend
    ./start.sh
    curl --fail http://127.0.0.1:8000/healthz

For the HTTP check, set RECEIPT to the location of a small synthetic PNG. Set BASE to the local API address. The commands below use the default port of 8000.

    BASE=http://127.0.0.1:8000
    response=$(curl --fail --silent --show-error -F "receipt=@$RECEIPT;type=image/png" -F category=gym "$BASE/api/expenses")
    id=$(printf '%s' "$response" | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
    curl --fail --silent --show-error "$BASE/api/expenses/$id"

To run the automated tests with Python and the backend dependencies installed, use the backend directory as the working directory.

    python3 -m unittest discover -s tests -v

Each test should report ok and the final line should be OK. The API and database are the Compose services api and mongo. The default database is reimbursement_mock. To compare a synthetic PNG to what the API saved, run these commands immediately after obtaining the ID. The printed SHA-256 values, which identify the file contents, must match.

    shasum -a 256 "$RECEIPT"
    docker compose exec -T api python -c 'import os,sys,hashlib; from bson import ObjectId; from pymongo import MongoClient; e=MongoClient(os.environ["MONGODB_URI"])["reimbursement_mock"].expenses.find_one({"_id": ObjectId(sys.argv[1])}); print(hashlib.sha256(e["receipt"]["data"]).hexdigest())' "$id"

The POST response also includes a Location header naming the GET route. Use curl -i in place of the assignment above to inspect its status and headers. In the backend directory, run docker compose down without removing volumes, run ./start.sh again, and repeat the GET using the same id. It should return the same category, status, timestamp, type and byte count.

## Validation and Acceptance


Confirm each category works and valid JPEG and PNG files save successfully. Missing fields, disallowed categories and unreadable images must produce HTTP 400. A receipt over 5 MiB or 24 megapixels must produce 413. An unsupported or mismatched media type must produce 415. An unknown well-formed ID must produce 404. A MongoDB outage during a valid request must produce 503. Invalid requests must not write expense documents. Ensure client errors are JSON and neither the image bytes nor internal database information are returned.

Verify actual persistence separately from tests that use a database substitute. Upload a known image over HTTP, retrieve its metadata, and compare the stored binary data with the upload. Restart the stack while retaining its named volume and read the same record again. Record the precise automated test command, HTTP observations, and comparison result when run.

## Idempotence and Recovery


Rerunning start.sh should reuse the same named database volume. Stopping the stack should preserve data. Do not use volume removal during verification. A new POST is a new submission. If a connection is interrupted before a response arrives, the database may already contain the expense. Clients should avoid automatic retries. The service has no deduplication contract for this release. Use synthetic receipts in the shared demo.

## Artifacts and Notes


The proposed metadata response below illustrates the public contract. The actual ID, timestamp and size come from the submitted record.

    {"id":"692de9b04f54ab819903f8b2","category":"gym","status":"submitted","submitted_at":"2026-12-05T16:33:00Z","receipt":{"content_type":"image/png","size_bytes":20480}}

An API error contains a stable machine-readable code and a message. An invalid category can produce the following response.

    {"error":{"code":"invalid_category","message":"Choose wellness, gym, or education."}}

The local Compose smoke test used PORT=18080 and returned the following evidence.

    POST status 201 for expense 6b143e6193b156c8a3fa646b
    Original and stored receipt match byte for byte
    {"error":{"code":"database_unavailable","message":"The database could not complete the request."}}
    Expense lookup matches after both containers were recreated

## Interfaces and Dependencies


POST /api/expenses accepts multipart/form-data fields named receipt and category. GET /api/expenses/{id} returns metadata without including the receipt's bytes. MongoDB stores submitted_at as a native UTC date. The API serializes it as ISO 8601 UTC text. MONGODB_URI is server configuration and must never appear in the response. Use the Compose project name reimbursement-mock-backend. PORT overrides the default API port of 8000. Docker Compose must connect the backend to its own MongoDB container by default.

Revision on 2026-12-05 moved the agreed storage contract into Baskin's execution plan and replaced the earlier planning-only, browser-oriented proposal with the authorized backend, startup, verification and pull request work.

Revision on 2026-12-05 recorded the completed backend, the startup health check improvement, and the observed validation results.
