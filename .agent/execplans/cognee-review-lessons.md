# Help the expense review agent reuse human lessons


This ExecPlan is a living document. Maintain its Progress, Surprises & Discoveries, Decision Log, and Outcomes & Retrospective according to `~/.codex/skills/execplans/references/PLANS.md`.

## Purpose / Big Picture


A finance reviewer can resolve an ambiguous claim and save a short lesson about how to investigate similar claims. On a later claim, the expense review agent can find that lesson and use it to choose what to verify. The demo should show a previous human lesson being retrieved, the agent checking the new claim's own evidence, and an ambiguous control still going to human review. Baskin is the source of truth for decisions, published policy, and budget allocation.

The pilot uses synthetic or explicitly approved redacted lesson text. Start with evidence checks that apply across claims, such as matching a booking reference to a finance record. Treat each retrieved lesson as a suggestion. Current receipts and authoritative records support the decision. Receipt images, raw notes, employee identifiers, and booking references stay in Baskin or their source systems. The first release stores one optional lesson per human-resolved expense. Policy-dependent precedents, automatic lesson generation, and additional feedback ranking are outside the pilot.

## Progress


- [x] (2026-12-05 18:12Z) Traced the active expense review, human resolution, and worker evaluation paths. Verified the existing test baseline with localhost access. All 29 passed.
- [x] (2026-12-05) Added the pilot architecture and a concrete memory record after reviewing Dex's explanation of `remember` and `recall`.
- [x] (2026-12-05 18:22Z) Implemented a synthetic seeder and the optional dataset-scoped lookup. Used test doubles to exercise indexing, source ID mapping, topic filtering, and the worker input.
- [x] (2026-12-05 18:23Z) Passed all 37 automated tests and validated the Compose configuration. Verified the seeder against a test double including its final recall check.
- [ ] Run the seeder against a dedicated Cognee Cloud dataset and prove provider retrieval with its built-in synthetic recall check.
- [ ] Compare paired actual-model reviews with retrieval on and off.
- [ ] Add the reviewer lesson field and prove that a saved lesson is usable on a new claim.

## Surprises & Discoveries


The local browser preview runs a deterministic reviewer. It can test the human resolution interface, but only the expense worker harness or a configured Archil run can demonstrate how the model uses recalled lessons. The existing deterministic replays script the model's choices. They establish integration behavior. Measuring judgment requires paired runs with the actual model.

Baskin's case ID and review attempt ID are distinct. `entry.id` persists across retries. `entry.reviewId` changes. `decide()` currently saves a human note and timestamp. The saved `policyVersion` comes from the earlier agent review and carries no independent human policy attestation.

Dex confirmed that `remember` can store documents and sessions and that `recall` answers questions from the remembered data. His reply did not specify exact lookup by custom metadata. The pilot design uses the documented dataset-scoped chunk search and maps the returned document ID to a Baskin lesson.

The current reimbursement has a submitted category and receipt text. Baskin uses a small fixed category and item vocabulary and derives item types locally. Cognee receives only those terms. Even a high-ranked candidate needs at least one matching topic and a document ID in the local manifest.

## Decision Log


On December 5, 2026, Codex chose a seed-first prototype. Two manually written synthetic lessons and an unrelated distractor isolate retrieval quality and let the agent be evaluated before adding publishing to the human form.

On December 5, 2026, Codex chose the existing Node server and Cognee's HTTP API. The app will request raw passages within a configured dataset and recover its own lesson by source ID. This keeps the credential out of the worker and gives Baskin control over which text and source records reach the model.

On December 5, 2026, Codex chose an optional structured lesson plus asynchronous indexing. A reviewer can save the case resolution immediately, and a background retry can recover publication after a timeout. The demo starts with reusable evidence checks so the learner can evaluate its own current policy.

For the first implementation on December 5, Codex used an operator-generated manifest at `COGNEE_LESSONS_FILE` so the read path can run before human case publishing is built. The seeder writes only three synthetic lessons. Loading the manifest at server startup makes the approved content and dataset binding explicit.

## Outcomes & Retrospective


The first primitive now calls Cognee from the Baskin server and forwards reviewed hints to the Archil expense worker. Mocked connector tests and worker replays exercise the integration. The final suite passed 37 of 37 tests with loopback access on December 5. The required Cognee, Archil, and model credentials were absent from the checkout's environment, so live verification and actual-model measurements are pending. The human resolution form remains a separate milestone.

## Context and Orientation


Work from the `baskin-frontend` checkout inside the hackathon workspace. `server.js` starts `makeExpenses()` and routes `POST /api/expense-reviews/<case-id>/decision` to `decide()` in `expense-reviews.js`. That function writes the resolution and final allocation in the existing serialized expense ledger. `expense-ledger.js` stores the resolution detail alongside the original expense and report. The review form is in `reimbusement-mock-server/frontend/review.js` (the directory is spelled `reimbusement` in this repo).

`processExpense()` in `expense-reviews.js` gets an active policy snapshot and calls the company, finance, and HR context adapters. In Archil mode it starts `expense-worker.js` with that snapshot in a read-only workspace. The worker exposes data through the tools in `agent/expense-tools.js`. It verifies that the agent opened its cited sources. The server validates the resulting policy and evidence references in `expense-decision.js`, checks that the policy snapshot is current, and then applies the budget. `evals/expense.test.js` can run the same worker with fixtures locally without launching an Archil sandbox.

## Architecture and Data


On the write path, a human resolves a claim and explicitly submits a reusable check. Baskin commits the decision and lesson to its own ledger. The server indexes the approved text with `remember` after that commit. Cognee stores one short text document per lesson in the organization's dedicated dataset. An example document is shown below.

    When it applies: The same vendor offers more than one type of purchase.
    What to check: Match the receipt line item and date to the vendor's listing.
    When locations differ, confirm the address on the receipt before using the listing.

The request attaches the opaque `lessonId` in `external_metadata`. Baskin keeps the original case link and the mapping from the Cognee document ID to that lesson. The full resolution, receipt, employee details, and active policy remain in Baskin or their source systems. This pilot uses long-term document memory for lessons shared across reviews. It uses no Cognee sessions.

On the read path, Baskin calls `recall` for a new claim with a category and purchase-type labels from a fixed vocabulary. Cognee sends matching chunks and their source IDs. Baskin resolves those IDs to approved lessons with matching topics and sends the original text to the Archil expense agent as `researchHints`. The agent uses the hints to guide checks on the new claim. An exact case-ID lookup uses Baskin's existing record route. An unavailable Cognee service returns an empty hint list and the review continues.

## Plan of Work


First prove the provider connection. Create a dedicated synthetic Cognee Cloud dataset using the dashboard, get its UUID, and use the workspace-specific API URL and credentials from the API Keys page. Enter the credentials through the shell environment or an ignored `.env` file. Seed a lesson about matching a receipt's item, event date, and venue address, a lesson about matching a booking reference and assignment dates, and an unrelated lesson. Send each as a small text document with a unique synthetic `lessonId` in metadata. Use the completed ingestion response and dataset listing to map each synthetic lesson to its Cognee document UUID. Query for an event pass with wording different from the seed. Inspect the raw matches and verify that the expected document ID resolves to the expected fixture. No live case data is needed.

Next integrate retrieval. In a small `review-memory.js` module in the checkout root, use Node's `fetch`, `FormData`, and bounded timeouts. Scope every recall to the configured organization dataset. Use schema checks to extract up to three distinct mapped source IDs and resolve each against the organization's approved lessons. Ignore absent, unknown, and retired IDs. Return the original approved note from Baskin after resolution. For the first agent test, supply a fixture registry with the three synthetic lessons. Keep the normal path available when the integration is disabled, has no matches, or is unavailable. Use a short read timeout, initially two seconds, because `processExpense()` runs reviews on one queue. Keep Cognee errors out of `contextStatus`, which is reserved for finance and HR failures that can escalate an expense.

In `processExpense()`, derive the lookup input from a fixed category and item-type vocabulary. Use receipt text only to derive one of those known types locally. Start recall alongside the regular context lookup for Archil reviews. Add `researchHints` to the worker input, forward it in `expense-worker.js`, and explain its meaning in `agent/expense-instructions.md`. Store hints outside the read-only catalog of citable evidence. The worker should use them to plan its next checks and cite the current records through its existing tools. Extend the worker harness to capture the evidence checks made with and without hints. Run a real-model comparison on held-out cases before drawing any conclusions about quality.

Finally close the human loop. Extend `decide()` and the existing human review form with two optional lesson fields, “When it applies” and “What to check.” Submitting the two fields explicitly approves the lesson for reuse. The server validates that both are present when either is filled, trims each to a documented limit, and persists a pending lesson in the same save as the human resolution. The note field and ordinary decision behavior stay available. After commit, a separate background job calls `remember`, resolves the response to the Cognee document ID, and marks the lesson indexed. Recovery scans pending records at startup and retries in the background. Keep the indexing calls outside the expense decision lock. Persist a source ID before using a lesson on subsequent reviews. An old record with no reusable lesson is valid as-is.

## Concrete Steps


Run these from `baskin-frontend` with the existing npm dependencies installed. The baseline suite currently exercises local HTTP listeners. Run it in an environment where loopback is permitted.

    npm test
    node --test test/review-memory.test.js
    node --test evals/expense.test.js
    EXPENSE_EVAL_LIVE=1 node --test evals/expense.test.js

The last command requires a test model credential in `MODEL_API_KEY` or `OPENAI_API_KEY` and sends synthetic expenses to that provider. The first three use test doubles. Use the worker harness for a demo without Archil infrastructure. To see the normal app path, configure the Cognee variables below, create the manifest's parent directory, and run `node --env-file-if-exists=.env scripts/seed-review-lessons.js`. Run `npm start` with the repository's Archil and model configuration and dedicated demo policy storage and Mongo database. Open `/reimbursements/` and submit a synthetic expense in a category covered by the seeded lessons. Once the planned human form is implemented, also open a flagged case, save a synthetic lesson, and submit a different synthetic expense to verify the full loop.

For manual Cloud verification, use the workspace base URL followed by `/api/v1`. Send `X-Api-Key` and `X-Tenant-Id` from the dashboard's connection settings. Check credentials by listing datasets. Use `POST /api/v1/remember` with multipart `datasetId`, `raw_data`, and `external_metadata` as a JSON array containing one object per input. Omit `session_id` so the lesson is ingested as long-term memory. Explicitly set `run_in_background=false` for the manual smoke test and verify the item completed. Look up the document using `GET /api/v1/datasets/<dataset-id>/data` and its `externalMetadata.lessonId`. Call `POST /api/v1/recall` with the following JSON shape, replacing the placeholder with the dedicated dataset UUID.

    { "datasetIds": ["<dataset-uuid>"], "searchType": "CHUNKS", "topK": 3,
      "query": "What would distinguish types of passes at this event venue?" }

Check `metadata.data_id` on the results and resolve the positive match to the correct fixture. An authenticated zero-match response and an outage should both produce zero hints in Baskin. Check timeout and authorization failure in the test double. Scope every request to the configured dataset. The API behavior above was verified against the [Cloud ingestion guide](https://docs.cognee.ai/cognee-cloud/functionality/data-ingestion), [dataset management guide](https://docs.cognee.ai/cognee-cloud/functionality/dataset-management), and [Recall guide](https://docs.cognee.ai/core-concepts/main-operations/recall).

## Validation and Acceptance


For the seeded pilot, adapt the Northstar House and unlinked-airfare scenarios in `evals/expense-cases.js`. On a well-supported case, the agent should find the controlling current evidence and cite it. Change the event address or provide only an unrelated booking record. The new claim should still escalate even when a similar historical case was decidable. Include a control that returns an old, unknown, or wrong-dataset ID, and a test in which a model tries to cite a lesson as evidence. The app should drop the unknown source and reject the forged citation. Test feature-off behavior, a timed-out provider, and empty hits. Existing budget and policy tests should pass.

Run paired real-model trials on the same held-out inputs, with and without lessons, using the same model and policy snapshots. Record the correct decision, current evidence consulted, avoidable escalations, tool calls, and wall-clock time. Keep examples used to write lessons separate from the held-out claims. Treat a small demo as evidence of behavior under those cases. Require the insufficient-evidence controls to keep escalating and use the results to decide whether a larger evaluation is worthwhile.

For the full loop, save a human resolution with a reusable synthetic lesson, confirm the case commits while indexing is pending, then confirm a different claim can retrieve it after it is indexed. Test resolution with the fields blank, malformed or partial lesson input, a remote failure after the human decision commits, restart while indexing is pending, and loss of the network response after a successful ingest. Verify one active entry for the source case and one budget allocation after retries.

## Idempotence and Recovery


Use the stable case ID as the initial `lessonId` for app-authored lessons. Index deterministic text containing that opaque ID and its two approved fields. The stable content makes retries refer to the same input. Match the source document using `externalMetadata.lessonId` in the explicitly configured dataset after an uncertain response. External metadata acts as a reference and the app guards uniqueness. Record the completed mapping with the lesson. Keep pending retries separate from the expense queue and bound parallel indexing to one job for the pilot. An unavailable provider leaves cases settled and lessons pending. Disabling the integration stops remote calls and the regular review flow proceeds. The initial pilot needs no data migration. Use a disposable Cloud dataset and separate local demo storage for synthetic testing.

## Artifacts and Notes


The existing `npm test` baseline reported `29 passed, 0 failed` with localhost access. The completed primitive reported `37 passed, 0 failed`. New tests verify that the review receives matching hints, runs through an outage, omits unrelated topics, and rejects a fabricated lesson citation. The Cloud smoke test and paired model outputs have yet to be produced.

## Interfaces and Dependencies


Use the existing Node runtime and no new npm dependency. The optional server-side variables are `COGNEE_BASE_URL`, `COGNEE_API_KEY`, `COGNEE_TENANT_ID`, `COGNEE_DATASET_ID`, and `COGNEE_LESSONS_FILE`. Use one configured dataset per Baskin organization. The pilot manifest contains `{ datasetId, lessons }`. Each lesson contains `{ dataId, lessonId, topics, appliesWhen, check }` and may include `retiredAt`. The worker receives `researchHints` containing `{ lessonId, appliesWhen, check }` records. The future decision API will accept an optional `reusableLesson` containing `{ appliesWhen, check }` and record the source case and indexing state. After trimming, require both text fields and limit `appliesWhen` to 200 characters and `check` to 500. Use those same bounds in the form. Keep MongoDB receipt intake and the current review report schema intact.

Initial plan recorded December 5, 2026 after tracing the current worker and confirming the existing suite baseline.

Updated December 5, 2026 to document the write and read paths, show a sample lesson document, and record what Dex's reply establishes about recall.

Updated December 5, 2026 to record the seed-first implementation, topic gating, and the remaining provider and human publishing checks.
