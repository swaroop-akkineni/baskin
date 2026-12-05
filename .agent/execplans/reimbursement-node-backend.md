# Serve expenses and policies from one Node process


## Purpose / Big Picture


A caller can submit a receipt and category, optionally enter the expense amount, and retrieve recent submissions at the same address that already serves Baskin's policies. Receipts and local policy drafts must survive a restart. This backend-only change leaves both interfaces untouched. It performs no receipt extraction, expense approval or payment.

This is a living ExecPlan. Maintain it according to ~/.codex/skills/execplans/references/PLANS.md.

## Progress


- [x] (2026-12-05 16:53 UTC) Inspected Jay's Node server on main at c07191d, its policy routes and storage, and the Flask contract from PR #1. Started the consolidation plan on codex/reimbursement-node-backend.
- [x] (2026-12-05 16:55 UTC) Implemented the expense routes. All eight automated HTTP tests passed.
- [x] (2026-12-05 16:55 UTC) Added the routes to Jay's server and verified startup through the root Docker Compose script.
- [x] (2026-12-05 16:56 UTC) Submitted a receipt, matched the original bytes, published a policy on the same port, and retrieved both records after recreating the containers. Confirmed the UI paths have no changes.
- [x] (2026-12-05 16:56 UTC) Prepared the backend-only changes on codex/reimbursement-node-backend for review against main.

## Surprises & Discoveries


The root server already uses Node's HTTP module and reads its browser files from public/. Its policy routes accept JSON and report errors as a message. The expense contract accepts file uploads and returns a nested error object. Routing expense requests separately preserves both formats. Local policy storage uses DATA_DIR, which defaults to .data. An existing Archil configuration selects remote policy storage instead. MongoDB is needed only for the expense routes and their readiness check.

The installed MongoDB driver reported that timeoutMS was ignored. The integration uses server selection, connection and socket timeouts supported by this driver so an expense request can report an unavailable database promptly.

## Decision Log


On 2026-12-05 the user approved consolidating on Jay's main branch in a backend-only pull request. Preserve the established Node process, policy URLs and policy behavior. Port the Flask HTTP and MongoDB contracts into Node. Leave the original Python and UI proposals out of the branch.

On 2026-12-05 Codex chose Node's Request and FormData interfaces to decode a bounded multipart request. Use sharp to decode actual pixels and the official mongodb driver to write original image bytes. Reuse the MongoDB document fields from the Flask proposal so existing documents can be read, including records without an amount.

On 2026-12-05 Codex chose two named Docker volumes, one for the MongoDB data directory and one for local policy files. This preserves both kinds of records when Compose replaces containers.

## Outcomes & Retrospective


The Node server now supports expenses on the same port as Policy Studio. Eight automated HTTP tests passed. The Compose smoke test submitted a PNG with 6400 cents, compared the original and saved bytes, and confirmed that the new expense appears in the history response. The existing local reviewer validated and published a policy. Both records survived replacement of the Node and MongoDB containers. An outage returned 503 from the expense route and policy lookup continued to work. The Archil cloud mode was not exercised.

## Context and Orientation


Work from the root of swaroop-akkineni/baskin on codex/reimbursement-node-backend. The existing package uses JavaScript modules. Use Node 24 for the combined application and its image decoder. server.js starts the HTTP listener, dispatches policy operations under /api/policies and serves the existing browser assets. storage.js handles policy files or Archil objects. review.js handles policy validation. Keep these policy operations reachable with their original request and response formats. New expenses live in a separate MongoDB collection named expenses. The server uses a MongoDB ObjectId as the record identifier and exposes it as a 24-character hexadecimal string in HTTP responses.

## Plan of Work


First add expenses.js and its tests. Bound the incoming multipart body before passing it to Request.formData(). Require one category and one file. Accept wellness, gym or education. Accept decodable PNG or JPEG files up to 5 MiB and 24 million pixels. Check the file's format against any specific declared type and decode it before storage. Accept an optional positive whole number of cents within JavaScript's safe integer range. Record USD with a supplied amount. Existing clients can continue submitting only a category and receipt. Do not guess a purchase amount from the image.

Use the driver's native date and binary types for submitted_at and receipt.data. Keep the original image bytes, verified content_type and size_bytes together. POST /api/expenses returns 201 after the database acknowledges the write, with a Location header and metadata. GET /api/expenses/{id} reads the same metadata. GET /api/expenses lists at most 50 submissions, newest first, with deterministic ordering when submission times match. Have MongoDB omit receipt.data from both reads. GET /healthz pings MongoDB. An unavailable expense database should yield a bounded 503 response and leave the policy routes usable.

Next dispatch these routes from server.js on its existing listener. Keep the policy JSON body reader and limits unchanged. Add mongodb and sharp to package.json and its lockfile. Document the local connection through MONGODB_URI and MONGODB_DATABASE. At the repository root, provide a Dockerfile, compose.yaml, start.sh and usage instructions. Compose runs one Node service and MongoDB. Bind the published HTTP port to loopback, with separate volumes for MongoDB and the directory selected by DATA_DIR. Preserve the existing direct Node startup and policy storage configuration.

Finally run the API contract tests, then submit a real synthetic receipt over HTTP and compare the stored bytes with its source. Create a policy on the same port and confirm that both records remain readable after restarting the stack. Inspect the branch diff against origin/main to confirm that no UI files or Python implementation were added. Publish the branch and open a backend-only pull request.

## Concrete Steps


Run from the Baskin repository root with Docker Compose, Node and npm available. Use an isolated Compose project for integration checks so the test policy and receipt stay separate from personal demo data.

    npm ci
    npm test
    export COMPOSE_PROJECT_NAME=baskin-node-check
    ./start.sh

The following requests use the Node server's default port. Set RECEIPT to the path of a small synthetic PNG. Wait for /healthz to respond successfully, then run the checks in the same shell.

    BASE=http://127.0.0.1:3000
    curl -fsS "$BASE/healthz"
    submitted=$(curl -fsS -F "receipt=@$RECEIPT;type=image/png" -F 'category=gym' -F 'amount_cents=6400' "$BASE/api/expenses")
    id=$(node -p 'JSON.parse(process.argv[1]).id' "$submitted")
    curl -fsS "$BASE/api/expenses/$id"
    curl -fsS "$BASE/api/expenses"
    policy=$(curl -fsS -H 'Content-Type: application/json' -d '{"title":"Demo receipt retention","text":"Save receipts for gym expenses."}' "$BASE/api/policies")
    policy_id=$(node -p 'JSON.parse(process.argv[1]).id' "$policy")
    curl -fsS "$BASE/api/policies/$policy_id"
    docker compose down
    ./start.sh

Once /healthz is ready, repeat both GET requests using the saved IDs. The expense metadata and policy title must still match. Compare SHA-256 digests, which identify the contents of each file. These commands should print the same digest for the uploaded PNG and the bytes read back from MongoDB.

    shasum -a 256 "$RECEIPT"
    docker compose exec -T app node --input-type=module -e 'import {MongoClient,ObjectId} from "mongodb"; import {createHash} from "node:crypto"; const c=new MongoClient(process.env.MONGODB_URI); try { const doc=await c.db(process.env.MONGODB_DATABASE || "reimbursement_mock").collection("expenses").findOne({_id:new ObjectId(process.argv[1])}); console.log(createHash("sha256").update(doc.receipt.data.value()).digest("hex")); } finally { await c.close(); }' "$id"

Run git diff --name-only origin/main...HEAD after committing and inspect the listed paths.

## Validation and Acceptance


A gym receipt and 6400 cents return submitted status and USD 64.00 represented as 6400 cents. A receipt without a supplied amount is also accepted. A metadata lookup matches the creation response. The list returns at most 50 recent records, includes the new ID near the top and omits image bytes. Adding 51 records to an isolated test collection should omit the oldest one. A valid JPEG works just as a valid PNG does.

A malformed ID, unreadable receipt, invalid category, or invalid or duplicate amount returns 400. A well-formed missing ID returns 404. An image exceeding the byte or pixel limit returns 413. Unsupported declared media or a mismatch between its declaration and encoding returns 415. Invalid requests leave the expense collection unchanged. A database outage returns 503 for affected expense or readiness requests. GET /api/policies should still return its original result with MongoDB offline. Policy creation, a metadata lookup and a restart should retain the policy under its original ID. Report results separately for automated coverage, actual HTTP and database checks, and UI diff inspection.

## Idempotence and Recovery


Each successful POST creates a submission. Avoid automatic retries after a lost response because the first upload may have committed. Re-running start.sh should reuse the named volumes for the selected project. To stop the test stack, use docker compose down with the same COMPOSE_PROJECT_NAME. Omit volume-removal options to retain records. Do not replace, migrate or clean up another developer's policy or expense data.

## Artifacts and Notes


Before this change server.js handled /api/policies and the UI. A request to /api/expenses or /healthz fell through to its 404 response. The Python reference implementation from PR #1 lived at reimbusement-mock-server/backend/app.py on a separate branch. The expected sign of consolidation is that a single Node listener answers both policy and expense API calls with their respective contracts.

The Compose smoke test on port 13000 reported the following.

    Expense 6b144215cca7037458d9bcb7 saved with 6400 USD cents
    Existing policy review and publishing verified on the same HTTP port
    Expense API returned 503 during a MongoDB outage and policy lookup still worked
    Both policy and expense records survived Compose container replacement

## Interfaces and Dependencies


The expense creation request is multipart/form-data with category, receipt and optional amount_cents. With an amount the caller can explicitly supply currency=USD. The public metadata includes id, category, status, submitted_at, and a receipt object with content_type and size_bytes. When present, amount_cents is a JSON integer and currency is USD. Expense errors contain error.code and error.message. Continue serving policy response shapes unchanged. The service uses the mongodb and sharp packages, the repository's existing Node dependencies and the root Compose stack.

Revision on 2026-12-05 established this plan after comparing Jay's current backend with the Flask proposal and the authorized Node scope.

Revision on 2026-12-05 recorded the implementation, test results, and the MongoDB timeout adjustment found during live verification.
