# Baskin Policy Studio

Create an expense policy in plain language, review the extracted rules and any conflicts, answer the validator's questions, and publish. Editing creates a new draft while the current published revision stays active. Archiving removes a policy from future reviews and preserves its history.

## Run the local app

With Docker running and Docker Compose installed, start the app and MongoDB from the repository root.

```sh
./start.sh
```

Open [Policy Studio](http://127.0.0.1:3000). The expense API is available at the same address. The script waits for both services to be ready. Use `PORT=3100 ./start.sh` to change the host port and `docker compose down` to stop the app. Separate Docker volumes preserve local policies and expenses between runs.

For a host run with Node.js 24, use `npm ci` and `npm start`. Local policies use JSON files under `.data/`. The expense API uses MongoDB at `mongodb://127.0.0.1:27017` and database `reimbursement_mock` by default. Set `MONGODB_URI` and `MONGODB_DATABASE` in the environment or `.env` to use another instance.

## Wipe the MongoDB database

Open **Settings** in the top-right corner, click **wipe db**, and confirm. This permanently deletes all collections and data in the configured application database (`MONGODB_DATABASE`, default `reimbursement_mock`), including receipts and submissions. The app recreates its empty expense collection and indexes. Other MongoDB databases are untouched. Policies, review decisions, and budget allocations are stored separately and remain in place.

Remote access to the wipe requires the app's `ADMIN_PASSWORD`. The default local preview works without one. The Compose setting `BASKIN_LOOPBACK_PREVIEW` assumes the published port stays bound to 127.0.0.1. Remove that setting and configure admin sign-in before exposing the service.

## Try Policy Studio

Local mode uses a sample-rule validator.

1. Create and publish **Alcohol exclusion** with the text “Alcohol is never reimbursable.”
2. Create **Client dinners** with the text “Client dinners are reimbursable up to $100.”
3. Answer the conflict question with “Only food qualifies, excluding alcohol.” Publish after the new review clears.
4. Edit the published policy and check **Published revision** to see the version that remains active. Use **Revision history** to read earlier drafts and clarifications.

## Reimbursements

Select **Reimbursements** in the app header or open [the reimbursement form](http://127.0.0.1:3000/reimbursements/). Use the included receipt or upload an image, enter a USD amount, and choose a category. MongoDB stores the original receipt and expense details. **Your expenses** shows the latest 50 saved submissions.

Submitting a new reimbursement also queues an expense review against the organization's published policies. Selecting a receipt or editing autofill suggestions does not start a review. The reviewer receives the submitted amount, merchant, category, dates and any confirmed itemized purchases. The original image stays in MongoDB after submission. The confirmation and history show the decision, reason and any partial approval. Choose **View review** to inspect the evidence or resolve a flagged expense on the Reimbursements page.

Local mode runs the included deterministic reviewer. Archil mode runs the model agent in its scoped sandbox. Either can send the expense to human review when the available evidence or policies do not support a decision. Existing submissions are left unchanged.

The [frontend launcher](reimbusement-mock-server/frontend/README.md) can start the app on the original preview port, `4173`. Older browser-only entries appear with a **Demo only** label on the origin where they were created and stay in that browser.

Set the server-side `GEMINI_API_KEY` to enable editable receipt autofill. The [frontend guide](reimbusement-mock-server/frontend/README.md#receipt-autofill) lists the extraction fields and setup.

### Submit an expense through the API

Send a multipart request with a PNG or JPEG receipt up to 5 MiB and 24 megapixels. The categories are `wellness`, `gym`, and `education`. To supply an amount, use a positive integer in `amount_cents` and optionally include `currency=USD`.

```sh
curl -i http://127.0.0.1:3000/api/expenses \
  -F 'receipt=@/path/to/sample-receipt.png;type=image/png' \
  -F 'category=gym' \
  -F 'amount_cents=6400'
```

`201 Created` returns the expense ID and a `Location` header. Fetch `GET /api/expenses/<id>` for its metadata or `GET /api/expenses` for the 50 most recent expenses. The intake status stays `submitted`. New records include `review.status` (`queued`, `needs_review`, `approved`, or `declined`). A completed review includes its reason. Approved amounts use integer cents in `review.approvedMinor`. Multipart callers can provide `receipt_text` with up to 4,000 characters of itemized receipt evidence.

The Mongo insert records a pending review alongside the receipt. On startup and every 30 seconds the server retries pending handoffs using the same reimbursement ID. Retrying a handoff cannot create a second review or debit the budget twice.

The form also sends an `Idempotency-Key` with each submission. API clients can supply the same optional header (1–128 letters, digits, underscores or hyphens). Reuse a key when retrying the same receipt and fields after a lost response. A replay returns the original ID and `Location` with HTTP 200. Changing a saved submission under that key returns 409. Use a fresh key for a new expense, even if the receipt is identical.

After `npm ci`, run `npm test` to check the expense API with a MongoDB test double.

## Run with Archil

Use Node.js 24 LTS and install the pinned Archil SDK with `npm ci`. Create or select an Archil-managed disk in a region that supports Persistent Sandboxes. Copy `.env.example` to `.env` and set `ARCHIL_API_KEY`, `ARCHIL_REGION`, `ARCHIL_DISK_ID`, and `MODEL_API_KEY`. The validator uses an OpenAI-compatible Chat Completions endpoint. Set `MODEL_BASE_URL` and `MODEL_ID` to use another compatible endpoint or model. The sandbox needs outbound access to that endpoint.

Run one app server per organization and disk catalog. The server binds to loopback by default. The MVP assumes a trusted admin running locally. Put an authenticated access layer in front of it before exposing it to other users.

The app server uses Archil's S3-compatible object API for the catalog, revisions, and reviews. It starts an independent sandbox per review and uploads the input snapshot into the sandbox's own Archil-backed filesystem. The worker returns cited findings and extracted rules. The server checks them, stores the result, and deletes the sandbox. Pending reviews are recorded in the catalog and requeued on server restart. Each publish checks that the review matches the draft and current published policy set.

Expense intake uses MongoDB independently of the policy store. Give each organization its own `MONGODB_DATABASE` when several app instances share a MongoDB deployment. Ramp intake and saved reimbursements use the same review workflow described below.

On the first start with an older expense review ledger, the server copies
receipt and report details to separate files, then commits the new ledger.
An interrupted conversion can be retried. For an installation with existing
decisions, back up the organization's policy-store directory or disk before
upgrading. Older releases cannot read the new ledger format. To roll back,
restore the matching backup before starting the older release.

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

## Expense reviews and Ramp intake

Open **Reimbursements** to submit a receipt. To inspect a review from any
source, including Ramp, open `/reimbursements/?review=<review-id>`. Review
IDs are available from `GET /api/expense-reviews`. The local demo budget
starts at USD 40. A qualifying expense above the remaining budget can receive
a partial approval.

Each Archil expense review starts a **new sandbox**, including retries.
Configure a distinct `ARCHIL_DISK_ID` per organization. The server stages the
published policy snapshot and selected receipt, company, finance, and HR
records under a unique job subdirectory on that disk. The sandbox mounts only
that subdirectory at `/context` with read-only access. Its separate workspace
at `/workspace` is writable.

The model starts with the expense summary. It calls `context_catalog` to see
record titles and policy categories, then uses `search_context` for small
matching excerpts or `read_context_record` for bounded text and rule pages.
Adapters should supply concise, relevant records instead of exporting raw
tables. The worker verifies that the agent consulted its cited records, and
the server verifies policy and evidence citations before applying budget
limits. The sandbox is deleted after the run, and the server removes the
staged objects. While the server is running, a periodic cleanup also removes
abandoned staging files older than one hour. Active jobs are excluded.

New policies record whether a receipt is required. The server also checks
for uncited restrictions that overlap the cited rules. If their application
is unclear, the expense goes to human review. Existing published revisions
and completed decisions remain readable.

- Set `YOU_API_KEY` to enable You.com search in Archil mode. The search tool
  sends the merchant name in a fixed public query. It does not send receipts,
  employee identifiers, policy text, or internal records to You.com.
- Set `EXPENSE_BUDGETS_JSON` to a JSON map such as
  `{"default":{"currency":"USD","limitMinor":4000}}`. Add named buckets using
  the names in your published policies. Values are in minor units. The server
  serializes decisions and commits their status and budget allocations together.
  Receipt text and detailed reports are stored separately so saving one decision
  does not rewrite every past receipt. A failed completion write retries
  automatically. Keep one running app server per organization catalog.
  An expense without a matching budget goes to human review.
- To ingest from Ramp, expose `POST /webhooks/ramp` over HTTPS and configure
  `RAMP_WEBHOOK_SECRET`, `RAMP_BUSINESS_ID`, and either `RAMP_CLIENT_ID` plus
  `RAMP_CLIENT_SECRET`, or `RAMP_ACCESS_TOKEN`. Subscribe to
  `transactions.cleared`, `reimbursements.ready_for_review`, or both. Use the
  corresponding `transactions:read` and `reimbursements:read` scopes. Set
  `RAMP_FETCH_RECEIPTS=true` with `receipts:read` to pull OCR line items.
- To activate a Ramp subscription, retrieve the signed challenge with
  `GET /api/integrations/ramp/verification` and submit it to Ramp's subscription
  verify endpoint. The challenge route requires `ADMIN_PASSWORD`. Username is
  `admin`. If exposing the app over HTTPS, set that password or expose only the
  webhook path and protect the admin routes separately. Ramp deliveries are
  deduplicated by business and resource ID before review.

See the [Ramp webhook guide](https://docs.ramp.com/developer-api/v1/webhooks),
[Ramp receipts API](https://docs.ramp.com/developer-api/v1/api/receipts), and
[You.com Search API](https://you.com/docs/api-reference/search/v1-search).

### Optional company, finance, and HR context

To store internal company reference material on Archil, send
`PUT /api/expense-context` with
`{"records":[{"id":"vendor-guide","title":"Vendor guide","text":"..."}]}`.
The request replaces the organization's reference records.

Set `FINANCE_CONTEXT_URL` or `HR_CONTEXT_URL` to a read-only adapter for your
actual system of record. Each endpoint optionally takes a bearer token via its
corresponding `*_CONTEXT_TOKEN` variable. Both endpoints accept a JSON POST and
return `{"records":[{"id":"unique-id","title":"Evidence name","text":"Relevant facts"}]}`.
Use an empty records array when there is no match.

| Adapter | Request | Example evidence |
| --- | --- | --- |
| Finance | Expense source, merchant, amount in minor units, currency | Vendor coding, cost center, or applicable spending restrictions |
| HR | Expense source and the employee reference, when available | Department, eligibility, or employment status relevant to the policy |

The agent reads available records from the sandbox. If a configured endpoint
fails, the expense goes to human review. A missing employee reference skips
the HR lookup. The connectors supply evidence. Budget debits are recorded in
Baskin using the configured budget limits.

Customize expense review in [agent/expense-instructions.md](agent/expense-instructions.md)
and [agent/expense-tools.js](agent/expense-tools.js).

### Optional Cognee review lessons

When a human resolves a flagged expense, they can select **Save a reusable
lesson with this decision** and enter a topic, when it applies, and what to
check. They can also use **Save a reusable lesson** on a previously resolved
case. Start with a short, generalized lesson. Keep personal information in
the private decision note. Baskin saves the decision and lesson locally first.
It publishes the lesson with `remember` in the background and retries pending
writes. Refresh the lesson status to see when it is **Indexed in Cognee**.

Publishing works in local preview and Archil modes. Set `COGNEE_BASE_URL`,
`COGNEE_API_KEY`, `COGNEE_TENANT_ID`, and `COGNEE_DATASET_ID` in `.env` or the
environment, then restart the app. Use the workspace API URL and tenant ID from
the Cognee dashboard's API Keys page. The dataset should belong to the Baskin
organization. `COGNEE_LESSONS_FILE` is optional and used for the demo seed
command below. A lesson saved while publishing is disabled stays in Baskin
until the app starts with Cognee configured.

In Archil mode, Baskin can retrieve up to three approved lessons before it
starts the expense review agent. It searches one configured dataset using
known category and purchase-type labels. Baskin derives those labels locally.
The query contains no raw receipt text, merchant, employee information, or
payment details. The agent uses the lessons to find current evidence. If
Cognee is unavailable, the review proceeds with its usual inputs.

For a demo, create an empty Cognee Cloud dataset. Set the five `COGNEE_*`
values in `.env.example` in your own `.env` or shell environment. Use the
workspace API URL and tenant ID from the dashboard's API Keys page. On a
host run, set `COGNEE_LESSONS_FILE=.data/cognee-lessons.json` and run:

```sh
mkdir -p .data
node --env-file-if-exists=.env scripts/seed-review-lessons.js
npm start
```

The seed command uploads three built-in synthetic lessons with `remember`,
writes a local manifest linking their Cognee document IDs to the approved text,
and verifies that the review agent's adapter can recall the workshop lesson.
The demo dataset must be empty or contain only those exact synthetic lessons.
Baskin loads the manifest on startup. The agent can get matching lessons from
that manifest and from human decisions indexed in the configured dataset. For
Docker Compose, set the manifest path to
`/app/.data/cognee-lessons.json`, run `./start.sh`, then run
`docker compose exec app node scripts/seed-review-lessons.js` and
`docker compose restart app`. The local preview uses a deterministic reviewer.
Use Archil mode to see recalled lessons reach the review agent.

### Expense review evals

Run `npm test` for deterministic replays of the two finance and HR travel
cases, the two merchant research cases, and their ambiguity controls. The
scripted model responses exercise the worker, tools, citations, and server-side
decision checks.

To score the actual model on the same synthetic cases, configure
`MODEL_API_KEY` or `OPENAI_API_KEY` and run
`EXPENSE_EVAL_LIVE=1 node --test evals/expense.test.js`.
The model is live in this mode. The finance, HR, and You.com records remain
fixed fixtures so the expected decisions are repeatable.

Manual JSON review submissions use `POST /api/expense-reviews`. The multipart reimbursement API stays at `/api/expenses`. Review decisions are saved in Baskin and do not initiate payments or write back to Ramp.
