# Reimbursement mock frontend

With Docker and Docker Compose running, use `./start.sh` from the repo root to start Baskin and MongoDB. Select **Reimbursements** in the app or open [http://127.0.0.1:3000/reimbursements/](http://127.0.0.1:3000/reimbursements/).

To start the same app on the original preview port, run this from the repo root.

```sh
./reimbusement-mock-server/frontend/start.sh
```

Open [http://127.0.0.1:4173/reimbursements/](http://127.0.0.1:4173/reimbursements/). Pass a different port as the first argument if needed. Rerun the launcher after editing the frontend to rebuild the app.

Try a local receipt or the included sample, enter a USD amount, choose a category, and submit. **Your expenses** shows the latest 50 MongoDB submissions, newest first. The server stores the original image with the expense. Metadata from the browser-only preview appears with a **Demo** label on its original browser origin and stays there.

The form uses `POST /api/expenses` with multipart `receipt`, `category`, `amount_cents`, and `currency` fields and optional reviewed receipt details. Each saved submission is queued for policy review. The confirmation and **Your expenses** show the outcome. **View review** opens the evidence and decision on this page. History uses `GET /api/expenses`.

## Receipt autofill

Set `GEMINI_API_KEY` in the ignored `.env` file at the repository root, then restart the app. The default model is `gemini-4-hydrogen`. Use synthetic or redacted receipts with an unpaid Gemini project. Use a billing-enabled project for real receipts.

When autofill is enabled, selecting a receipt sends its image to Gemini. The suggested fields stay editable. Only Submit saves the original image and the reviewed expense to MongoDB. Manual entry is available without autofill.

`POST /api/expenses/extract` accepts a multipart `receipt` file. The server asks Hydrogen for this JSON shape and returns it in `details`.

```json
{
  "merchant": "Example Bookshop",
  "amount_cents": 2399,
  "currency": "USD",
  "purchase_date": "2026-12-03",
  "posted_date": null,
  "purchaser": null,
  "merchant_address": "Boston, MA 02110",
  "receipt_text": "Field guide $23.99"
}
```

Fields can be `null` when the image does not establish a value. Purchase and posted dates use `YYYY-MM-DD`. The purchaser is the name shown as the buyer on the document. The form currently saves USD expenses.
