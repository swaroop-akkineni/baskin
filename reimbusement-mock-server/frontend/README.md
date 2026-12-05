# Reimbursement mock frontend

With Docker and Docker Compose running, use `./start.sh` from the repo root to start Baskin and MongoDB. Select **Reimbursements** in the app or open [http://127.0.0.1:3000/reimbursements/](http://127.0.0.1:3000/reimbursements/).

To start the same app on the original preview port, run this from the repo root.

```sh
./reimbusement-mock-server/frontend/start.sh
```

Open [http://127.0.0.1:4173/reimbursements/](http://127.0.0.1:4173/reimbursements/). Pass a different port as the first argument if needed. Rerun the launcher after editing the frontend to rebuild the app.

Try a local receipt or the included sample, enter a USD amount, choose a category, and submit. **Your expenses** shows the latest 50 MongoDB submissions, newest first. The server stores the original image with the expense. Metadata from the browser-only preview appears with a **Demo** label on its original browser origin and stays there.

The form uses `POST /api/expenses` with multipart `receipt`, `category`, `amount_cents`, and `currency` fields. History uses `GET /api/expenses`.
