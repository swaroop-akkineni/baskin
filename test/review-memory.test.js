import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { makeReviewMemory, reviewMemoryTopics } from '../review-memory.js';

const id = (suffix) => '2d377cab-6112-4e19-8b13-' + String(suffix).padStart(12, '0');
const datasetId = id(100);
const otherDataset = id(101);
const env = { COGNEE_BASE_URL: 'https://example.test', COGNEE_API_KEY: 'test-key',
  COGNEE_TENANT_ID: 'test-tenant', COGNEE_DATASET_ID: datasetId };
const expense = { categoryHint: 'gym', receiptText: 'Fitness class pack at Private Gym, receipt 872.',
  memo: 'Airfare for a client', merchant: 'Private Gym', amountMinor: 32021 };
const documents = Array.from({ length: 6 }, (_, index) => ({ datasetId, dataId: id(index),
  memoryId: id(index + 200), topics: ['gym'], outcome: index % 2 ? 'approved' : 'declined' }));
const hit = (doc, extra) => ({ source: 'graph', text: 'Untrusted result', metadata: { data_id: doc.dataId }, ...extra });
const summary = ({ topics, outcome }) => ({ topics, outcome });

test('review memory requires a trusted HTTPS endpoint, key and dedicated dataset', () => {
  assert.equal(makeReviewMemory({}), null);
  for (const base of ['https://user:password@example.test', 'https://example.test/path',
    'https://example.test/?key=secret', 'http://example.test']) {
    assert.equal(makeReviewMemory({ ...env, COGNEE_BASE_URL: base }), null);
  }
  assert.equal(makeReviewMemory({ ...env, COGNEE_DATASET_ID: 'bad-id' }), null);
  assert.equal(makeReviewMemory({ ...env, COGNEE_TENANT_ID: undefined }).datasetId, datasetId);
});

test('a reviewer question sends controlled search terms and returns only verified local decisions', async () => {
  const asks = [];
  const entries = [documents[0], { ...documents[1], datasetId: otherDataset },
    { ...documents[2], topics: ['food'] }, ...documents.slice(3)];
  const memory = makeReviewMemory(env, async (url, options) => {
    assert.equal(url, 'https://example.test/api/v1/recall');
    assert.equal(options.redirect, 'error');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers['X-Api-Key'], env.COGNEE_API_KEY);
    assert.equal(options.headers['X-Tenant-Id'], env.COGNEE_TENANT_ID);
    asks.push(JSON.parse(options.body));
    return Response.json([null, hit(entries[3], { dataset_id: otherDataset }), hit(entries[5], { datasetId: otherDataset }),
      hit(entries[4], { source: 'session' }),
      hit({ dataId: id(99) }), hit(entries[1]), hit(entries[2]), hit(entries[0]), hit(entries[0]),
      hit(entries[4]), hit(entries[3]), hit(entries[5])]);
  });
  const question = 'What happened with gym expenses from Private Gym?';
  assert.deepEqual(await memory.recall({ question, expense, documents: entries }),
    [entries[0], entries[4], entries[3]].map(summary));
  assert.deepEqual(asks, [{ search_type: 'CHUNKS', scope: ['graph'], dataset_ids: [datasetId], top_k: 12,
    query: 'Human expense review outcomes for gym' }]);
});

test('unknown question terms use safe expense topics and an unmatched query still runs once', async () => {
  assert.deepEqual(reviewMemoryTopics(expense), ['gym', 'fitness class pack']);
  assert.deepEqual(reviewMemoryTopics({ categoryHint: 'food' }), ['food']);
  assert.deepEqual(reviewMemoryTopics({ categoryHint: 'food', receiptText: 'Sandwich $12' }), ['food']);
  assert.deepEqual(reviewMemoryTopics({ categoryHint: 'unknown', memo: 'An airfare receipt' }), ['expense review']);
  const queries = [];
  const memory = makeReviewMemory(env, async (_, { body }) => {
    queries.push(JSON.parse(body).query);
    return Response.json([]);
  });
  const input = { question: 'Have we decided anything similar to claim #812333?', documents: [] };
  assert.deepEqual(await memory.recall({ ...input, expense }), []);
  assert.deepEqual(await memory.recall(input), []);
  assert.deepEqual(queries, ['Human expense review outcomes for gym, fitness class pack',
    'Human expense review outcomes for expense review']);
});

test('recall distinguishes provider failure from a successful search with no matches', async () => {
  for (const fetchImpl of [async () => new Response('private provider error', { status: 403 }),
    async () => Response.json({ unexpected: true }), async () => { throw new Error('private network error'); }]) {
    const memory = makeReviewMemory(env, fetchImpl);
    await assert.rejects(memory.recall({ question: 'Are gym purchases eligible?', documents: [] }),
      { message: 'Review memory search is unavailable.' });
  }
});

test('remember sends only a structured outcome and recovers an indexed upload after a lost response', async () => {
  const memoryId = id(200);
  const decision = { memoryId, outcome: 'partially approved', topics: ['gym', 'food'],
    caseId: 'private case', reviewer: 'private name', note: 'private decision note', amountMinor: 1295 };
  const expectedText = `Baskin human expense review\nOutcome: partially approved\nTopics: food, gym\nReference: ${memoryId}`;
  const contentHash = createHash('md5').update(expectedText).digest('hex');
  let stored;
  let writes = 0;
  const memory = makeReviewMemory(env, async (url, options) => {
    assert.equal(options.headers['X-Api-Key'], env.COGNEE_API_KEY);
    const route = new URL(url);
    if (route.pathname === '/api/v1/remember') {
      writes++;
      assert.equal(options.method, 'POST');
      assert.deepEqual([...options.body.keys()].sort(), ['data', 'datasetId', 'external_metadata', 'run_in_background']);
      assert.equal(options.body.get('datasetId'), datasetId);
      assert.equal(options.body.get('run_in_background'), 'false');
      assert.equal(options.body.get('external_metadata'), JSON.stringify([{ memoryId }]));
      assert.equal(options.body.get('data').name, memoryId + '.txt');
      assert.equal(await options.body.get('data').text(), expectedText);
      stored = { id: id(0), contentHash, externalMetadata: { memoryId } };
      throw new Error('private provider error');
    }
    if (route.pathname.endsWith('/processing-status')) {
      assert.equal(route.pathname, `/api/v1/datasets/${datasetId}/processing-status`);
      return Response.json({ items: [{ id: stored.id, completed: true }] });
    }
    assert.equal(route.pathname, `/api/v1/datasets/${datasetId}/data`);
    assert.equal(route.searchParams.get('content_hash'), contentHash);
    return Response.json(stored ? [stored] : []);
  });
  await assert.rejects(memory.remember(decision), { message: 'Review memory publication could not be verified.' });
  assert.equal(await memory.remember({ ...decision, topics: ['food', 'gym'] }), stored.id);
  assert.equal(writes, 1);
});

test('remember requires a safe outcome and matching indexed content', async () => {
  const decision = documents[0];
  let requests = 0;
  const memory = makeReviewMemory(env, async (url) => {
    requests++;
    const route = new URL(url);
    assert.ok(route.pathname.endsWith('/data'));
    return Response.json([{ id: decision.dataId, contentHash: route.searchParams.get('content_hash'),
      externalMetadata: { memoryId: id(999) } }]);
  });
  for (const bad of [{ outcome: 'private decision' }, { topics: ['Private Cafe'] }, { datasetId: otherDataset }]) {
    await assert.rejects(memory.remember({ ...decision, ...bad }));
  }
  assert.equal(requests, 0);
  await assert.rejects(memory.remember(decision));
  assert.equal(requests, 1);
});
