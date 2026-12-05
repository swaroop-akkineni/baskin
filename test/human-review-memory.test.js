import assert from 'node:assert/strict';
import test from 'node:test';
import { makeExpenses } from '../expense-reviews.js';

const datasetId = '3c66fd14-1961-4ce1-a1a0-9ea501250d2e';
const dataId = 'db91f132-131b-48d2-90a3-8b805750ba43';
const reusableLesson = {
  topic: 'food',
  appliesWhen: 'A meal or snack is submitted as wellness.',
  check: 'Check the itemized receipt for food and apply the published food policy.',
};
const privateNote = 'Private decision note for employee-127 and order QA-002.';
const receiptText = 'Bagels and coffee. Receipt reference ORDER-002.';

function fixture(t) {
  for (const key of ['EXPENSE_BUDGETS_JSON', 'FINANCE_CONTEXT_URL', 'HR_CONTEXT_URL']) {
    const previous = process.env[key];
    delete process.env[key];
    t.after(() => { if (previous !== undefined) process.env[key] = previous; });
  }
  const contents = new Map();
  return (publishLessons, createWorker) => {
    let writes = Promise.resolve();
    return makeExpenses({
      org: 'test', publishLessons, ...(createWorker && { createWorker }),
      storage: {
        mode: createWorker ? 'archil' : 'local', diskId: 'test-disk',
        read: async (key) => structuredClone(contents.get(key)),
        write: async (key, value) => { contents.set(key, structuredClone(value)); },
        removeMany: async (keys) => { for (const key of keys) contents.delete(key); },
      },
      serialize(task) {
        const result = writes.then(task);
        writes = result.catch(() => {});
        return result;
      },
      getPolicies: async () => ({ version: 1, published: [] }),
      getPolicyVersion: () => 1,
    });
  };
}

async function escalated(t, reviewer, sourceId) {
  const { expense } = await reviewer.submitReimbursement(sourceId, {
    merchant: 'Employee cafe', categoryHint: 'wellness', receiptText,
    amountMinor: 1786, currency: 'USD', employeeReference: 'employee-127',
  });
  await t.waitFor(() => assert.equal(reviewer.get(expense.id)?.status, 'needs_review'));
  return expense.id;
}

test('only an opted-in lesson publishes and an unfinished publish does not block approval', { timeout: 5000 }, async (t) => {
  const publication = Promise.withResolvers();
  t.after(() => publication.resolve(dataId));
  const sent = [];
  const reviewer = await fixture(t)({ datasetId, remember: async (lesson) => {
    sent.push(lesson);
    return publication.promise;
  } });

  const optedOutId = await escalated(t, reviewer, 'no-lesson');
  const declined = await reviewer.decide(optedOutId, { decision: 'decline', note: privateNote });
  assert.equal(declined.status, 'declined');
  assert.equal(declined.resolution.reusableLesson, undefined);

  const id = await escalated(t, reviewer, 'approved-with-lesson');
  const approved = await reviewer.decide(id, { decision: 'approve', note: privateNote, reusableLesson });
  assert.equal(approved.status, 'approved');
  assert.equal(approved.approvedMinor, 1786);
  assert.equal(approved.resolution.note, privateNote);
  assert.equal(approved.resolution.reusableLesson.dataId, undefined);

  await t.waitFor(() => assert.equal(sent.length, 1));
  assert.equal(sent[0].lessonId, id);
  assert.deepEqual(sent[0].topics, ['food']);
  assert.equal(sent[0].appliesWhen, reusableLesson.appliesWhen);
  assert.equal(sent[0].check, reusableLesson.check);
  const payload = JSON.stringify(sent[0]);
  for (const sensitive of [privateNote, receiptText, 'Employee cafe', 'employee-127', '1786']) {
    assert.ok(!payload.includes(sensitive), 'Publisher received private expense context');
  }

  publication.resolve(dataId);
  await t.waitFor(() => assert.equal(reviewer.get(id).resolution.reusableLesson.dataId, dataId));
  assert.equal(reviewer.get(id).approvedMinor, 1786);
  assert.equal(sent.length, 1);
});

test('an existing human decision can receive one reusable lesson without changing the decision', async (t) => {
  const sent = [];
  const reviewer = await fixture(t)({ datasetId, remember: async (lesson) => {
    sent.push(lesson);
    return dataId;
  } });
  const id = await escalated(t, reviewer, 'earlier-decline');
  await assert.rejects(reviewer.saveLesson(id, reusableLesson), { status: 409 });
  const decision = await reviewer.decide(id, { decision: 'decline', note: privateNote });

  const learned = await reviewer.saveLesson(id, reusableLesson);
  assert.equal(learned.status, 'declined');
  assert.equal(learned.approvedMinor, 0);
  assert.equal(learned.resolution.note, privateNote);
  assert.equal(learned.resolution.at, decision.resolution.at);
  await t.waitFor(() => assert.equal(reviewer.get(id).resolution.reusableLesson.dataId, dataId));
  const replayed = await reviewer.saveLesson(id, reusableLesson);
  assert.equal(replayed.resolution.reusableLesson.dataId, dataId);
  await assert.rejects(reviewer.saveLesson(id, { ...reusableLesson, check: 'Different guidance' }), { status: 409 });
  assert.equal(sent.length, 1);
});

test('invalid lesson input leaves the expense available for an ordinary human resolution', async (t) => {
  const reviewer = await fixture(t)(null);
  const id = await escalated(t, reviewer, 'invalid-lesson');
  for (const invalid of [
    { ...reusableLesson, topic: 'unrecognized' },
    { ...reusableLesson, appliesWhen: ' ' },
    { ...reusableLesson, check: 'x'.repeat(501) },
  ]) {
    await assert.rejects(reviewer.decide(id, { decision: 'decline', note: privateNote, reusableLesson: invalid }),
      { status: 400 });
    assert.equal(reviewer.get(id).status, 'needs_review');
  }
  const saved = await reviewer.decide(id, { decision: 'decline', note: privateNote, reusableLesson });
  assert.equal(saved.status, 'declined');
  assert.equal(saved.resolution.reusableLesson.dataId, undefined);
});

test('a failed Cognee write leaves the lesson pending and the next startup publishes it', async (t) => {
  const start = fixture(t);
  const attempts = [];
  const offline = await start({ datasetId, remember: async (lesson) => {
    attempts.push(lesson.lessonId);
    throw new Error('Cognee unavailable');
  } });
  const id = await escalated(t, offline, 'retry-on-restart');
  const saved = await offline.decide(id, { decision: 'decline', note: privateNote, reusableLesson });
  await t.waitFor(() => assert.deepEqual(attempts, [id]));
  assert.equal(saved.status, 'declined');
  assert.equal(offline.get(id).resolution.reusableLesson.dataId, undefined);

  const recovered = await start({ datasetId, remember: async (lesson) => {
    attempts.push(lesson.lessonId);
    return dataId;
  } });
  await t.waitFor(() => assert.equal(recovered.get(id).resolution.reusableLesson.dataId, dataId));
  assert.equal(recovered.get(id).status, 'declined');
  assert.equal(recovered.get(id).resolution.note, privateNote);
  assert.deepEqual(attempts, [id, id]);
});

test('a newly indexed human lesson reaches a later Archil review without a seed manifest', async (t) => {
  for (const [key, value] of Object.entries({
    COGNEE_BASE_URL: 'https://cognee.example', COGNEE_API_KEY: 'test-key', COGNEE_TENANT_ID: 'test-tenant',
    COGNEE_DATASET_ID: datasetId, COGNEE_LESSONS_FILE: '',
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://cognee.example/api/v1/recall');
    calls.push(JSON.parse(options.body));
    return Response.json([{ source: 'graph', dataset_id: datasetId, metadata: { data_id: dataId } }]);
  });
  const workerInputs = [];
  const reviewer = await fixture(t)({ datasetId, remember: async () => dataId }, async () => async (input) => {
    workerInputs.push(input);
    return { decision: 'escalate', category: 'Wellness', tags: [], policies: [], citations: [],
      reason: 'Review this item manually.' };
  });

  const id = await escalated(t, reviewer, 'original-claim');
  assert.equal(workerInputs[0].researchHints, undefined);
  await reviewer.decide(id, { decision: 'decline', note: privateNote, reusableLesson });
  await t.waitFor(() => assert.equal(reviewer.get(id).resolution.reusableLesson.dataId, dataId));

  await escalated(t, reviewer, 'similar-claim');
  assert.deepEqual(calls, [{ searchType: 'CHUNKS', datasetIds: [datasetId], topK: 6,
    query: 'Expense review checks for wellness, food' }]);
  assert.deepEqual(workerInputs[1].researchHints,
    [{ lessonId: id, appliesWhen: reusableLesson.appliesWhen, check: reusableLesson.check }]);
});
