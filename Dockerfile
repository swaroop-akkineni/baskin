FROM node:24-bookworm-slim

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY archil-s3.js companies.js company-workspace.js server.js review.js review-memory.js storage.js validator.js expenses.js receipt-extraction.js reimbursement-reviews.js expense-reviews.js expense-context.js expense-decision.js expense-ledger.js expense-worker.js expense-workspace.js legacy-expense-owners.js ramp.js sandbox.js users.js user-add.js ./
COPY agent/ agent/
COPY public/ public/
COPY reimbusement-mock-server/frontend/ reimbusement-mock-server/frontend/
RUN mkdir -p /app/.data && chown node:node /app/.data

USER node
CMD ["node", "server.js"]
