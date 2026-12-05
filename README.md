# Baskin Policy Studio

Create an expense policy in plain language, review the extracted rules and any conflicts, answer the validator's questions, and publish. Editing creates a new draft while the current published revision stays active. Archiving removes a policy from future reviews and preserves its history.

## Run the local app

With Docker running and Docker Compose installed, start the app and MongoDB from the repository root.

```sh
./start.sh
```

Open [Policy Studio](http://127.0.0.1:3000). The expense API is available at the same address. The script waits for both services to be ready. Use `PORT=3100 ./start.sh` to change the host port and `docker compose down` to stop the app. Separate Docker volumes preserve local policies and expenses between runs.

For a host run with Node.js 24, use `npm ci` and `npm start`. Local policies use JSON files under `.data/`. The legacy reimbursement API uses MongoDB at `mongodb://127.0.0.1:27017` and database `reimbursement_mock` by default. Set `MONGODB_URI` and `MONGODB_DATABASE` in the environment or `.env` to use another instance.

## Create the first accounts

Baskin has two roles. **Submitters** can enter expenses and see their own
outcomes, including Ramp expenses linked to their accounts. **Reviewers** can
create, review, publish, and archive policies. They can filter across all
expense review statuses, see the submitter, retry pending cases, and resolve
them with a note. The legacy MongoDB reimbursement API is reviewer-only.

Create a reviewer and a submitter from the repository root. Each command reads
a password of at least 12 characters from standard input. In Bash or Zsh, the
following keeps the password out of the command history.

```sh
printf 'Reviewer password: '; read -rs baskin_password; printf '\n'
printf '%s\n' "$baskin_password" | node --env-file-if-exists=.env user-add.js reviewer reviewer "Expense reviewer"
unset baskin_password

printf 'Submitter password: '; read -rs baskin_password; printf '\n'
printf '%s\n' "$baskin_password" | node --env-file-if-exists=.env user-add.js submitter alice "Alice"
unset baskin_password
```

For a Ramp-linked submitter, append the Ramp business UUID and Ramp user UUID
after the display name at creation. With Docker, pipe each password into
`docker compose exec -T app node user-add.js` with the same arguments, then
restart the app container. The app loads the account file on startup. The file
defaults to `users.json` under `DATA_DIR` and can be changed with
`BASKIN_USERS_FILE`. It stores salted password hashes and should stay outside
version control. Restarting the server signs out current sessions.

For a private shared demo env, set `BASKIN_USERS_BASE64` to a single-line base64
encoding of the account JSON. The server validates it and uses those accounts in
place of its local users file. It preserves the account IDs and passwords across
host and Docker setups. Keep this value private because it contains the same
salted password hashes as the account file.

For the loopback-only Compose preview, pass `--local-demo` before the role to
create `reviewer` and `submitter` accounts with shorter passwords. Use the same
hidden input above. For example, pipe the password into
`docker compose exec -T app node user-add.js --local-demo reviewer reviewer "Reviewer"`.
Use `--local-demo submitter submitter "Submitter"` for the second account.

Previously anonymous manual expenses remain visible to reviewers as unlinked.
Submitters see their own agent notes, policy and receipt evidence, public sources,
and the final justification. Internal finance and HR excerpts stay on the
reviewer side. A human decision adds its own note and preserves the agent's
findings.

## Try Policy Studio

Local mode uses a sample-rule validator.

1. Create and publish **Alcohol exclusion** with the text “Alcohol is never reimbursable.”
2. Create **Client dinners** with the text “Client dinners are reimbursable up to $100.”
3. Answer the conflict question with “Only food qualifies, excluding alcohol.” Publish after the new review clears.
4. Edit the published policy and check **Published revision** to see the version that remains active. Use **Revision history** to read earlier drafts and clarifications.

Each policy draft gets one round of clarification questions. Submitting answers
publishes verified rules if there is no unresolved conflict. If rules conflict
or no rules can be verified, edit the policy text and save a new draft.

## Reimbursements

Submitters land on [the reimbursement form](http://127.0.0.1:3000/expenses)
after signing in. The older `/reimbursements/` link opens this same screen.
Upload a PNG or JPEG receipt, use the sample, or provide itemized text. Select
**Autofill from receipt** to extract the merchant, total, currency when visible,
and line items. Check the editable fields, choose a category, and submit. Track
the review under **Your expenses**. Autofill uses Gemini when `GEMINI_API_KEY`
is configured and otherwise uses the vision-capable model configured through
`RECEIPT_MODEL_ID` or `MODEL_ID`.
Reviewers use the same route for the review inbox.

In Archil mode, new uploads are stored with the expense in Archil. The reviewer
and submitter can open the saved receipt. The agent can transcribe the receipt
in its sandbox when the model supports image input. If transcription is
unavailable, reviewers can still inspect the original image.

Reviewers can open Settings to see whether database reset is enabled. For local
administration of the legacy MongoDB database, set `BASKIN_ENABLE_DATABASE_RESET=true`
and restart Baskin to enable the wipe control. The reset requires confirmation
and applies to the configured MongoDB database.

### Legacy MongoDB reimbursement API

Send a multipart request with a PNG or JPEG receipt up to 5 MiB and 24 megapixels. The categories are `wellness`, `gym`, and `education`. To supply an amount, use a positive integer in `amount_cents` and optionally include `currency=USD`.

```sh
curl -i http://127.0.0.1:3000/api/expenses \
  -F 'receipt=@/path/to/sample-receipt.png;type=image/png' \
  -F 'category=gym' \
  -F 'amount_cents=6400'
```

`201 Created` returns the expense ID and a `Location` header. Fetch `GET /api/expenses/<id>` for its metadata or `GET /api/expenses` for the 50 most recent expenses. MongoDB stores the original receipt bytes. The JSON responses include the receipt type and size.

After `npm ci`, run `npm test` to check the expense API with a MongoDB test double.

## Run with Archil

Use Node.js 24 LTS and install the pinned Archil SDK with `npm ci`. Create or select an Archil-managed disk in a region that supports Persistent Sandboxes. Copy `.env.example` to `.env` and set `ARCHIL_API_KEY`, `ARCHIL_REGION`, `ARCHIL_DISK_ID`, `ARCHIL_S3_ACCESS_KEY_ID`, `ARCHIL_S3_SECRET_ACCESS_KEY`, and `MODEL_API_KEY`. Create the S3 credential pair as an authorized user of the disk. Set `MODEL_BASE_URL` and `MODEL_ID` for OpenAI-compatible Chat Completions providers. The sandbox needs outbound access to the configured endpoint.

For direct OpenAI GPT-6.2 Sol, set `MODEL_BASE_URL=https://api.openai.com/v1` and `MODEL_ID=gpt-6.2-sol`. Supply the OpenAI credential as `MODEL_API_KEY` or, when `MODEL_API_KEY` is unset, as `OPENAI_API_KEY`. Baskin uses the Responses API with low reasoning for this model.

The server binds to loopback by default. For HTTPS deployments, configure `SESSION_SECURE=true` and `PUBLIC_ORIGIN` to match the public URL.

The app server uses Archil's S3-compatible object API for the catalog, revisions, and reviews. It starts an independent sandbox per review and uploads the input snapshot into the sandbox's own Archil-backed filesystem. The worker returns cited findings and extracted rules. The server checks them, stores the result, and deletes the sandbox. Pending reviews are recorded in the catalog and requeued on server restart. Each publish checks that the review matches the draft and current published policy set.

The legacy MongoDB reimbursement API remains available for older records. New app submissions and Ramp intake use the Archil-backed review workflow described below.

## Company workspaces

One API can host multiple companies. Each account has a server-side
`companyId` and role. The API derives the workspace from the authenticated
account and uses that company’s disk-specific S3 credentials. The Archil API
key is used to launch and manage review sandboxes. Each sandbox receives an
uploaded packet of published policies and expense evidence, without storage
credentials or a company disk mount.

Set `BASKIN_COMPANIES_FILE=.data/companies.json` to use a company registry.
Keep the registry private because it contains credentials. Each entry needs its
own Archil disk and a credential pair generated for that disk.

```json
[
  {
    "id": "acme",
    "diskId": "dsk-example",
    "region": "aws-us-east-1",
    "accessKeyId": "<disk S3 access key ID>",
    "secretAccessKey": "<disk S3 secret access key>"
  }
]
```

Set `BASKIN_COMPANY_ID=acme` when running `user-add.js` for that company.
For existing single-company deployments, accounts without `companyId`
inherit the sole configured company and the existing object paths stay intact.
When moving a company to a new disk, copy its existing `orgs/<company>/`
objects before pointing its registry entry at the new disk.

For Ramp, add a `ramp` object to the company entry with `businessId`,
`webhookSecret`, and either `accessToken` or `clientId` and `clientSecret`.
Set its webhook URL to `/webhooks/ramp/<company-id>`. The server checks both
the signing secret and the Ramp business before accepting a review event.
Company entries may also set `context.financeUrl`, `context.financeToken`,
`context.hrUrl`, `context.hrToken`, and a `budget` object in the same format
as `EXPENSE_BUDGETS_JSON`. In registry mode each company has its own legacy
MongoDB database named `baskin_<company-id>`.

To test Archil’s cross-disk denial using disposable disks, run
`BASKIN_TEST_ARCHIL_ISOLATION=1 node --env-file=.env --test test/company-isolation.test.js`.

### Reviewer memory

Set `COGNEE_BASE_URL`, `COGNEE_API_KEY`, and `COGNEE_DATASET_ID` in the
server environment or a private `.env` for a single company. Use a dedicated
Baskin dataset. Set `COGNEE_TENANT_ID` if the Cognee server requires a tenant
header. With a company registry, put `baseUrl`, `apiKey`, `datasetId`, and an
optional `tenantId` in that company's private `cognee` object. Each company
uses a distinct dataset.

Reviewers can open a case and submit a question under **Past review decisions**.
The lookup uses fixed expense topics and returns matching outcomes from that
company's ledger. After a reviewer saves an approval or decline, Baskin queues
its outcome for Cognee and retries publication if it fails. Baskin keeps free-text
questions, decision notes, receipt details, and account identifiers in the app.

### Restore verified owners of older expenses

Back up the expense state and verify each unlinked manual expense against a
submitter account in the same company. Store a private JSON array of objects
with `expenseId` and `ownerId`. Set `BASKIN_LEGACY_EXPENSE_OWNERS_FILE` to its
path on the server, or use the company's `legacyExpenseOwnersFile` field in
registry mode. For Docker, put the file in the mounted data directory and use
its container path. Baskin validates and saves the links on startup. The saved
links persist after you remove the setting.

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

Open `/expenses` to submit a sample expense, see the agent's category and
reason, open its citations, or resolve a flagged expense with a decision note.
In local mode, publish the client-dinner policy above, then submit a USD 41
client dinner with a business purpose and itemized receipt text. The local demo
budget starts at USD 40. The first qualifying expense can be partially approved
for USD 40. Local mode uses a deterministic reviewer.

Each Archil expense review starts a **new sandbox**, including retries. The
server uploads the published policy snapshot and selected receipt, company,
finance, and HR records to the sandbox's own filesystem under
`/workspace/context`.

The model starts with the expense summary and a catalog page of record titles
and policy categories. It can call `context_catalog` for more entries,
`search_context` for small matching excerpts, or `read_context_record` for
bounded text and rule pages. A separate model call converts the consulted
evidence into a structured decision without exposing research tools.
Adapters should supply concise, relevant records instead of exporting raw
tables. The worker verifies that the agent consulted its cited records, and
the server verifies policy and evidence citations before applying budget
limits. Archil deletes the sandbox and its input packet after the run.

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
  verify endpoint while signed in as a reviewer. Ramp deliveries are deduplicated
  by business and resource ID. Baskin links Ramp expenses to submitters using the
  verified Ramp business and user IDs. Unlinked expenses go to human review.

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

### Expense review evals

Run `npm test` for deterministic replays of the two finance and HR travel
cases, the two merchant research cases, and their ambiguity controls. It also
covers client dinners with a policy cap, a nearly exhausted budget, and a
missing required receipt. Twenty company scenarios also cover lodging, commuting,
training, software, equipment, team meals, conferences, professional dues, duplicate
invoices, and mobile data. The scripted model responses exercise the worker,
tools, citations, and server-side decision checks.

To score the actual model on the same synthetic cases, configure
`MODEL_API_KEY` or `OPENAI_API_KEY` and run
`EXPENSE_EVAL_LIVE=1 node --env-file-if-exists=.env --test evals/expense.test.js`.
The model is live in this mode. The finance, HR, and You.com records remain
fixed fixtures so the expected decisions are repeatable.

Set `EXPENSE_EVAL_ARCHIL=1` instead to run the model and the worker inside an
actual Archil sandbox for every case. Use Node.js 24 and set `ARCHIL_API_KEY`,
`ARCHIL_REGION`, and the model settings in the environment or `.env`:

```sh
EXPENSE_EVAL_ARCHIL=1 node --env-file-if-exists=.env --test evals/expense.test.js
```

Live model evals upload their input packet the same way as expense reviews.
The separate mount isolation probe stages two workspaces and verifies what each
sandbox can read. With no `ARCHIL_DISK_ID`, the harness creates and removes a
disposable disk for the probe. Live eval logs show sandbox creation, readiness,
and cleanup for each case.

New review submissions use `POST /api/expense-reviews` with JSON for text-only expenses or multipart form data for image receipts. The legacy multipart API remains at `/api/expenses`. Review decisions are saved in Baskin and do not initiate payments or write back to Ramp.
