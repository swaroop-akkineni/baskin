# Baskin Policy Studio

Create an expense policy in plain language, review the extracted rules and any conflicts, answer the validator's questions, and publish. Editing creates a new draft while the current published revision stays active. Archiving removes a policy from future reviews and preserves its history.

## Run the local demo

With Node.js 22 or later, run `npm start` and open http://127.0.0.1:3000. Local mode uses JSON files under `.data/` and a sample-rule validator.

1. Create and publish **Alcohol exclusion** with the text “Alcohol is never reimbursable.”
2. Create **Client dinners** with the text “Client dinners are reimbursable up to $100.”
3. Answer the conflict question with “Only food qualifies, excluding alcohol.” Publish after the new review clears.
4. Edit the published policy and check **Published revision** to see the version that remains active. Use **Revision history** to read earlier drafts and clarifications.

## Reimbursements

Select **Reimbursements** in the app header or visit `/reimbursements/`. Use the included receipt or upload an image, enter a USD amount, and choose a category. The demo keeps submission history in the current browser. See [reimbursement startup and demo notes](reimbusement-mock-server/frontend/README.md) for the original preview port.

## Run with Archil

Use Node.js 24 LTS and install the pinned Archil SDK with `npm ci`. Create or select an Archil-managed disk in a region that supports Persistent Sandboxes. Copy `.env.example` to `.env` and set `ARCHIL_API_KEY`, `ARCHIL_REGION`, `ARCHIL_DISK_ID`, and `MODEL_API_KEY`. The validator uses an OpenAI-compatible Chat Completions endpoint. Set `MODEL_BASE_URL` and `MODEL_ID` to use another compatible endpoint or model. The sandbox needs outbound access to that endpoint.

Run one app server per organization and disk catalog. The server binds to loopback by default. The MVP assumes a trusted admin running locally. Put an authenticated access layer in front of it before exposing it to other users.

The app server uses Archil's S3-compatible object API for the catalog, revisions, and reviews. It starts an independent sandbox per review and uploads the input snapshot into the sandbox's own Archil-backed filesystem. The worker returns cited findings and extracted rules. The server checks them, stores the result, and deletes the sandbox. Pending reviews are recorded in the catalog and requeued on server restart. Each publish checks that the review matches the draft and current published policy set.

This milestone covers policy CRUD and validation. Expense intake, review decisions, and transactional budget debits are later milestones.

## Customize the review agent

The Archil worker runs an AI SDK `ToolLoopAgent`. The provider endpoint must
support Chat Completions, function calling, and JSON Schema structured outputs.

| File or setting | What to change |
| --- | --- |
| [agent/instructions.md](agent/instructions.md) | Review criteria, terminology, and how the agent asks for clarification |
| [agent/tools.js](agent/tools.js) | Read-only review tools and the data they expose |
| [agent/config.js](agent/config.js) | Model defaults, output token limit, and timeout |
| `POLICY_AGENT_MAX_STEPS` | Maximum model calls per review, from 2 to 12, default 5 |
| [agent/schema.js](agent/schema.js) | The model's output contract. Keep it compatible with the server's citation checks and the editor. |

Restart the app after editing the agent files. The server bundles the agent once
at startup and uploads the bundle, instructions, and review snapshot to each
sandbox. The sandbox can start without running an npm install. The agent reads
the published snapshot and can check its draft rules for exact-scope conflicts.
The app server verifies the citations and publish conditions before it saves
or activates a revision.
