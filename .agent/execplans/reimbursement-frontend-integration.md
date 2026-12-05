# Connect the Baskin reimbursement page to MongoDB


Maintain this plan according to ~/.codex/skills/execplans/references/PLANS.md.

## Purpose / Big Picture


People can open Reimbursements from Baskin's navigation, submit a receipt and USD amount, then find that expense again after a browser refresh. Policies and Reimbursements use one local server. The expense API writes to MongoDB and returns the saved expense ID.

## Progress


- [x] (2026-12-05) Pulled the policy studio from origin/main and tested the separate reimbursement page, shared navigation and its browser-only flow.
- [x] (2026-12-05) Inspected the reimbursement service branch and confirmed the request, list and response formats.
- [x] (2026-12-05) Combined the Node backend and the reimbursement page in one server and Docker image.
- [x] (2026-12-05) Connected submission and history to the expense API with visible errors and retry for history reads.
- [x] (2026-12-05) Verified the app and MongoDB on a separate test port and started a fresh live preview on port 4173.

## Surprises & Discoveries


The backend and policy studio use the same Node HTTP server. The backend provides a list of the 50 most recent submissions and may contain older amounts left blank. The earlier browser demo stored metadata only. Original images from those earlier submissions are absent, so those rows can only remain local.

## Decision Log


On 2026-12-05 Codex chose to use same-origin requests from the reimbursement page. Both pages run on one port. Keep earlier browser demo records visible with a Demo label. Save new receipts only through the API, display the confirmed server record, and surface storage errors. Keep port 4173 for the live preview so this browser retains access to its existing demo entries.

## Outcomes & Retrospective


The shared app serves Policy Studio and the reimbursement page. In the test stack, a browser uploaded a receipt, saved a USD amount in MongoDB and saw the same expense from a fresh browser. A policy published through the UI was still available after the app restarted. While MongoDB was stopped, the expense API returned HTTP 503 and the policy API remained available. The live preview uses its own Docker volumes.

## Context and Orientation


Use the Baskin frontend worktree. server.js serves policy and reimbursement assets and connects the expense routes in expenses.js to MongoDB. public/index.html holds the policy screen, and reimbusement-mock-server/frontend/index.html, styles.css and app.js implement the expense form and history. compose.yaml lets Docker start the app and MongoDB together, storing their data in Docker volumes.

## Plan of Work


First incorporate the backend branch and keep both the expense endpoints and the separate page in server.js. Include reimbursement assets in Dockerfile and ensure the frontend launcher runs the shared app. Verify that both routes load using the Docker startup script.

Next change the reimbursement client to post the selected File, category, amount_cents and currency as FormData, a browser object for sending fields and files together. Read the saved expense list at startup. Label historical browser-only records as Demo. Keep a validation or submit error visible while retaining the current inputs. Update the table after a confirmed insert and show a retry control when loading history fails.

## Concrete Steps


Run from the Baskin repo root. With Docker running, start both components using:

    ./reimbusement-mock-server/frontend/start.sh

Open http://127.0.0.1:4173/reimbursements/. Use the Forma Athletics sample, enter 64.00 USD, choose Gym and submit. The API should return HTTP 201. A subsequent GET /api/expenses in the browser should include the same ID and amount. Run npm ci and npm test on the host to run the eight backend endpoint tests.

## Validation and Acceptance


Check that Policies is still navigable. Submit the sample receipt and confirm the saved ID matches one returned by an API lookup. Reload and open the page in a clean browser context to verify the history comes from MongoDB. Run the acceptance check on a disposable Compose project and port. With MongoDB unavailable, the app should show an error and preserve a submittable form while the Policies route stays usable.

## Idempotence and Recovery


Use a project name dedicated to local verification to avoid touching anyone else's Docker data. Keep previously generated demo metadata in its existing browser key. Do not upload old demo records. The browser will retry reads on demand. The user can retry an unsuccessful write manually using the same form.

## Artifacts and Notes


The disposable verification ran on port 4183 under Docker Compose project baskin-frontend-check. The live preview runs at http://127.0.0.1:4173 with project baskin-frontend-preview.

Observed results:

    npm test: 8 passed
    Browser: policy publish, Mongo-backed submission and history in a fresh browser passed
    MongoDB stopped: expenses HTTP 503 and policies HTTP 200
    After restart: same expense ID and published policy available
    Live preview: GET /healthz returned {"status":"ok"}

## Interfaces and Dependencies


POST /api/expenses accepts multipart receipt, category, amount_cents and currency fields. GET /api/expenses returns an object with an expenses array, newest first. The API provides id, category, status, submitted_at, optional amount_cents and currency, and receipt media type and size. Errors include error.code and error.message. The application uses Node 22 or newer and Docker Compose for local MongoDB.

Revision on 2026-12-05 recorded the new API scope and the validation steps for the integrated page.

Revision on 2026-12-05 recorded the implementation and browser, recovery and live preview evidence.
