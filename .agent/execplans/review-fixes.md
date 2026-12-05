# Fix incorrect review outcomes and reduce repeated work


This living plan follows ~/.codex/skills/execplans/references/PLANS.md.

## Purpose / Big Picture


Keep the current Reimbursements page and Policy Studio workflows while preventing repeated submissions and incorrect automated approvals. A lost response should be safe to retry. An omitted policy cap or ambiguous evidence must not authorize spending. Previously saved decisions must remain visible with the same amounts.

## Progress


- [x] (2026-12-05 17:33Z) Inspected the integrated working tree and confirmed the separate polling inbox has already been retired.
- [x] (2026-12-05 17:36Z) Implemented receipt deduplication, matching history index, policy corrections, editor preservation, result-file transport and temporary workspace recovery.
- [x] (2026-12-05 17:36Z) Verified six concurrent submissions and the index plan on disposable MongoDB 8. Verified current navigation, inline detail and revalidation in Chrome.
- [x] (2026-12-05 17:38Z) Verified migration, restart, single-job recovery without blocking unrelated work, and reconciliation of a lost write acknowledgment.
- [x] (2026-12-05 17:39Z) Ran the 29 existing tests, both worker bundles, Compose validation, and the workspace cleanup check. Measured serialized byte counts.
- [x] (2026-12-05 17:39Z) Verified the reset waits for active submissions, rebuilds indexes, and deduplicates six subsequent concurrent requests on a second disposable MongoDB instance.

## Surprises & Discoveries


The active branch is codex/receipt-extraction in the baskin-frontend worktree. It already includes unpublished work. The review panel now loads a single review from the Reimbursements page. The old full-history browser poll is gone. Preserve this implementation and all original test files.

MongoDB returned one 201 and five 200 responses for the six concurrent synthetic requests. All identified the same receipt and a single $17 allocation. Its winning history query plan used the compound index with no sort stage. On local disk, conversion and a second process initialization preserved an existing $20 approval and allocated exactly the remaining $20 on the next $30 claim.

## Decision Log


On December 5, the user requested unchanged functionality and UI and no added tests unless Jay added them. Keep the existing API for complete review lists, human decisions and budget selection. Do not add partial-approval controls or infer money from a note. Run Jay's existing evaluations and the other existing tests as-is. Use disposable fixtures for additional verification. Keep changes in this worktree without publishing it or disturbing existing edits.

On December 5, Codex separated storage operations into expense-ledger.js. Each heavy field has two slots. Updating the inactive slot before switching the ledger reference keeps the last committed decision readable and bounds retained detail versions. An uncertain write acknowledgment must be reconciled before either slot is reused. Keep synchronous reads for existing API callers. Treat only a department from the authenticated Ramp resource as sufficient to exclude a different department's restriction.

## Outcomes & Retrospective


Policy and intake corrections pass the existing suite and targeted checks. Write volume fell from 47,821,500 bytes to 5,778,400 bytes for the same 100 synthetic submissions. This involved 400 smaller writes in place of 200 large writes. It does not establish hosted latency. The standalone inbox from the audit had already been removed elsewhere in the working tree. The current review panel and manual decision contract were preserved.

Both disposable MongoDB runs finished and their containers were stopped. The existing Settings flow still recreates the indexes after a reset. The plan is complete. No tests were added or edited for this work. Hosted Archil, Ramp and model providers were not exercised. The full historical ledger is still loaded at startup for existing synchronous APIs. Follow the backup and rollback instructions in README.md when upgrading a store with real decisions.

## Context and Orientation


Run commands in baskin-frontend. The engine in expense-reviews.js serializes writes for one organization and process, so two callers cannot spend the same budget concurrently. expenses.js handles multipart MongoDB submissions. reimbursement-reviews.js hands them to the policy store by their saved Mongo ID. Policy review.js extracts rules. expense-decision.js checks a model proposal against those rules before recording a decision. The browser pages in public and reimbusement-mock-server/frontend already support this workflow. Agent code runs either in local fixtures or an isolated Archil machine.

## Plan of Work


First make policy evaluation conservative for omitted controlling rules, unknown receipt requirements, and unsupported dinner policy wording. Preserve stored policy compatibility. In the multipart route, store a client-generated request key with the validated submission and use a unique Mongo index to deduplicate concurrent retries. Add the index that matches the existing 50-item history sort. A deliberate second submission must still work.

Next use expense-ledger.js from expense-reviews.js to record heavy review details separately from the compact budget/status record. Keep status and spending atomic across failures, load old data without changing existing decisions, and automatically resume queued writes. Preserve synchronous public reads for existing callers.

Finally select the existing result file as the single output for both worker types. In storage.js and expense-workspace.js recover failed or abandoned temporary workspace cleanup, limited to the organization's generated job paths. Preserve unsaved title and body on policy revalidation. Document behavioral fixes and operational details in README.md. Do not change browser markup, navigation, or CSS.

## Concrete Steps


From the worktree run these commands with the already installed dependencies.

    EXPENSE_EVAL_LIVE=0 npm test
    git diff --check

Exercise the single-process engine and routes with synthetic inputs in memory or with a disposable Mongo collection. No provider credentials are required. The server can be started with a fresh DATA_DIR, PORT=0, and a local Mongo URI for manual inspection. Do not point checks at the user's preview, stored receipts, or paid APIs.

## Validation and Acceptance


A replay of the same keyed receipt returns its original ID. Reusing the key for a different request fails. A missing controlling cap cannot overapprove. A queued expense recovers from a failed completion write with no second budget allocation. Existing decisions survive reopening the store. The six worker replays and remaining tests pass unmodified. Check that the current single-review panel, editor and redirects remain available and that temporary cleanup cannot remove a different organization's files.

## Idempotence and Recovery


Keep indexes safe to create repeatedly. Persist detail records before publishing their references. An interrupted write must leave the previously committed record readable. Keep review retries keyed to the original submission. Sweep expired staging files only inside the organization's temporary workspace directory. Use disposable data to exercise failures and restarts.

## Artifacts and Notes


The starting audit observed 200 writes and about 47.8 MB of serialized data for 100 synthetic receipts with 4,000 characters of text each. Compare the new implementation using the same inputs. Measurements are serialized bytes and do not estimate hosted latency.

## Interfaces and Dependencies


Keep the existing Node package dependencies, Mongo driver, filesystem/object-storage adapter and API routes. Monetary amounts remain integers in the currency's minor units. The optional submission key identifies one user action across retries. Keep both unkeyed clients and existing stored records readable.

Initial revision records the audit scope, active worktree, compatibility requirements and the user's testing and UI constraints.

Updated after independent MongoDB, browser, migration, failure, and payload-size checks. A Settings feature arrived in the working tree during implementation and its database reset also needs to recreate the new unique index.

Final revision records successful reset verification and operational limitations.
