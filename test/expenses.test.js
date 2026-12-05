import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { ObjectId } from 'mongodb';
import sharp from 'sharp';
import { makeExpenseRoutes } from '../expenses.js';

const pixels = { width: 12, height: 20, channels: 3, background: 'white' };
const png = await sharp({ create: pixels }).png().toBuffer();
const jpeg = await sharp({ create: pixels }).jpeg().toBuffer();

async function fixture(t) {
  const documents = [];
  const collection = {
    insertOne: t.mock.fn(async (doc) => {
      doc._id ??= new ObjectId();
      documents.push(doc);
      return { acknowledged: true, insertedId: doc._id };
    }),
    findOne: t.mock.fn(async (filter) => documents.find((doc) => doc._id.equals(filter._id)) ?? null),
    find: t.mock.fn((filter, options) => ({
      toArray: async () => documents.toSorted((a, b) => b.submitted_at - a.submitted_at).slice(0, options.limit),
    })),
  };
  const ping = t.mock.fn(async () => {});
  const route = makeExpenseRoutes(collection, ping);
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
  const submit = (fields = {}, bytes = png, type = 'image/png') => {
    const data = new FormData();
    for (const [key, value] of Object.entries({ category: 'gym', ...fields })) {
      if (value !== null) for (const part of [].concat(value)) data.append(key, part);
    }
    if (bytes !== null) data.set('receipt', new Blob([bytes], { type }), 'receipt');
    return fetch(base + '/api/expenses', { method: 'POST', body: data });
  };
  return { base, get, submit, collection, documents, ping };
}

async function assertError(response, status, code) {
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  assert.equal(body.error.code, code);
  assert.ok(typeof body.error.message === 'string' && body.error.message.trim());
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
