# Reimbursement mock frontend

The reimbursement page runs inside the Baskin app. With Node.js 22 or later, run `npm start` from the repo root and select **Reimbursements** in the navigation. The default URL is [http://127.0.0.1:3000/reimbursements/](http://127.0.0.1:3000/reimbursements/).

To use the same port as the original preview and retain history saved on that port, run:

```sh
./reimbusement-mock-server/frontend/start.sh
```

Open [http://127.0.0.1:4173/reimbursements/](http://127.0.0.1:4173/reimbursements/). Pass a different port as the first argument if needed. Restart the app after editing the frontend.

Try a local receipt or the included sample, enter a USD amount, choose a category, and submit. **Your expenses** shows demo submissions in this browser, newest first. History stores the expense ID, amount, category, status, and date. Reloading clears the form and receipt preview.

When the backend supports amounts, wire the submission function to `POST /api/expenses`. The current backend contract accepts multipart `receipt` and `category`. The demo represents the amount as integer cents and the currency as `USD`.
