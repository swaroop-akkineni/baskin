import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { makeReviewer } from './review.js';
import { makeStorage } from './storage.js';
import { MongoClient } from 'mongodb';
import { makeExpenseRoutes } from './expenses.js';
import { makeReceiptExtractor } from './receipt-extraction.js';
import { makeReimbursementReviews } from './reimbursement-reviews.js';
import { makeExpenses } from './expense-reviews.js';
import { startWorkspaceCleanup } from './expense-workspace.js';
import { makeRampClient, rampEvent } from './ramp.js';

const storage = await makeStorage();
const reviewPolicy = await makeReviewer(storage.mode);
const mongo = new MongoClient(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017', {
  serverSelectionTimeoutMS: 3000,
  connectTimeoutMS: 3000,
  socketTimeoutMS: 10000,
  writeConcern: { w: 'majority' },
});
const expenseDb = mongo.db(process.env.MONGODB_DATABASE || 'reimbursement_mock');
const org = process.env.POLICY_ORG || 'demo';
if (!/^[a-z0-9_-]+$/i.test(org)) throw new Error('Invalid POLICY_ORG');
const root = 'orgs/' + org + '/policies/';
if (storage.mode === 'archil') startWorkspaceCleanup(storage, 'orgs/' + org + '/');
const catalogKey = root + 'catalog.json';
const revisionKey = (id, revision) => root + id + '/revisions/' + revision + '.json';
const reviewKey = (id, review) => root + id + '/reviews/' + review + '.json';
let catalog = await storage.read(catalogKey) || { publishedVersion: 0, policies: {} };
let writes = Promise.resolve();
let reviewQueue = Promise.resolve();
const activeJobs = new Set();
const rampSecret = process.env.RAMP_WEBHOOK_SECRET;
const challengeKey = 'orgs/' + org + '/integrations/ramp-verification.json';
const digest = (value) => createHash('sha256').update(value).digest();
const adminHash = process.env.ADMIN_PASSWORD ?
  digest('Basic ' + Buffer.from('admin:' + process.env.ADMIN_PASSWORD).toString('base64')) : null;

function serialize(task) {
  const result = writes.then(task);
  writes = result.catch(() => {});
  return result;
}

async function updateCatalog(entry, publishedChange = false) {
  const next = {
    publishedVersion: catalog.publishedVersion + Number(publishedChange),
    policies: { ...catalog.policies, [entry.id]: entry },
  };
  await storage.write(catalogKey, next);
  catalog = next;
}

function queueReview(entry) {
  return {
    ...entry,
    reviewId: randomUUID(),
    reviewVersion: catalog.publishedVersion,
    status: 'queued',
  };
}

function startReview(entry, snapshot = catalog) {
  if (activeJobs.has(entry.reviewId)) return;
  activeJobs.add(entry.reviewId);
  reviewQueue = reviewQueue.then(async () => {
    const current = catalog.policies[entry.id];
    if (current?.reviewId === entry.reviewId && !current.archived) await runReview(entry, snapshot);
  }).catch((error) => {
    console.error('Could not save review', entry.reviewId, error.name);
  }).finally(() => activeJobs.delete(entry.reviewId));
}

async function runReview(entry, snapshot) {
  let review;
  try {
    const draft = await storage.read(revisionKey(entry.id, entry.draftId));
    const published = await publishedPolicies(snapshot, entry.id);
    if (!draft) throw new Error('Missing draft');
    review = await reviewPolicy({ reviewId: entry.reviewId, draft, published });
  } catch (error) {
    console.error('Validation failed', entry.reviewId, error.name);
    review = { error: 'Validation failed. Retry this draft.' };
  }
  await serialize(async () => {
    const current = catalog.policies[entry.id];
    if (current?.reviewId !== entry.reviewId || current.archived) return;
    const status = review.error ? 'failed' : review.findings.length ? 'questions' : 'ready';
    await storage.write(reviewKey(entry.id, entry.reviewId), {
      ...review, id: entry.reviewId, revisionId: entry.draftId,
      publishedVersion: entry.reviewVersion,
    });
    await updateCatalog({ ...current, status });
  });
}

function publishedPolicies(snapshot, excludeId) {
  return Promise.all(Object.values(snapshot.policies)
    .filter((item) => item.id !== excludeId && !item.archived && item.publishedId)
    .map(async (item) => {
      const revision = await storage.read(revisionKey(item.id, item.publishedId));
      const publishedReview = await storage.read(reviewKey(item.id, item.publishedReviewId));
      if (!revision || !publishedReview?.rules) throw new Error('Missing published policy data');
      return { ...revision, rules: publishedReview.rules };
    }));
}

const expenses = await makeExpenses({
  storage, org, serialize, ramp: makeRampClient(),
  getPolicyVersion: () => catalog.publishedVersion,
  async getPolicies() {
    const snapshot = catalog;
    return { version: snapshot.publishedVersion, published: await publishedPolicies(snapshot) };
  },
});

function reviewResponse(entry) {
  return entry.resolution?.reusableLesson ? { ...entry, lessonPublishingEnabled: expenses.lessonPublishingEnabled } : entry;
}

const receiptCollection = expenseDb.collection('expenses');
const reimbursementReviews = makeReimbursementReviews(receiptCollection, expenses);
const extractReceipt = makeReceiptExtractor({
  apiKey: process.env.GEMINI_API_KEY,
  model: process.env.GEMINI_MODEL?.trim() || undefined,
});
const handleExpense = makeExpenseRoutes(receiptCollection, () => expenseDb.command({ ping: 1 }), extractReceipt, reimbursementReviews);
reimbursementReviews.start();

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

async function readRaw(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) {
    fail(415, 'Expected JSON.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64_000) fail(413, 'Request is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readBody(req) {
  const raw = await readRaw(req);
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    fail(400, 'Invalid JSON.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'Expected a JSON object.');
  return data;
}

function field(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    fail(400, label + ' must be between 1 and ' + max + ' characters.');
  }
  return value;
}

async function details(entry, snapshot = catalog) {
  const [draft, published, review] = await Promise.all([
    storage.read(revisionKey(entry.id, entry.draftId)),
    entry.publishedId ? storage.read(revisionKey(entry.id, entry.publishedId)) : null,
    entry.reviewId && entry.status !== 'queued' ? storage.read(reviewKey(entry.id, entry.reviewId)) : null,
  ]);
  const stale = !!review && review.publishedVersion !== snapshot.publishedVersion && entry.draftId !== entry.publishedId;
  return { ...entry, draft, published, review, stale };
}

async function mutate(entry, method, action, data) {
  if (entry?.archived) fail(409, 'This policy is archived.');
  if (entry && data.revisionId !== entry.draftId) fail(409, 'This draft changed. Reload the policy.');
  if (method === 'DELETE') {
    await updateCatalog({ ...entry, archived: true }, !!entry.publishedId);
    return { id: entry.id };
  }
  if (action === 'publish') {
    if (entry.draftId === entry.publishedId) fail(409, 'This revision is already published.');
    if (entry.status !== 'ready') fail(409, 'Resolve the validation findings before publishing.');
    if (entry.reviewVersion !== catalog.publishedVersion) {
      fail(409, 'Published policies changed. Revalidate this draft.');
    }
    const review = await storage.read(reviewKey(entry.id, entry.reviewId));
    if (!review || review.revisionId !== entry.draftId || review.publishedVersion !== catalog.publishedVersion ||
        review.error || review.findings.length) fail(409, 'A clear review is required.');
    const published = {
      ...entry, publishedId: entry.draftId, publishedReviewId: entry.reviewId,
      publishedAt: new Date().toISOString(),
    };
    await updateCatalog(published, true);
    return details(published);
  }
  if (action === 'revalidate') {
    if (entry.draftId === entry.publishedId) fail(409, 'Save a new draft first.');
    if (entry.status === 'queued' && activeJobs.has(entry.reviewId) &&
        entry.reviewVersion === catalog.publishedVersion) return details(entry);
    const next = queueReview(entry);
    await updateCatalog(next);
    startReview(next);
    return details(next);
  }

  const previous = entry ? await storage.read(revisionKey(entry.id, entry.draftId)) : null;
  const title = field(data.title, 'Title', 120).trim();
  const text = field(data.text, 'Policy text', 10_000);
  let answers = previous?.text === text ? previous.answers : [];
  if (action === 'answer') {
    const review = await storage.read(reviewKey(entry.id, entry.reviewId));
    if (entry.status !== 'questions' || data.reviewId !== entry.reviewId ||
        !Array.isArray(data.answers) || data.answers.length !== review?.findings.length) {
      fail(409, 'Reload and answer the questions from the current review.');
    }
    if (previous.title !== title || previous.text !== text) fail(409, 'Save policy edits before answering.');
    answers = [...previous.answers, ...review.findings.map(({ question }, index) => ({
      question, answer: field(data.answers[index], 'Answer', 1500),
    }))];
    if (answers.length > 30) fail(400, 'Fold earlier answers into the policy text before continuing.');
  }
  const policyId = entry?.id || randomUUID();
  const revision = {
    id: randomUUID(), parentId: previous?.id || null, title, text, answers,
    createdAt: new Date().toISOString(),
  };
  const revisionIds = [revision.id, ...(entry?.revisionIds ?? (entry ? [entry.draftId] : []))];
  const next = queueReview({ ...entry, id: policyId, title, draftId: revision.id, revisionIds, updatedAt: revision.createdAt });
  await storage.write(revisionKey(policyId, revision.id), revision);
  await updateCatalog(next);
  startReview(next);
  return details(next);
}

function json(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

const assets = new Map(await Promise.all([
  ['/', './public/index.html', 'text/html'],
  ['/settings', './public/settings.html', 'text/html'],
  ['/settings.js', './public/settings.js', 'text/javascript'],
  ['/app.js', './public/app.js', 'text/javascript'],
  ['/style.css', './public/style.css', 'text/css'],
  ['/brand.svg', './public/brand.svg', 'image/svg+xml'],
  ['/sundae.svg', './public/sundae.svg', 'image/svg+xml'],
  ['/navigation.css', './public/navigation.css', 'text/css'],
  ['/reimbursements/', './reimbusement-mock-server/frontend/index.html', 'text/html'],
  ['/reimbursements/app.js', './reimbusement-mock-server/frontend/app.js', 'text/javascript'],
  ['/reimbursements/review.js', './reimbusement-mock-server/frontend/review.js', 'text/javascript'],
  ['/reimbursements/styles.css', './reimbusement-mock-server/frontend/styles.css', 'text/css'],
  ['/reimbursements/samples/forma-athletics.png', './reimbusement-mock-server/frontend/samples/forma-athletics.png', 'image/png'],
].map(async ([route, file, type]) => [route, { type, body: await readFile(new URL(file, import.meta.url)) }])));

const contentSecurityPolicy = "default-src 'self'; object-src 'none'; frame-ancestors 'none'";
const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', contentSecurityPolicy);
  try {
    const { pathname: path, search } = new URL(req.url, 'http://localhost');
    if (req.method === 'POST' && path === '/webhooks/ramp') {
      if (!rampSecret) fail(503, 'Ramp webhook intake is not configured.');
      const event = rampEvent(await readRaw(req), req.headers['x-ramp-signature'], rampSecret, process.env.RAMP_BUSINESS_ID);
      if (!event) return json(res, { ignored: true });
      if (event.challenge) {
        await storage.write(challengeKey, { challenge: event.challenge, receivedAt: new Date().toISOString() });
        return json(res, { received: true });
      }
      const result = await expenses.submitRamp(event);
      return json(res, { id: result.expense.id, duplicate: result.duplicate }, 202);
    }
    if (req.method === 'GET' && path === '/healthz' && await handleExpense(req, res, path)) return;
    if (adminHash && !timingSafeEqual(digest(req.headers.authorization || ''), adminHash)) {
      res.setHeader('WWW-Authenticate', 'Basic realm="Baskin"');
      fail(401, 'Admin sign-in required.');
    }
    if (req.method === 'GET' && path === '/favicon.ico') {
      res.writeHead(204);
      return res.end();
    }
    if (req.method === 'GET' && path === '/settings/') {
      res.writeHead(308, { Location: '/settings' + search });
      return res.end();
    }
    if (req.method === 'GET' && ['/reimbursements', '/expenses', '/expenses/'].includes(path)) {
      res.writeHead(308, { Location: '/reimbursements/' + search });
      return res.end();
    }
    const asset = assets.get(path);
    if (req.method === 'GET' && asset) {
      if (path === '/reimbursements/') {
        res.setHeader('Content-Security-Policy', contentSecurityPolicy + "; img-src 'self' blob:");
      }
      const type = asset.type.startsWith('text/') ? asset.type + '; charset=utf-8' : asset.type;
      res.writeHead(200, { 'Content-Type': type });
      return res.end(asset.body);
    }
    if (path === '/api/settings/database') {
      if (req.method !== 'DELETE') {
        res.setHeader('Allow', 'DELETE');
        fail(405, 'Use DELETE to wipe the database.');
      }
      const { host, origin } = req.headers;
      if ((origin && origin !== 'http://' + host && origin !== 'https://' + host) ||
          req.headers['sec-fetch-site'] === 'cross-site') fail(403, 'Open Settings on this app to wipe the database.');
      const localHost = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host ?? '');
      const localPeer = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
      if (!adminHash && !(localHost && (localPeer || process.env.BASKIN_LOOPBACK_PREVIEW === 'true'))) {
        fail(403, 'Admin sign-in is required to wipe the database remotely.');
      }
      const body = await readBody(req);
      if (body.confirm !== 'wipe db' || Object.keys(body).length !== 1) fail(400, 'Confirm the database wipe in Settings.');
      if (['admin', 'config', 'local'].includes(expenseDb.databaseName.toLowerCase())) fail(403, 'Cannot wipe a MongoDB system database.');
      try {
        await handleExpense.resetDatabase(() => expenseDb.dropDatabase());
      } catch (error) {
        console.error('MongoDB wipe failed', error.name);
        fail(503, 'Could not confirm the database reset and indexes. Check the MongoDB connection and permissions.');
      }
      return json(res, { wiped: true });
    }
    if (await handleExpense(req, res, path)) return;
    if (path === '/api/integrations/ramp/verification' && req.method === 'GET') {
      if (!adminHash) fail(404, 'Not found.');
      const challenge = await storage.read(challengeKey);
      if (!challenge) fail(404, 'No signed verification challenge has arrived.');
      return json(res, challenge);
    }
    if (path === '/api/expense-context' && req.method === 'PUT') {
      const data = await readBody(req);
      return json(res, await expenses.saveCompany(data.records));
    }
    if (path === '/api/expense-reviews') {
      if (req.method === 'GET') return json(res, { mode: storage.mode, expenses: expenses.list() });
      if (req.method === 'POST') {
        const result = await expenses.submitManual(await readBody(req), req.headers['idempotency-key']);
        return json(res, result, 202);
      }
    }
    const expenseRoute = path.match(/^\/api\/expense-reviews\/([a-f0-9]{32})(?:\/(decision|retry|lesson))?$/);
    if (expenseRoute) {
      const [, id, action] = expenseRoute;
      if (!action && req.method === 'GET') {
        const expense = expenses.get(id);
        if (!expense) fail(404, 'Expense not found.');
        return json(res, reviewResponse(expense));
      }
      if (action === 'decision' && req.method === 'POST') {
        return json(res, reviewResponse(await expenses.decide(id, await readBody(req))));
      }
      if (action === 'lesson' && req.method === 'POST') {
        return json(res, reviewResponse(await expenses.saveLesson(id, await readBody(req))));
      }
      if (action === 'retry' && req.method === 'POST') return json(res, await expenses.retry(id), 202);
    }
    const base = '/api/policies';
    if (req.method === 'GET' && path === base) {
      return json(res, { mode: storage.mode, policies: Object.values(catalog.policies) });
    }
    const history = path.match(/^\/api\/policies\/([0-9a-f-]{36})\/revisions\/([0-9a-f-]{36})$/);
    if (req.method === 'GET' && history) {
      const [, policyId, revisionId] = history;
      const entry = catalog.policies[policyId];
      if (!entry || !(entry.revisionIds ?? [entry.draftId]).includes(revisionId)) fail(404, 'Revision not found.');
      const revision = await storage.read(revisionKey(policyId, revisionId));
      if (!revision) fail(404, 'Revision not found.');
      return json(res, revision);
    }
    const match = path.match(/^\/api\/policies\/([0-9a-f-]{36})(?:\/(publish|revalidate|answer))?$/);
    if (req.method === 'GET' && match && !match[2]) {
      const snapshot = catalog;
      const entry = snapshot.policies[match[1]];
      if (!entry) fail(404, 'Policy not found.');
      return json(res, await details(entry, snapshot));
    }
    const creating = path === base && req.method === 'POST';
    if (creating || (match && (match[2] ? req.method === 'POST' : ['PATCH', 'DELETE'].includes(req.method)))) {
      const data = await readBody(req);
      const result = await serialize(() => {
        const entry = match ? catalog.policies[match[1]] : null;
        if (match && !entry) fail(404, 'Policy not found.');
        return mutate(entry, req.method, match?.[2], data);
      });
      return json(res, result, creating ? 201 : 200);
    }
    fail(404, 'Not found.');
  } catch (error) {
    if (!error.status) console.error('API request failed', error.name);
    json(res, { message: error.status ? error.message : 'An unexpected error occurred.' }, error.status || 500);
  }
});

for (const entry of Object.values(catalog.policies)) {
  if (!entry.archived && entry.status === 'queued') {
    const restarted = await serialize(async () => {
      const next = queueReview(entry);
      await updateCatalog(next);
      return next;
    });
    startReview(restarted);
  }
}

server.listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1', () => {
  console.log('Policy Studio listening at http://' + server.address().address + ':' + server.address().port + ' (' + storage.mode + ')');
});
