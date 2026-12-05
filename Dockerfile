FROM node:24-bookworm-slim

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js review.js storage.js validator.js expenses.js receipt-extraction.js reimbursement-reviews.js expense-reviews.js expense-ledger.js expense-context.js expense-decision.js expense-worker.js expense-workspace.js ramp.js sandbox.js review-memory.js ./
COPY agent/ agent/
COPY scripts/seed-review-lessons.js scripts/
COPY public/ public/
COPY reimbusement-mock-server/frontend/ reimbusement-mock-server/frontend/
RUN mkdir -p /app/.data && chown node:node /app/.data

USER node
CMD ["node", "server.js"]
