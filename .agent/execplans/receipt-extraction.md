# Autofill Baskin expenses from a receipt


Maintain this plan according to ~/.codex/skills/execplans/references/PLANS.md.

## Purpose / Big Picture


Someone who selects a receipt image in Baskin can review suggested merchant, total, purchase date, posted date, purchaser and merchant address before saving an expense. This works for printed receipts and card screenshots. Existing manual entry remains available if extraction cannot produce a suggestion.

## Progress


- [x] (2026-12-05) Confirmed the clean merged Baskin baseline and selected Gemini 4 Hydrogen.
- [x] (2026-12-05) Implemented the stateless Gemini adapter, HTTP endpoints and reviewed receipt fields.
- [x] (2026-12-05) Connected editable suggestions while retaining manual entry and existing history.
- [x] (2026-12-05) Verified browser behavior with mocked and live Gemini results, confirmed MongoDB persistence, and started the updated preview.

## Surprises & Discoveries


The current expense API already validates PNG and JPEG uploads and stores the original bytes in MongoDB. Its current submit form uses USD cents. The model can distinguish transaction and posting dates, but the document may show only one date or an incomplete address.

Initial Gemini image requests timed out, and a short provider probe returned HTTP 503 during a demand spike. Later live requests succeeded. The page offers a manual fallback and a retry button while retaining the selected image and text edits.

## Decision Log


On 2026-12-05 Codex chose one request to Gemini per selected image, using a JSON Schema with nullable fields. Extraction returns suggestions and performs no database write. The existing submission endpoint saves the reviewed values and receipt. Store purchase and posted dates separately. Keep the current USD form and leave the USD amount blank when the model reports a different currency. The name printed on the receipt is a purchaser field. The application has no identity source for an authenticated submitter.

## Outcomes & Retrospective


Hydrogen filled all seven fields from a synthetic receipt. The browser saved only when Submit was clicked, and the edited amount and receipt details survived a restart of the application and MongoDB. The enabled preview is running on port 4173.

## Context and Orientation


Work in the Baskin checkout. server.js connects the HTTP routes in expenses.js to MongoDB. reimbusement-mock-server/frontend/index.html and app.js show the browser form and list. receipt-extraction.js sends a validated image and JSON Schema to Gemini. compose.yaml passes the server-side key and runtime configuration into the app container.

## Plan of Work


Add the provider adapter with a bounded request and typed response. POST /api/expenses/extract can reuse receipt validation and return suggestions without saving. GET /api/expenses/extract reports whether extraction is configured. Extend POST /api/expenses to accept the reviewed detail fields without changing older callers. Expose those fields in read responses when present.

The browser will request extraction after a selected image passes client validation. Show progress and preserve relevant typed values if a model response arrives late. Place the details beside the receipt in a compact edit form. Manual submissions work with or without a key or a successful extraction.

Finally exercise the missing-key and error cases, send a synthetic image to the live model, and verify accepted values survive a restart in MongoDB. The browser offers retry when a provider request fails and retains previous manual edits.

## Concrete Steps


From the Baskin checkout run npm test after installing pinned dependencies. For the live preview use the existing Docker Compose project and original port.

    COMPOSE_PROJECT_NAME=baskin-frontend-preview ./reimbusement-mock-server/frontend/start.sh

With a server-side GEMINI_API_KEY configured, open http://127.0.0.1:4173/reimbursements/ and select the synthetic sample. Edit a suggestion, then submit the expense. A separate MongoDB test project is used for saved test receipts.

## Validation and Acceptance


Confirm that extraction does not change expense counts. A synthetic image should populate readable fields and leave missing information blank. Confirm that only a successful Submit creates a record, that reviewed corrections appear in lookup metadata, and that the browser recovers from provider errors. Cover invalid requests, malformed output and invalid posted dates. Run the normal policy and expense smoke checks.

## Idempotence and Recovery


Keep the existing preview project and MongoDB volume. Store the key outside tracked files. Use a dedicated test project so synthetic browser submissions do not affect the live history. A user can reselect a receipt or fill the form manually if extraction fails.

## Artifacts and Notes


All 17 tests in npm test passed. A Chromium browser using the test stack on port 4183 verified that extraction made no write, then saved the edited amount and reviewed details. An app and MongoDB restart preserved those fields. A mobile browser verified manual entry and retry after an injected provider failure. The existing live project on port 4173 has a healthy MongoDB connection and reports extraction enabled.

## Interfaces and Dependencies


The extraction response is an object with a details property. Its fields are merchant, amount_cents, currency, purchase_date, posted_date, purchaser and merchant_address. Each can be null. Dates use YYYY-MM-DD and amount_cents is an integer. Existing Node fetch, image validation and MongoDB dependencies are sufficient.

Revision on 2026-12-05 recorded scope and observable acceptance for the extraction workflow.

Revision on 2026-12-05 recorded transient provider errors, recovery behavior and verified end-to-end results.
