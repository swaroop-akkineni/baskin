# Consolidate Baskin branches and add reviewer-triggered Cognee memory

This living plan follows `~/.codex/skills/execplans/references/PLANS.md`.

## Purpose / Big Picture

A signed-in reviewer can ask about prior human expense decisions from a case and see relevant outcomes recorded for the same company. Baskin submits a structured outcome to Cognee after a human saves a decision. Automated reviews and retries run without calling Cognee. The main branch becomes the combined source for the app.

## Progress

- [x] (2026-12-05) Verified the latest GitHub main and compared six open branch refs. Started a consolidation merge from main in a clean checkout.
- [x] (2026-12-05) Ported and tested the Cognee flow, receipt prompt improvements, compatible review fixes, and prototype archive.
- [ ] Verify the merge, pull main again, publish, confirm branch ancestry, and retire merged remote branches.
- [ ] Rebuild the existing preview from the updated main and check it while preserving volumes.

## Surprises & Discoveries

The older Cognee branch preceded main's company-scoped access controls. Its automatic lookup and optional lesson write do not match the requested triggers. The historical Flask backend was superseded by the Node service. Its branch can be retained in Git history without running a second backend.

## Decision Log

- Decision on 2026-12-05 by Codex. Use the current main tree as the baseline and include the three branch tips with unique ancestry as merge parents. Port compatible changes deliberately because the older versions of the server and review engine lack main's newer company boundaries.
- Decision on 2026-12-05 by Codex. Send one durable, structured outcome with allowlisted expense topics and a generated identity. Keep free text and case records in Baskin. Restrict lookup by configured company dataset and match returned document IDs against the same company's ledger.

## Outcomes & Retrospective

The merged application uses explicit reviewer lookups and submits a structured outcome after a saved human decision. Local workflow and provider tests exercise both triggers and confirm retry behavior. Publishing and preview verification use the main branch tip after the integration commit exists.

## Context and Orientation

Baskin is a Node app. `server.js` routes authenticated calls to the signed-in company's service. `expense-reviews.js` queues automatic processing and separately serializes reviewer decisions against the ledger. `public/expenses.js` renders the detail panel. The older branch implemented an HTTP client for Cognee, a hosted memory service, in `review-memory.js`. Cognee `remember` indexes a supplied text document. Cognee `recall` retrieves matching records. An outcome can be approved, partially approved, or declined.

## Plan of Work

Create a server-side Cognee client based on the existing branch's dataset-scoped HTTPS client. Add a reviewer-only question endpoint and detail form. Store a pending outcome in the same write as the human decision, submit it in the background, and retry from persisted records. Validate configuration against the company boundary. Review the former branches' compatible receipt, sign-in and sandbox changes against the current implementations. Keep the older backend available as historical code.

## Concrete Steps

From the repository root, install dependencies with `npm ci` and run `npm test`. Use `git diff --check` and inspect the merge against its first parent. Pull the latest `origin/main` before pushing. After GitHub confirms the new tip and branch ancestry, remove the merged remote branches. For the local preview, build and start the same Docker Compose project using the latest main.

## Validation and Acceptance

Use an HTTP test double to verify that opening a case, automatic processing and retries make zero recall calls. Sending a valid reviewer question makes one recall call. Submitters and requests for another company's case cannot invoke lookup. A valid human decision persists one pending record and calls remember. Failed publication retries without duplicating the document, and raw notes, receipts and identifiers are absent from outbound payloads. Existing receipt, company-isolation, sandbox and login tests pass.

## Idempotence and Recovery

Reuse the recorded memory identity on retries and verify indexed documents by content and metadata before resubmitting. Use separate signed-in company scopes for ledger and Cognee configuration. Preserve original branch parents in main. Preserve the Docker Compose project and data volumes during the rebuild.

## Artifacts and Notes

Initial verified main commit is `5f3b699`. Initial branch heads with unique history are `41fdc15`, `cab202b`, and `a6f242b`.

## Interfaces and Dependencies

Use Node's `fetch`, `FormData`, and `AbortSignal`. The client exposes `remember` for a generated identity and structured outcome and `recall` for a question and local document list. `POST /api/expense-reviews/<id>/question` accepts `{ question }` and returns `{ decisions }`. Configure Cognee through the server's environment or private company config.
