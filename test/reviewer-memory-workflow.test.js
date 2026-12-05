import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { makeExpenses } from '../expense-reviews.js';

const datasetId = '7c07188a-ecad-489f-a13a-3ed773037f7d';
const otherDatasetId = '9120077d-7946-408e-895b-0975665e726a';
const stateKey = 'expenses/state.json';
const reviewer = { id: 'finance', name: 'Finance Reviewer', role: 'reviewer', companyId: 'alpha' };
const submitter = { id: 'submitter', role: 'submitter', companyId: 'alpha' };
const expense = { merchant: 'Confidential vendor', amountMinor: 1000, currency: 'USD', categoryHint: 'gym',
  receiptText: 'Gym membership with a confidential receipt reference' };

function fixture(id = 'alpha') {
  const state = new Map();
  const storage = {
    id, mode: 'local', read: async (key) => structuredClone(state.get(key)),
    write: async (key, value) => state.set(key, structuredClone(value)),
  };
  let writes = Promise.resolve();
  const open = (reviewMemory) => makeExpenses({
    storage, env: {}, reviewMemory, auth: { employeeReference: () => 'employee-ref', getUser: () => null },
    serialize(task) {
      const result = writes.then(task);
      writes = result.catch(() => {});
      return result;
    },
    getPolicies: async () => ({ version: 0, published: [] }),
    getPolicyVersion: () => 0,
  });
  return { state, open };
}

async function pendingReview(t, app) {
  const { expense: entry } = await app.submitManual(expense, undefined, submitter);
  await t.waitFor(() => assert.equal(app.get(entry.id, reviewer)?.status, 'needs_review'));
  return entry.id;
}

test('Cognee is triggered by an explicit reviewer question and by each saved human decision', async (t) => {
  const { state, open } = fixture();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  t.after(() => release());
  const remember = t.mock.fn(async () => {
    await gate;
    return randomUUID();
  });
  const recall = t.mock.fn(async () => [{ outcome: 'approved', topics: ['gym'] }]);
  const app = await open({ datasetId, remember, recall });

  const full = await pendingReview(t, app);
  const partial = await pendingReview(t, app);
  const declined = await pendingReview(t, app);
  assert.equal((await app.retry(full, reviewer)).status, 'queued');
  await t.waitFor(() => assert.equal(app.get(full, reviewer)?.status, 'needs_review'));
  assert.equal(remember.mock.callCount(), 0);
  assert.equal(recall.mock.callCount(), 0);

  const question = { question: 'What did reviewers decide on similar memberships?' };
  await assert.rejects(app.ask(full, question, submitter), { status: 403 });
  await assert.rejects(app.ask(full, question, { ...reviewer, companyId: 'beta' }), { status: 404 });
  await assert.rejects(app.ask('unknown', question, reviewer), { status: 404 });
  await assert.rejects(app.ask(full, { question: ' ' }, reviewer), { status: 400 });
  assert.equal(recall.mock.callCount(), 0);

  const note = 'A private reviewer note.';
  const saved = await app.decide(full, { decision: 'approve', note }, reviewer);
  assert.equal(saved.status, 'approved');
  assert.equal(saved.reviewMemoryEnabled, true);
  assert.equal(saved.resolution.note, note);
  assert.equal(saved.resolution.memory, undefined);
  await t.waitFor(() => assert.equal(remember.mock.callCount(), 1));
  assert.equal(state.get(stateKey)[full].status, 'approved');
  assert.equal(state.get(stateKey)[full].resolution.memory.dataId, undefined);

  await app.decide(partial, { decision: 'approve', eligibleMinor: 500, note }, reviewer);
  await app.decide(declined, { decision: 'decline', note }, reviewer);
  await assert.rejects(app.decide(declined, { decision: 'decline', note }, reviewer), { status: 409 });
  release();
  await t.waitFor(() => assert.ok([full, partial, declined].every((id) => state.get(stateKey)[id].resolution.memory.dataId)));

  const uploads = remember.mock.calls.map(({ arguments: [payload] }) => payload);
  assert.deepEqual(uploads.map(({ outcome }) => outcome), ['approved', 'partially approved', 'declined']);
  assert.equal(new Set(uploads.map(({ memoryId }) => memoryId)).size, 3);
  for (const payload of uploads) {
    assert.deepEqual(Object.keys(payload).sort(), ['memoryId', 'outcome', 'topics']);
    assert.match(payload.memoryId, /^[a-f0-9-]{36}$/);
    assert.ok(payload.topics.includes('gym'));
    assert.doesNotMatch(JSON.stringify(payload), /confidential|private|employee-ref/i);
  }
  assert.equal(recall.mock.callCount(), 0);
  assert.deepEqual(await app.ask(full, question, reviewer), {
    decisions: [{ outcome: 'approved', topics: ['gym'] }],
  });
  assert.equal(recall.mock.callCount(), 1);
  assert.equal(recall.mock.calls[0].arguments[0].question, question.question);
  assert.deepEqual(recall.mock.calls[0].arguments[0].documents.map(({ outcome }) => outcome),
    ['approved', 'partially approved', 'declined']);
});

test('pending review memory is recovered after a restart only for the same dataset', async (t) => {
  const { state, open } = fixture();
  const unavailable = t.mock.fn(async () => { throw new Error('Cognee unavailable'); });
  const app = await open({ datasetId, remember: unavailable });
  const id = await pendingReview(t, app);
  await app.decide(id, { decision: 'decline', note: 'The receipt is missing.' }, reviewer);
  await t.waitFor(() => assert.equal(unavailable.mock.callCount(), 1));
  const pending = state.get(stateKey)[id].resolution.memory;
  assert.equal(pending.datasetId, datasetId);
  assert.equal(pending.dataId, undefined);
  assert.equal(app.get(id, reviewer).status, 'declined');

  const wrongDataset = t.mock.fn(async () => randomUUID());
  await open({ datasetId: otherDatasetId, remember: wrongDataset });
  await new Promise(setImmediate);
  assert.equal(wrongDataset.mock.callCount(), 0);

  const dataId = randomUUID();
  const recovered = t.mock.fn(async () => dataId);
  await open({ datasetId, remember: recovered });
  await t.waitFor(() => assert.equal(state.get(stateKey)[id].resolution.memory.dataId, dataId));
  assert.equal(recovered.mock.callCount(), 1);
  assert.equal(recovered.mock.calls[0].arguments[0].memoryId, pending.memoryId);

  await open({ datasetId, remember: recovered });
  await new Promise(setImmediate);
  assert.equal(recovered.mock.callCount(), 1);
});

test('reviewers get different errors for unconfigured and unavailable review memory', async (t) => {
  const { open } = fixture();
  const app = await open(null);
  const id = await pendingReview(t, app);
  await assert.rejects(app.ask(id, { question: 'Show similar decisions' }, reviewer), { status: 503 });

  const broken = await open({ datasetId, recall: async () => { throw new Error('Provider details'); } });
  await assert.rejects(broken.ask(id, { question: 'Show similar decisions' }, reviewer),
    { status: 502, message: 'Review memory is temporarily unavailable.' });
});
