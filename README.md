# Baskin Policy Studio

Create an expense policy in plain language, review the extracted rules and any conflicts, answer the validator's questions, and publish. Editing creates a new draft while the current published revision stays active. Archiving removes a policy from future reviews and preserves its history.

## Run the local demo

With Node.js 22 or later, run `npm start` and open http://127.0.0.1:3000. Local mode uses JSON files under `.data/` and a sample-rule validator.

1. Create and publish **Alcohol exclusion** with the text “Alcohol is never reimbursable.”
2. Create **Client dinners** with the text “Client dinners are reimbursable up to $100.”
3. Answer the conflict question with “Only food qualifies, excluding alcohol.” Publish after the new review clears.
4. Edit the published policy and check **Published revision** to see the version that remains active. Use **Revision history** to read earlier drafts and clarifications.

## Run with Archil

Use Node.js 24 LTS and install the pinned Archil SDK with `npm ci`. Create or select an Archil-managed disk in a region that supports Persistent Sandboxes. Copy `.env.example` to `.env` and set `ARCHIL_API_KEY`, `ARCHIL_REGION`, `ARCHIL_DISK_ID`, and `MODEL_API_KEY`. The validator uses an OpenAI-compatible Chat Completions endpoint that supports JSON mode. Set `MODEL_BASE_URL` and `MODEL_ID` to use another compatible endpoint or model. The sandbox needs outbound access to that endpoint.

Run one app server per organization and disk catalog. The server binds to loopback by default. The MVP assumes a trusted admin running locally. Put an authenticated access layer in front of it before exposing it to other users.

The app server uses Archil's S3-compatible object API for the catalog, revisions, and reviews. It starts an independent sandbox per review and uploads the input snapshot into the sandbox's own Archil-backed filesystem. The worker returns cited findings and extracted rules. The server checks them, stores the result, and deletes the sandbox. Pending reviews are recorded in the catalog and requeued on server restart. Each publish checks that the review matches the draft and current published policy set.

This milestone covers policy CRUD and validation. Expense intake, review decisions, and transactional budget debits are later milestones.
