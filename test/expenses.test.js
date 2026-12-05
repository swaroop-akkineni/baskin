import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ObjectId } from 'mongodb';
import sharp from 'sharp';
import { makeExpenseRoutes } from '../expenses.js';
import { makeExpenses } from '../expense-reviews.js';
import { makeReimbursementReviews } from '../reimbursement-reviews.js';

const pixels = { width: 12, height: 20, channels: 3, background: 'white' };
const png = await sharp({ create: pixels }).png().toBuffer();
const jpeg = await sharp({ create: pixels }).jpeg().toBuffer();

async function fixture(t, extractReceipt, reviewEngine) {
  const documents = [];
  const collection = {
    insertOne: t.mock.fn(async (doc) => {
      doc._id ??= new ObjectId();
      documents.push(doc);
      return { acknowledged: true, insertedId: doc._id };
    }),
    findOne: t.mock.fn(async (filter) => documents.find((doc) => doc._id.equals(filter._id)) ?? null),
    updateOne: t.mock.fn(async (filter, update) => {
      const doc = documents.find((doc) => doc._id.equals(filter._id) && doc.review_pending === filter.review_pending);
      if (doc) Object.assign(doc, update.$set);
    }),
    find: t.mock.fn((filter, options) => ({
      toArray: async () => documents.toSorted((a, b) => b.submitted_at - a.submitted_at).slice(0, options.limit),
      async *[Symbol.asyncIterator]() {
        for (const doc of documents) if (doc.review_pending === filter.review_pending) yield doc;
      },
    })),
  };
  const ping = t.mock.fn(async () => {});
  const reviews = reviewEngine && makeReimbursementReviews(collection, reviewEngine);
  const route = makeExpenseRoutes(collection, ping, extractReceipt, reviews);
  const server = createServer(async (req, res) => {
    try {
      if (!await route(req, res, new URL(req.url, 'http://localhost').pathname)) {
        res.writeHead(404).end('Other application routes');
      }
    } catch {
      res.writeHead(500).end('Unhandled error');
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const base = 'http://127.0.0.1:' + server.address().port;
  const get = (path = '/api/expenses') => fetch(base + path);
  const upload = (path, fields, bytes, type) => {
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) {
      if (value !== null) for (const part of [].concat(value)) data.append(key, part);
    }
    if (bytes !== null) data.set('receipt', new Blob([bytes], { type }), 'receipt');
    return fetch(base + path, { method: 'POST', body: data });
  };
  const submit = (fields = {}, bytes = png, type = 'image/png') =>
    upload('/api/expenses', { category: 'gym', ...fields }, bytes, type);
  const extract = (fields = {}, bytes = png, type = 'image/png') =>
    upload('/api/expenses/extract', fields, bytes, type);
  return { base, get, submit, extract, collection, documents, ping, reviews };
}

async function assertError(response, status, code) {
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  assert.equal(body.error.code, code);
  assert.ok(typeof body.error.message === 'string' && body.error.message.trim());
}

function isolateLocalReview(t) {
  for (const key of ['EXPENSE_BUDGETS_JSON', 'FINANCE_CONTEXT_URL', 'HR_CONTEXT_URL']) {
    const previous = process.env[key];
    delete process.env[key];
    t.after(() => { if (previous !== undefined) process.env[key] = previous; });
  }
}

test('a receipt without an amount is stored verbatim and can be retrieved by ID', async (t) => {
  const { get, submit, documents, collection } = await fixture(t);
  const result = await submit();
  assert.equal(result.status, 201);
  const expense = await result.json();
  const [stored] = documents;
  assert.ok(stored.submitted_at instanceof Date);
  assert.deepEqual(Buffer.from(stored.receipt.data), png);
  assert.deepEqual(expense, {
    id: stored._id.toString(), category: 'gym', status: 'submitted',
    submitted_at: stored.submitted_at.toISOString(),
    receipt: { content_type: 'image/png', size_bytes: png.byteLength },
  });
  const location = result.headers.get('location');
  assert.equal(location, '/api/expenses/' + expense.id);
  const retrieved = await get(location);
  assert.equal(retrieved.status, 200);
  assert.deepEqual(await retrieved.json(), expense);
  const [filter, options] = collection.findOne.mock.calls[0].arguments;
  assert.ok(stored._id.equals(filter._id));
  assert.deepEqual(options.projection, { 'receipt.data': 0 });
});

test('a positive amount in cents accompanies the saved expense and its summary', async (t) => {
  const { submit, get, documents } = await fixture(t);
  for (const [i, category] of ['wellness', 'education'].entries()) {
    const response = await submit({ category, amount_cents: '7251', ...(i ? { currency: 'USD' } : {}) }, jpeg, 'image/jpeg');
    assert.equal(response.status, 201);
    const expense = await response.json();
    assert.equal(expense.category, category);
    assert.deepEqual(expense.receipt, { content_type: 'image/jpeg', size_bytes: jpeg.byteLength });
    assert.equal(expense.amount_cents, 7251);
    assert.equal(expense.currency, 'USD');
    assert.equal(documents[i].amount_cents, 7251);
    assert.equal(documents[i].currency, 'USD');
    assert.deepEqual(await (await get(response.headers.get('location'))).json(), expense);
  }
});

test('confirmed receipt fields are stored and returned with leading and trailing whitespace removed', async (t) => {
  const { submit, get, documents } = await fixture(t);
  const values = {
    merchant: 'Example Gym', purchaser: 'Riley Sample', merchant_address: 'Example City, NY',
    purchase_date: '2024-02-29', posted_date: '2024-03-01',
  };
  const result = await submit(Object.fromEntries(
    Object.entries(values).map(([field, value]) => [field, ' ' + value + ' '])));
  assert.equal(result.status, 201);
  const expense = await result.json();
  for (const [field, expected] of Object.entries(values)) {
    assert.equal(documents[0][field], expected);
    assert.equal(expense[field], expected);
  }
  assert.deepEqual(await (await get(result.headers.get('location'))).json(), expense);
  assert.deepEqual(await (await get()).json(), { expenses: [expense] });

  const blank = await submit({ merchant: '', purchaser: '   ', merchant_address: ' ', purchase_date: '' });
  assert.equal(blank.status, 201);
  const blankExpense = await blank.json();
  assert.ok(Object.keys(values).every((field) => !Object.hasOwn(blankExpense, field)));
});

test('invalid reviewed receipt fields are rejected before inserting the expense', async (t) => {
  const { submit, collection } = await fixture(t);
  for (const [field, value] of [
    ['purchase_date', '2026-02-29'],
    ['purchase_date', '0000-01-01'],
    ['posted_date', '2026-04-31'],
    ['posted_date', '4/30/2026'],
    ['merchant', 'x'.repeat(161)],
    ['merchant', ['Merchant A', 'Merchant B']],
    ['purchaser', new Blob(['Not a field value'])],
    ['merchant_address', 'x'.repeat(321)],
    ['receipt_text', 'x'.repeat(4001)],
    ['receipt_text', ['first', 'second']],
  ]) {
    await assertError(await submit({ [field]: value }), 400, 'invalid_' + field);
  }
  assert.equal(collection.insertOne.mock.callCount(), 0);
});

test('receipt extraction uses validated image bytes and never queries or writes the database', async (t) => {
  const details = {
    merchant: 'Example Gym', amount_cents: 12_500, currency: 'USD',
    purchase_date: '2026-12-03', posted_date: null, purchaser: null, merchant_address: null, receipt_text: null,
  };
  const extractor = t.mock.fn(async () => details);
  const { get, extract, collection, ping } = await fixture(t, extractor);
  assert.deepEqual(await (await get('/api/expenses/extract')).json(), { enabled: true });
  const valid = await extract({}, jpeg, 'image/jpeg');
  assert.equal(valid.status, 200);
  assert.match(valid.headers.get('content-type'), /^application\/json\b/);
  assert.deepEqual(await valid.json(), { details });
  assert.deepEqual(extractor.mock.calls[0].arguments[0], {
    data: jpeg, content_type: 'image/jpeg', size_bytes: jpeg.byteLength,
  });

  await assertError(await extract({}, null), 400, 'invalid_receipt');
  await assertError(await extract({}, png, 'image/gif'), 415, 'unsupported_media_type');
  await assertError(await extract({ category: 'gym' }), 400, 'invalid_request');
  assert.equal(extractor.mock.callCount(), 1);
  for (const operation of [collection.insertOne, collection.findOne, collection.find, ping]) {
    assert.equal(operation.mock.callCount(), 0);
  }
});

test('extraction is disabled when no extractor is configured', async (t) => {
  const { get, extract, collection } = await fixture(t);
  assert.deepEqual(await (await get('/api/expenses/extract')).json(), { enabled: false });
  await assertError(await extract(), 503, 'extraction_unavailable');
  assert.equal(collection.insertOne.mock.callCount(), 0);
});

test('extraction provider errors are recoverable and details stay private', async (t) => {
  let status;
  const { extract, collection } = await fixture(t, async () => {
    throw Object.assign(new Error('internal provider details'), { status });
  });
  for (const [providerStatus, expectedStatus, code] of [
    [401, 502, 'extraction_failed'],
    [429, 429, 'extraction_rate_limited'],
    [504, 504, 'extraction_timeout'],
  ]) {
    status = providerStatus;
    const response = await extract();
    await assertError(response.clone(), expectedStatus, code);
    assert.doesNotMatch(await response.text(), /internal provider details/);
  }
  assert.equal(collection.insertOne.mock.callCount(), 0);
});

test('list requests the 50 most recent submissions without receipt bytes', async (t) => {
  const { documents, collection, get } = await fixture(t);
  for (let i = 0; i < 52; i++) {
    documents.push({
      _id: new ObjectId(), submitted_at: new Date(1700000000000 + i), status: 'submitted', category: 'gym',
      receipt: { data: png, content_type: 'image/png', size_bytes: png.byteLength },
    });
  }
  const response = await get();
  assert.equal(response.status, 200);
  const { expenses } = await response.json();
  assert.deepEqual(expenses.map(({ id }) => id), documents.slice(2).reverse().map(({ _id }) => _id.toString()));
  assert.ok(expenses.every((expense) => !('data' in expense.receipt)));
  const [filter, options] = collection.find.mock.calls[0].arguments;
  assert.deepEqual(filter, {});
  assert.equal(options.sort.submitted_at, -1);
  assert.equal(options.limit, 50);
  assert.deepEqual(options.projection, { 'receipt.data': 0 });
});

test('invalid categories, missing or corrupt receipts, and conflicting types never reach MongoDB', async (t) => {
  const { base, submit, collection } = await fixture(t);
  for (const category of ['travel', null, ['gym', 'education']]) {
    await assertError(await submit({ category }), 400, 'invalid_category');
  }
  for (const bytes of [null, Buffer.alloc(0), png.subarray(0, 24)]) {
    await assertError(await submit({}, bytes), 400, 'invalid_receipt');
  }
  await assertError(await submit({}, png, 'image/gif'), 415, 'unsupported_media_type');
  await assertError(await submit({}, jpeg, 'image/png'), 415, 'unsupported_media_type');
  await assertError(await fetch(base + '/api/expenses', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  }), 415, 'unsupported_media_type');
  await assertError(await fetch(base + '/api/expenses', {
    method: 'POST', headers: { 'Content-Type': 'multipart/form-data' }, body: 'missing boundary',
  }), 400, 'invalid_request');
  assert.equal(collection.insertOne.mock.callCount(), 0);
});

test('receipts must fit both the file size and pixel limits even on streamed requests', async (t) => {
  const { base, submit, collection } = await fixture(t);
  const atLimit = Buffer.alloc(5 * 1024 * 1024);
  png.copy(atLimit);
  assert.equal((await submit({}, atLimit)).status, 201);
  await assertError(await submit({}, Buffer.concat([atLimit, Buffer.from([0])])), 413, 'receipt_too_large');
  const large = await sharp({ create: { ...pixels, width: 5000, height: 5000 } }).png().toBuffer();
  assert.ok(large.byteLength < atLimit.byteLength);
  await assertError(await submit({}, large), 413, 'receipt_too_large');

  const form = new FormData();
  form.set('category', 'gym');
  form.set('receipt', new Blob([atLimit, Buffer.alloc(128 * 1024)], { type: 'image/png' }), 'receipt.png');
  const multipart = new Response(form);
  await assertError(await fetch(base + '/api/expenses', {
    method: 'POST', headers: multipart.headers, body: multipart.body, duplex: 'half',
  }), 413, 'receipt_too_large');
  assert.equal(collection.insertOne.mock.callCount(), 1);
});

test('rejects malformed, nonpositive and unsafe amounts and unsupported currencies', async (t) => {
  const { submit, collection } = await fixture(t);
  for (const amount_cents of ['', '0', '-5', '1.95', '1e3', '9007199254740992', ['10', '20']]) {
    await assertError(await submit({ amount_cents }), 400, 'invalid_amount');
  }
  await assertError(await submit({ amount_cents: '100', currency: 'EUR' }), 400, 'invalid_currency');
  const orphanCurrency = await submit({ currency: 'USD' });
  assert.equal(orphanCurrency.status, 400);
  assert.match((await orphanCurrency.json()).error.code, /^invalid_(amount|currency)$/);
  assert.equal(collection.insertOne.mock.callCount(), 0);
});

test('malformed and absent expense IDs are distinguished and unrelated routes fall through', async (t) => {
  const { get, collection } = await fixture(t);
  await assertError(await get('/api/expenses/no-such-id'), 400, 'invalid_expense_id');
  assert.equal(collection.findOne.mock.callCount(), 0);
  await assertError(await get('/api/expenses/' + new ObjectId()), 404, 'expense_not_found');
  const fallback = await get('/api/policies');
  assert.equal(await fallback.text(), 'Other application routes');
});

test('database errors produce a recoverable error without exposing connection details', async (t) => {
  const { submit, get, collection, ping } = await fixture(t);
  assert.equal((await get('/healthz')).status, 200);
  for (const operation of [collection.insertOne, collection.findOne, collection.find, ping]) {
    operation.mock.mockImplementation(() => { throw new Error('internal database connection details'); });
  }
  for (const response of [await submit(), await get('/api/expenses/' + new ObjectId()), await get(), await get('/healthz')]) {
    await assertError(response.clone(), 503, 'database_unavailable');
    assert.doesNotMatch(await response.text(), /internal database connection details/);
  }
});

test('a saved reimbursement reaches the review agent once across handoff failures and recovery', async (t) => {
  isolateLocalReview(t);
  const state = new Map();
  let writes = Promise.resolve();
  const getPolicies = t.mock.fn(async () => ({
    version: 1, published: [{ id: 'gym-policy', title: 'Gym membership', rules: [{
      category: 'gym', audience: 'All employees', effect: 'allow', evidence: 'receipt',
      capCents: 1500, currency: 'USD', budgetBucket: null, quote: 'Gym memberships up to $15 with a receipt.',
    }] }],
  }));
  const storage = { mode: 'local', read: async (key) => state.get(key),
    write: t.mock.fn(async (key, value) => state.set(key, structuredClone(value))) };
  const engine = () => makeExpenses({ storage, org: 'test', getPolicies, getPolicyVersion: () => 1,
    serialize(task) {
      const result = writes.then(task);
      writes = result.catch(() => {});
      return result;
    } });
  let reviewer = await engine();
  const { submit, get, collection, documents, extract } = await fixture(t, async () => ({}), reviewer);
  assert.equal((await extract()).status, 200);
  collection.insertOne.mock.mockImplementationOnce(async () => { throw new Error('Mongo unavailable'); });
  await assertError(await submit(), 503, 'database_unavailable');
  assert.equal(reviewer.list().length, 0);
  storage.write.mock.mockImplementationOnce(async () => { throw new Error('Policy store unavailable'); });
  const created = await submit({ amount_cents: '2000', merchant: 'Studio', receipt_text: '  Monthly membership $20  ',
    purchaser: 'Unverified name', purchase_date: '2026-12-05' });
  assert.equal(created.status, 201);
  const location = created.headers.get('location');
  const receipt = await created.json();
  assert.deepEqual(receipt.review, { status: 'queued' });
  assert.equal(receipt.receipt_text, 'Monthly membership $20');
  const [doc] = documents;
  assert.equal(doc.review_pending, true);
  const legacy = { ...doc, _id: new ObjectId() };
  delete legacy.review_pending;
  documents.push(legacy);

  const bridge = makeReimbursementReviews(collection, reviewer);
  collection.updateOne.mock.mockImplementationOnce(async () => { throw new Error('Mongo acknowledgment unavailable'); });
  await bridge.recover();
  assert.equal(doc.review_pending, true);
  await bridge.recover();
  assert.equal(doc.review_pending, false);
  await t.waitFor(() => reviewer.list()[0].status === 'approved');
  assert.equal(reviewer.list().length, 1);
  const [entry] = reviewer.list();
  assert.deepEqual(entry.source, { kind: 'reimbursement', resourceId: receipt.id });
  assert.deepEqual(entry.expense, { merchant: 'Studio', amountMinor: 2000, currency: 'USD', categoryHint: 'gym',
    receiptText: 'Monthly membership $20', purchaseDate: '2026-12-05', memo: '', department: '', employeeReference: '' });
  assert.equal(getPolicies.mock.callCount(), 1);
  const expected = { id: entry.id, status: 'approved', approvedMinor: 1500, reason: entry.report.reason };
  assert.deepEqual((await (await get(location)).json()).review, expected);
  const list = (await (await get()).json()).expenses;
  assert.deepEqual(list.find((item) => item.id === receipt.id).review, expected);
  assert.ok(!Object.hasOwn(list.find((item) => item.id !== receipt.id), 'review'));
  // Simulate a restart with a pending acknowledgment. The recorded decision and budget debit survive replay.
  reviewer = await engine();
  doc.review_pending = true;
  await makeReimbursementReviews(collection, reviewer).recover();
  assert.deepEqual(reviewer.list(), [entry]);
  assert.equal(getPolicies.mock.callCount(), 1);
});

test('an exhausted budget explains a decline even when policy would allow the expense', () => {
  const bridge = makeReimbursementReviews(null, { getReimbursement: () => ({
    id: 'review', status: 'declined', approvedMinor: 0, budgetRemainingMinor: 0,
    report: { decision: 'approve', reason: 'Gym memberships qualify.' },
  }) });
  const review = bridge.summary({ _id: new ObjectId(), review_pending: false });
  assert.equal(review.status, 'declined');
  assert.match(review.reason, /no budget was available/);
});

test('an Archil review receives approved Cognee hints and still runs when recall fails', async (t) => {
  isolateLocalReview(t);
  const dir = await mkdtemp(join(tmpdir(), 'baskin-review-memory-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const datasetId = 'd9562f09-0218-4498-8cd9-7d39b372c4a1';
  const dataId = '2a45fbd1-2aad-4936-861d-1d9783220c40';
  const lesson = { lessonId: 'fitness', appliesWhen: 'Fitness class pack', check: 'Check which services the invoice covers.' };
  const manifest = join(dir, 'lessons.json');
  await writeFile(manifest, JSON.stringify({ datasetId, lessons: [{ dataId, ...lesson, topics: ['wellness'] }] }));
  for (const [key, value] of Object.entries({ COGNEE_BASE_URL: 'https://cognee.example',
    COGNEE_API_KEY: 'test-key', COGNEE_TENANT_ID: 'test-tenant',
    COGNEE_DATASET_ID: datasetId, COGNEE_LESSONS_FILE: manifest })) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
  }

  const requests = [];
  let offline = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push(options.body);
    return offline ? new Response(null, { status: 503 }) : Response.json([
      { source: 'graph', dataset_id: datasetId, metadata: { data_id: dataId } },
    ]);
  });
  const state = new Map();
  const workerCalls = [];
  const run = async (input, [{ subdirectory }]) => {
    workerCalls.push({ input, catalog: state.get(subdirectory + '/catalog.json') });
    return { decision: 'escalate', category: 'Wellness', tags: [], policies: [], citations: [],
      reason: 'Confirm what the invoice covers.' };
  };
  const reviewer = await makeExpenses({
    storage: { mode: 'archil', diskId: 'test-disk', read: async (key) => state.get(key),
      write: async (key, value) => state.set(key, value),
      removeMany: async (keys) => { for (const key of keys) state.delete(key); } },
    org: 'test', serialize: (task) => task(), getPolicies: async () => ({ version: 1, published: [] }),
    getPolicyVersion: () => 1, createWorker: async () => run,
  });
  const expense = { categoryHint: 'wellness', amountMinor: 2000, currency: 'USD',
    receiptText: 'Fitness class pack. Payment reference original-receipt-data.' };
  const first = await reviewer.submitReimbursement('first', expense);
  await t.waitFor(() => assert.equal(reviewer.get(first.expense.id)?.status, 'needs_review'));
  assert.equal(workerCalls.length, 1);
  assert.deepEqual(workerCalls[0].input.researchHints, [lesson]);
  assert.deepEqual(workerCalls[0].catalog.map(({ id }) => id), ['expense-receipt']);
  assert.doesNotMatch(requests[0], /original-receipt-data/);

  offline = true;
  const second = await reviewer.submitReimbursement('second', expense);
  await t.waitFor(() => assert.equal(reviewer.get(second.expense.id)?.status, 'needs_review'));
  assert.equal(workerCalls.length, 2);
  const { input } = workerCalls[1];
  assert.equal(Object.hasOwn(input, 'researchHints'), false);
  assert.equal(reviewer.get(second.expense.id).report.reason, 'Confirm what the invoice covers.');
});

test('an amountless receipt enters human review and reimbursement history reflects resolution', async (t) => {
  isolateLocalReview(t);
  const reviewer = await makeExpenses({ storage: { mode: 'local', read: async () => null, write: async () => {} },
    org: 'test', serialize: (task) => task(), getPolicies: t.mock.fn(), getPolicyVersion: () => 1 });
  const { get, submit } = await fixture(t, null, reviewer);
  const response = await submit();
  assert.equal(response.status, 201);
  const receipt = await response.json();
  await t.waitFor(() => reviewer.get(receipt.review.id)?.status === 'needs_review');
  const entry = reviewer.get(receipt.review.id);
  assert.equal(entry.expense.receiptText, '');
  assert.equal(entry.expense.amountMinor, null);
  await reviewer.decide(entry.id, { decision: 'decline', note: 'Amount missing from the request.' });
  const result = await (await get(response.headers.get('location'))).json();
  assert.equal(result.status, 'submitted');
  assert.deepEqual(result.review, { id: entry.id, status: 'declined', reason: 'Amount missing from the request.' });
});
