# Fix sign-in fallback, legacy expense ownership, and sandbox cleanup

This ExecPlan is a living document. Maintain it according to `~/.codex/skills/execplans/references/PLANS.md` and keep its progress, discoveries, decisions, and outcomes current.

## Purpose / Big Picture

Baskin signs in staff, stores reimbursements, and runs reviews in Archil sandboxes. A sign-in page whose JavaScript fails to load must keep passwords out of the URL. An operator must be able to restore an older manual expense to its verified submitter while keeping it private from other submitters. The app must attempt to delete a review sandbox when stopping it fails.

## Progress

- [x] (2026-12-05) Cloned GitHub main at `480bf9f`, checked the workspace, and created `codex/baskin-review-fixes`.
- [x] (2026-12-05) Fixed the sign-in fallback and checked role-based return paths.
- [x] (2026-12-05) Implemented the legacy ownership migration and the pre-upgrade submission retry. Added coverage for invalid and repeated mappings, different submitters, and historical review visibility.
- [x] (2026-12-05) Fixed sandbox cleanup and verified the failed stop path with a mocked worker.
- [x] (2026-12-05) Ran all 17 local tests and checked the diff for whitespace errors. Reviewed the migration changes independently.

## Surprises & Discoveries

GitHub main has a new sign-in redirect commit since the review. The browser handler allows a fixed set of return paths for each role. Older manual submissions stored no account ID and hashed the request key without a user scope. Their employee reference came from the client and cannot establish ownership.

Historical free-form review details may incorporate internal records. An assignment list lets the app detect and reject repeated expense IDs before saving anything.

GitHub main advanced to `82d4cf8` during the pre-push pull. Its sign-in theme and test changes overlapped with this branch. The combined page uses the new markup with POST and the disabled submit button. The access test covers the theme and sign-in behavior.

## Decision Log

On 2026-12-05, Codex chose an optional startup migration file supplied by an operator with verified expense-to-account links. Validate all links before writing state. Keep existing owners and use the same storage methods as expense reviews. Unmapped records stay reviewer-only.

On 2026-12-05, Codex made migrated historical explanations reviewer-only. A submitter can see their expense and its outcome. A fresh review looks up the assigned account’s verified employee reference and can show the normal submitter-facing explanation.

On 2026-12-05, Codex chose an isolated branch from GitHub main so the branch includes current sign-in behavior and local receipt extraction work can continue independently.

## Outcomes & Retrospective

The branch fixes the three findings and adds regression coverage for sign-in,
legacy expense migration, and sandbox cleanup. All 17 tests passed with local
fixtures. Production migration needs a verified assignment file. Sandbox
cleanup was checked using a mock.

## Context and Orientation

`public/login.html` defines the sign-in form. `public/login.js` submits JSON to `POST /api/session` and redirects to an allowed page after login. `expense-reviews.js` loads the organization’s `expenses/state.json`, maps records to authenticated owners, and starts queued reviews. `users.js` resolves authenticated account IDs and roles. `storage.js` writes state through local files or Archil object storage. `sandbox.js` creates and cleans up temporary workers after policy or expense reviews.

## Plan of Work

Make the login form default to POST and render the button disabled until the submit handler is ready. Preserve the JSON request and return path handling.

In `expense-reviews.js`, read the optional `BASKIN_LEGACY_EXPENSE_OWNERS_FILE` before starting queued reviews. Its JSON array contains `expenseId` and `ownerId` pairs for existing manual expenses and submitter accounts. Validate every mapping before storing owner IDs and mark the historical review as reviewer-only. When retrying a pre-upgrade submission with its original request key, reuse the original record only if a verified mapping established that the signed-in submitter owns it. Keep the existing ID and compare expense details while allowing for the change from client-provided to server-assigned employee reference. Document the operator flow in `README.md`. Test visibility, invalid mappings, repeat runs, and retry compatibility.

In `sandbox.js`, handle stop and deletion independently while retaining cleanup logging. Preserve the worker result or original error. Exercise the failed stop path with a mocked sandbox.

## Concrete Steps

From the repository root, install locked dependencies with `npm ci` if needed. Run `env EXPENSE_EVAL_LIVE=0 EXPENSE_EVAL_ARCHIL=0 npm test` and `git diff --check`. Expect the full suite to complete with zero failures. Commit the reviewed changes. Before the first push, run `git pull --rebase origin main` from the review branch. If the pull adds commits, verify the integrated result and rerun tests. Push with `git push -u origin codex/baskin-review-fixes`, then verify with `git ls-remote --heads origin codex/baskin-review-fixes`.

## Validation and Acceptance

The sign-in form declares POST and becomes enabled once its existing JavaScript handler is installed. After an operator applies a verified mapping, the intended submitter sees the existing expense under its original ID. Another submitter cannot see it. Reapplying the same mapping causes no writes. A legacy retry from the verified owner returns the original ID. Invalid mappings cause no storage write. A rejected sandbox stop still leads to a delete attempt. Use local fixtures and mocked services.

## Idempotence and Recovery

Back up expense review state before applying production mappings. Repeating an identical mapping does no work. A conflicting or invalid mapping aborts startup before the expense state is written. Correct the file or remove the environment variable and restart. Development uses temporary fixtures.

## Artifacts and Notes

The review looked at `2feb139`. The branch was created from `480bf9f` and rebased onto `82d4cf8`. The local test suite reported 17 passed and zero failures.

The 2026-12-05 revision records the decision to reject duplicate assignments and protect historical reviewer notes.

## Interfaces and Dependencies

Use the Node standard library to read migration JSON, the existing account lookup in `users.js`, and existing `storage.read` and `storage.write` calls. Keep the frontend on the existing sign-in endpoint and use the locked Archil `disk` package. No dependency changes are required.
