import assert from 'node:assert/strict';
import test from 'node:test';
import { companyWorkspace } from '../company-workspace.js';
import { reviewHash } from '../expense-ledger.js';
import { makeExpenses } from '../expense-reviews.js';

test('submitters can list expenses from a version 2 ledger before and after a review', async () => {
  const id = '1'.repeat(32);
  const submitter = { id: 'submitter', role: 'submitter', companyId: 'alpha' };
  const reviewer = { id: 'reviewer', name: 'Finance Reviewer', role: 'reviewer', companyId: 'alpha' };
  const expense = { merchant: 'Example Books', amountMinor: 1250, currency: 'USD' };
  const report = { category: 'Books', reason: 'A review is required.' };
  const state = new Map([
    ['orgs/alpha/expenses/state.json', { version: 2, entries: { [id]: {
      id, ownerId: submitter.id, source: { kind: 'manual' }, status: 'needs_review',
      submittedAt: '2026-12-05T12:00:00.000Z',
      expenseRef: { slot: 0, hash: reviewHash(expense) },
      reportRef: { slot: 1, hash: reviewHash(report) },
    } } }],
    [`orgs/alpha/expenses/${id}/expense-0.json`, expense],
    [`orgs/alpha/expenses/${id}/report-1.json`, report],
  ]);
  const storage = {
    mode: 'local',
    read: async (key) => structuredClone(state.get(key)),
    write: async (key, value) => state.set(key, structuredClone(value)),
  };
  const open = (company) => makeExpenses({
    storage: companyWorkspace(storage, company),
    serialize: (task) => task(),
    auth: { getUser: () => submitter },
    env: {},
    reviewMemory: null,
  });

  const app = await open('alpha');
  const [saved] = app.list(submitter);
  assert.equal(saved.id, id);
  assert.equal(saved.expense.merchant, expense.merchant);
  assert.equal(saved.report.category, report.category);
  assert.equal(app.list({ ...submitter, id: 'other' }).length, 0);
  const otherCompany = await open('beta');
  assert.equal(otherCompany.list({ ...submitter, companyId: 'beta' }).length, 0);

  await app.decide(id, { decision: 'decline', note: 'The policy does not cover books.' }, reviewer);
  const reopened = await open('alpha');
  const [reviewed] = reopened.list(submitter);
  assert.equal(reviewed.status, 'declined');
  assert.equal(reviewed.justification.text, 'The policy does not cover books.');
  assert.deepEqual(reviewed.expense, saved.expense);
  assert.deepEqual(reviewed.report, saved.report);
});
