# Restore expense history and reset the local ledger

This living plan follows `~/.codex/skills/execplans/references/PLANS.md`.

## Purpose / Big Picture

A signed-in submitter can open Expenses on the local preview and see the empty history after the requested reset. The same build can open older workspaces that still have saved expense history in the version 2 format.

## Progress

- [x] (2026-12-05) Reproduced the exception with the live preview's stored ledger and pulled current `origin/main`.
- [x] (2026-12-05) Added a regression test that reproduces the exception with synthetic expense records.
- [x] (2026-12-05) Wired the version 2 reader into startup and verified that the regression passes.
- [x] (2026-12-05) Ran the full suite on the integrated release. It passed 68 tests and skipped the optional live Archil test.
- [x] (2026-12-05) Published the fix on main, built the preview, archived its two existing expenses, and verified the signed-in page and API.

## Surprises & Discoveries

The preview's state file contains `{ version: 2, entries: ... }`. The running service treated `version` and `entries` as records, leading to `TypeError: Cannot read properties of undefined (reading 'kind')` during ownership filtering. The Compose health check still returned HTTP 200.

Parallel working-tree edits and a moving remote made a clean checkout of main necessary for the release merge. The preview build used a Git export of the published tree. The Dockerfile explicitly copies `expense-ledger.js` into the image.

## Decision Log

On 2026-12-05, Codex chose to reuse the version 2 reader's detail and hash checks within the existing company workspace. Future saves use the current flat format and keep the existing atomic save and ownership migration behavior. The preview reset archives the entire `expenses` directory on the same volume so referenced details and receipts can be recovered together.

## Outcomes & Retrospective

GitHub main contains the compatibility fix in `2d09fe3`, integrated by `d00cedb`. After rebuilding the existing preview project, the signed-in page and expense history API both returned HTTP 200, and history contained zero expenses. The running reader also loaded both archived records in a read-only check.

## Context and Orientation

This repository is `baskin`. `server.js` serves authenticated `GET /api/expense-reviews`, and `expense-reviews.js` loads and filters the company ledger. `company-workspace.js` adds the company prefix to storage paths. `expense-ledger.js` reads the version 2 wrapper and validates the hashes of separate detail files. The active `baskin-frontend-preview` Compose project serves port 4173 and mounts the policy data volume at `/app/.data`. Its local demo ledger is at `/app/.data/orgs/demo/expenses`.

## Plan of Work

During `makeExpenses` startup, use the existing detail loader for stored state with a version field. Hydrate the records before checking legacy owner assignments. Keep the current save path. Verify that a version 2 case can be read, updated, and read after reopening. Then build the latest published main for the existing preview, stop only the app service, and archive the demo's `expenses` directory on its existing volume. Start the app and verify the history with an authenticated request.

## Concrete Steps

Run these commands from the Baskin repository root. Expect the compatibility test to pass and the app service to report healthy after startup.

    node --test test/expense-ledger-compatibility.test.js
    npm test
    git diff --check
    git pull --ff-only origin main
    git push origin main
    PORT=4173 docker compose -p baskin-frontend-preview build app
    PORT=4173 docker compose -p baskin-frontend-preview stop app

With an ephemeral Compose app container, rename the live expenses directory to a timestamped sibling under `/app/.data/orgs/demo`. Record the resulting archive path. Then run `PORT=4173 docker compose -p baskin-frontend-preview up -d --no-build --wait app`.

## Validation and Acceptance

The synthetic regression must show that a submitter can read their own version 2 expense, a different submitter cannot see it, and a reviewer decision persists across reopen. On the local preview, a signed-in GET of `/expenses` should return 200 and `/api/expense-reviews` should respond with an empty expenses array.

## Idempotence and Recovery

Use a unique archive directory and verify the source before renaming it. Keep the same Compose project and volumes. To restore, stop the app and move the archive back after preserving any replacement ledger separately, then start the fixed build.

## Artifacts and Notes

The pre-fix regression failed in `ownerOf` while filtering the expense list. Both saved records and any accompanying files are in `/app/.data/orgs/demo/expenses.backup-2026-12-05T19-40-23-061Z-a1442ccb`, within the existing `baskin-frontend-preview_policy_data` volume.

## Interfaces and Dependencies

The ledger reader uses the existing `storage.read` API and already-scoped paths. The app and MongoDB continue to run in the existing Docker Compose project.

This revision records the passing regression, the isolated release merge, the backup path, and the successful live checks.
