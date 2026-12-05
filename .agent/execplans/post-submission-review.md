# Review saved reimbursements automatically


Maintain this plan according to ~/.codex/skills/execplans/references/PLANS.md.

## Purpose / Big Picture


Submitting a reimbursement on /reimbursements/ should save the receipt once, start a review against published policies, and show the decision and reason on the confirmation and in history. Finance can open the same review in /expenses to inspect evidence or resolve it. Current uploads stop after saving to MongoDB. Old records should keep their existing status. This change initiates no payments.

## Progress


- [x] (2026-12-05 17:26Z) Located Jay's worker on origin/main and identified the split between the two intake paths.
- [x] (2026-12-05 17:27Z) Integrated Jay’s worker, review UI and configuration. Connected Mongo submissions to the queue with a persisted pending marker and a stable review ID.
- [x] (2026-12-05 17:28Z) Displayed review status, reasons, partial amounts and inbox links. Added optional editable line items to the existing autofill request. Tested repeat delivery, transient failures, restart, and legacy records.
- [x] (2026-12-05 17:29Z) Ran all 26 automated tests and verified the submission and decision flow in Chrome with temporary MongoDB and local policy data. Refreshed the preview on port 4173 while preserving its volumes.

## Surprises & Discoveries


The active checkout contains receipt autofill and uncommitted UI edits. The upstream branch contains the expense reviewer and an inbox but uses separate JSON intake. The policy authoring agent and expense agent have different inputs. The expense agent uses text evidence. The image stays in MongoDB.

## Decision Log


On December 5, Codex chose to use Jay's existing review queue, authoritative decisions, and budget checks. A review reference derived from the Mongo expense ID associates the two stores. A pending marker saved with the receipt lets the server recover from a crash between writes. Older expenses without this marker are outside the requested post-submission trigger. Optional editable line items supply receipt evidence without a second model call. A missing amount or insufficient evidence can require human review.

## Outcomes & Retrospective


The confirmation and reimbursement history now show the same review as the finance inbox. An isolated Chrome run verified that receipt selection produced no review and submission produced one. A receipt with a beer line item was automatically declined under a published alcohol exclusion, with the rule quoted in the inbox. A separate case went to human review, and a $40 partial approval on a $64 receipt survived restart. Local preview and smoke tests used the deterministic reviewer. No hosted Archil review was run because the preview has only Gemini autofill configured.

## Context and Orientation


Work in the baskin-frontend checkout. server.js serves both /reimbursements/ and /expenses. expenses.js handles receipt uploads and metadata reads. On upstream commit f2e5923, expense-reviews.js owns the organization-specific queue of reviews and saves each approval and its budget allocation. /expenses displays this state. Receipt extraction only suggests fields. No review should run before a successful save.

## Plan of Work


First integrate the upstream worker, inbox, assets, startup and deployment files with the active checkout while preserving receipt extraction and UI edits. Then connect inserted Mongo records to the reviewer using a stable ID and retry failed handoffs. Use the authoritative review record when returning reimbursement metadata. Finally render states in the confirmation and history, poll pending results, and open the corresponding inbox record directly.

## Concrete Steps


Run the following from baskin-frontend with the pinned Node dependencies installed.

    npm test
    COMPOSE_PROJECT_NAME=baskin-frontend-preview ./reimbusement-mock-server/frontend/start.sh

Open http://127.0.0.1:4173/reimbursements/ to view the local preview. Use a separate Mongo database and policy data directory for synthetic validation.

## Validation and Acceptance


Check that extraction, invalid submissions, and failed inserts queue nothing. Check that a valid post queues one review, duplicate handoff attempts do not create another, and history and confirmation display the same authoritative outcome as the inbox. A local review without an applicable published rule should reach Needs review. Verify that the saved expense remains available during a reviewer outage, and that manual resolution is reflected when the reimbursement is fetched again.

## Idempotence and Recovery


An expense saved with review intent must remain discoverable after restart. Repeating its handoff must reuse the same review and never allocate a second budget. Keep preview volumes untouched and run destructive test operations only against disposable test data.

## Artifacts and Notes


The final npm test run passed all 26 tests, including six worker replays. The local preview returned HTTP 200 for /healthz, /reimbursements/ and /expenses, with receipt autofill enabled and review mode local.

Remote main includes commit 40ad3aa adding the expense agent, a995157 integrating the separate review inbox, and f2e5923 adding deterministic evaluations.

## Interfaces and Dependencies


Keep POST /api/expenses multipart and its 201 response. GET and POST reimbursement metadata can include a review with its status, ID, reason and approved amount when available. Review statuses are queued, needs_review, declined and approved. Keep the manual and Ramp paths intact. Use the existing Node, MongoDB, Gemini, and optional Archil integrations.

Initial plan recorded on December 5 after comparing the working app and the pushed reviewer.

Updated December 5 after the isolated end-to-end exercise and preview refresh to record the completed checks and the hosted-review limitation.
