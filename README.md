# Baskin Policy Studio

Create an expense policy in plain language, review the extracted rules and any conflicts, answer the validator's questions, and publish. Editing creates a new draft while the current published revision stays active. Archiving removes a policy from future reviews and preserves its history.

## Run the local demo

With Node.js 22 or later, run `npm start` and open http://127.0.0.1:3000. Local mode uses JSON files under `.data/` and a sample-rule validator.

1. Create and publish **Alcohol exclusion** with the text “Alcohol is never reimbursable.”
2. Create **Client dinners** with the text “Client dinners are reimbursable up to $100.”
3. Answer the conflict question with “Only food qualifies, excluding alcohol.” Publish after the new review clears.
4. Edit the published policy and check **Published revision** to see the version that remains active. Use **Revision history** to read earlier drafts and clarifications.

## Run with Archil

Use Node.js 24 LTS and install the pinned Archil SDK with `npm ci`. Create or select an Archil-managed disk in a region that supports Persistent Sandboxes. Copy `.env.example` to `.env` and set `ARCHIL_API_KEY`, `ARCHIL_REGION`, `ARCHIL_DISK_ID`, and `MODEL_API_KEY`. The validator uses an OpenAI-compatible Chat Completions endpoint. Set `MODEL_BASE_URL` and `MODEL_ID` to use another compatible endpoint or model. The sandbox needs outbound access to that endpoint.

Run one app server per organization and disk catalog. The server binds to loopback by default. The MVP assumes a trusted admin running locally. Put an authenticated access layer in front of it before exposing it to other users.

The app server uses Archil's S3-compatible object API for the catalog, revisions, and reviews. It starts an independent sandbox per review and uploads the input snapshot into the sandbox's own Archil-backed filesystem. The worker returns cited findings and extracted rules. The server checks them, stores the result, and deletes the sandbox. Pending reviews are recorded in the catalog and requeued on server restart. Each publish checks that the review matches the draft and current published policy set.

Baskin stores expense decisions internally. A Ramp card transaction has already
settled by the time this app reviews it. Expense decisions do not initiate
payments or send approval, decline, or adjudication callbacks to Ramp.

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

## Expenses and Ramp intake

Open `/expenses` to submit a sample expense, see the agent's category and
reason, open its citations, or resolve a flagged expense with a decision note.
In local mode, publish the client-dinner policy above, then submit a USD 41
client dinner with a business purpose and itemized receipt text. The local demo
budget starts at USD 40. The first qualifying expense can be partially approved
for USD 40. Local mode uses a deterministic reviewer.

Each Archil expense review starts a **new sandbox**, including retries. Its own
Archil-backed filesystem receives the exact published policy set and evidence
for the job. The agent reads that snapshot, can use You.com for public merchant
research, and returns a structured proposal. The server checks evidence and
policy citations, applies caps and budget limits, and saves the outcome. The
sandbox is deleted after the run and has a deletion timeout as a fallback.

- Set `YOU_API_KEY` to enable You.com search in Archil mode. The search tool
  sends the merchant name in a fixed public query. It does not send receipts,
  employee identifiers, policy text, or internal records to You.com.
- Set `EXPENSE_BUDGETS_JSON` to a JSON map such as
  `{"default":{"currency":"USD","limitMinor":4000}}`. Add named buckets using
  the names in your published policies. Values are in minor units. The server
  serializes decisions and records approvals and their budget allocations in
  one Archil object. Keep one running app server per organization catalog.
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
