import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { capReviewQuestions, finishClarificationReview, makeReviewer } from './review.js';
import { loadCompanies } from './companies.js';
import { MongoClient } from 'mongodb';
import { makeExpenseRoutes, readForm, readReceipt } from './expenses.js';
import { makeReimbursementReviews } from './reimbursement-reviews.js';
import { configuredReceiptExtractor } from './receipt-extraction.js';
import { makeExpenses } from './expense-reviews.js';
import { makeRampClient, rampEvent } from './ramp.js';
import { canReview, makeAuth, readUsers } from './users.js';

const companyConfigs = await loadCompanies();
const configuredCompanies = !!process.env.BASKIN_COMPANIES_FILE;
const defaultCompany = companyConfigs.size === 1 ? companyConfigs.keys().next().value : undefined;
const accounts = (await readUsers(undefined, { encoded: process.env.BASKIN_USERS_BASE64 })).map((account) => ({ ...account, companyId: account.companyId ?? defaultCompany }));
if (accounts.some((account) => !companyConfigs.has(account.companyId))) throw new Error('Each account requires a configured company');
const auth = makeAuth(accounts);
const extractReceipt = configuredReceiptExtractor();
const extractingReceipts = new Set();
const publicOrigin = process.env.PUBLIC_ORIGIN ? new URL(process.env.PUBLIC_ORIGIN).origin : null;
const mongo = new MongoClient(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017', {
  serverSelectionTimeoutMS: 3000,
  connectTimeoutMS: 3000,
  socketTimeoutMS: 10000,
  writeConcern: { w: 'majority' },
});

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

function json(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

const assets = new Map(await Promise.all([
  ['/', './public/index.html', 'text/html'],
  ['/login', './public/login.html', 'text/html'],
  ['/brand.svg', './public/brand.svg', 'image/svg+xml'],
  ['/sundae.svg', './public/sundae.svg', 'image/svg+xml'],
  ['/settings', './public/settings.html', 'text/html'],
  ['/settings.js', './public/settings.js', 'text/javascript'],
  ['/login.js', './public/login.js', 'text/javascript'],
  ['/session.js', './public/session.js', 'text/javascript'],
  ['/theme.css', './public/theme.css', 'text/css'],
  ['/app.js', './public/app.js', 'text/javascript'],
  ['/style.css', './public/style.css', 'text/css'],
  ['/expenses', './public/expenses.html', 'text/html'],
  ['/expenses.js', './public/expenses.js', 'text/javascript'],
  ['/receipt.js', './public/receipt.js', 'text/javascript'],
  ['/navigation.css', './public/navigation.css', 'text/css'],
  ['/reimbursements/styles.css', './reimbusement-mock-server/frontend/styles.css', 'text/css'],
  ['/reimbursements/samples/forma-athletics.png', './reimbusement-mock-server/frontend/samples/forma-athletics.png', 'image/png'],
].map(async ([route, file, type]) => [route, { type, body: await readFile(new URL(file, import.meta.url)) }])));

const contentSecurityPolicy = "default-src 'self'; object-src 'none'; frame-ancestors 'none'";
const publicAssets = new Set(['/brand.svg', '/sundae.svg', '/login', '/login.js', '/theme.css', '/style.css', '/navigation.css']);
function sendAsset(res, asset, path) {
  if (path === '/expenses') {
    res.setHeader('Content-Security-Policy', contentSecurityPolicy + "; img-src 'self' blob:");
  }
  const type = asset.type.startsWith('text/') ? asset.type + '; charset=utf-8' : asset.type;
  res.writeHead(200, { 'Content-Type': type });
  return res.end(asset.body);
}

function requireReviewer(user) {
  if (!canReview(user)) fail(403, 'Reviewer access is required.');
}

async function createCompany({ storage, settings }) {
  const reviewPolicy = await makeReviewer(storage.mode);
  const companyAuth = {
    getUser(id) {
      const user = auth.getUser(id);
      return user?.companyId === storage.id ? user : undefined;
    },
    employeeReference: (id) => auth.employeeReference(id),
    rampOwner(business, id) {
      const userId = auth.rampOwner(business, id);
      return companyAuth.getUser(userId) ? userId : null;
    },
  };
  const expenseDb = mongo.db(configuredCompanies ? 'baskin_' + storage.id : process.env.MONGODB_DATABASE || 'reimbursement_mock');
  const legacyCollection = expenseDb.collection('expenses');
  const databaseResetEnabled = process.env.BASKIN_ENABLE_DATABASE_RESET === 'true';
  const catalogKey = 'policies/catalog.json';
  const revisionKey = (id, revision) => 'policies/' + id + '/revisions/' + revision + '.json';
  const reviewKey = (id, review) => 'policies/' + id + '/reviews/' + review + '.json';
  let catalog = await storage.read(catalogKey) || { publishedVersion: 0, policies: {} };
  let writes = Promise.resolve();
  let reviewQueue = Promise.resolve();
  const activeJobs = new Set();
  const rampSecret = settings.RAMP_WEBHOOK_SECRET;
  const challengeKey = 'integrations/ramp-verification.json';


  function serialize(task) {
    const result = writes.then(task);
    writes = result.catch(() => {});
    return result;
  }

  async function saveCatalog(policies, publishedChange) {
    const next = {
      publishedVersion: catalog.publishedVersion + Number(publishedChange),
      policies,
    };
    await storage.write(catalogKey, next);
    catalog = next;
  }

  function updateCatalog(entry, publishedChange = false) {
    return saveCatalog({ ...catalog.policies, [entry.id]: entry }, publishedChange);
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
    let answered = false;
    try {
      const draft = await storage.read(revisionKey(entry.id, entry.draftId));
      const published = await publishedPolicies(snapshot, entry.id);
      if (!draft) throw new Error('Missing draft');
      answered = !!draft.answers?.length;
      review = await reviewPolicy({ reviewId: entry.reviewId, draft, published });
      if (answered) review = finishClarificationReview(review);
    } catch (error) {
      console.error('Validation failed', entry.reviewId, error.name);
      review = { error: 'Validation failed. Retry this draft.' };
    }
    await serialize(async () => {
      const current = catalog.policies[entry.id];
      if (current?.reviewId !== entry.reviewId || current.archived) return;
      const status = review.error ? 'failed' : review.findings.length ? (answered ? 'needs_edit' : 'questions') : 'ready';
      await storage.write(reviewKey(entry.id, entry.reviewId), {
        ...review, id: entry.reviewId, revisionId: entry.draftId,
        publishedVersion: entry.reviewVersion,
      });
      const result = { ...current, status };
      const publish = status === 'ready' && current.publishAfterReviewBy &&
        current.reviewVersion === catalog.publishedVersion;
      await updateCatalog(publish ? publishedRevision(result, current.publishAfterReviewBy) : result, !!publish);
    });
  }

  function publishedRevision(entry, reviewerId) {
    const { publishAfterReviewBy, ...draft } = entry;
    return {
      ...draft, publishedId: draft.draftId, publishedReviewId: draft.reviewId,
      publishedAt: new Date().toISOString(), publishedBy: reviewerId,
    };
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
    storage, serialize, auth: companyAuth, env: settings, ramp: makeRampClient(settings),
    getPolicyVersion: () => catalog.publishedVersion,
    async getPolicies() {
      const snapshot = catalog;
      return { version: snapshot.publishedVersion, published: await publishedPolicies(snapshot) };
    },
  });
  const legacyReviews = makeReimbursementReviews(legacyCollection, expenses);
  const handleExpense = makeExpenseRoutes(legacyCollection, () => expenseDb.command({ ping: 1 }), extractReceipt, legacyReviews);
  if (process.env.MONGODB_URI) legacyReviews.start();

  async function details(entry, snapshot = catalog) {
    const [draft, published, review] = await Promise.all([
      storage.read(revisionKey(entry.id, entry.draftId)),
      entry.publishedId ? storage.read(revisionKey(entry.id, entry.publishedId)) : null,
      entry.reviewId && entry.status !== 'queued' ? storage.read(reviewKey(entry.id, entry.reviewId)) : null,
    ]);
    const stale = !!review && review.publishedVersion !== snapshot.publishedVersion && entry.draftId !== entry.publishedId;
    const status = entry.status === 'questions' && draft?.answers?.length ? 'needs_edit' : entry.status;
    return { ...entry, status, draft, published, review: capReviewQuestions(review), stale };
  }

  async function mutate(entry, method, action, data, reviewer) {
    if (entry && data.revisionId !== entry.draftId) fail(409, 'This draft changed. Reload the policy.');
    if (action === 'delete') {
      const { [entry.id]: removed, ...remaining } = catalog.policies;
      await saveCatalog(remaining, !!removed.publishedId && !removed.archived);
      return { id: entry.id };
    }
    if (entry?.archived) fail(409, 'This policy is archived.');
    if (method === 'DELETE') {
      await updateCatalog({ ...entry, archived: true, archivedBy: reviewer.id }, !!entry.publishedId);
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
      const published = publishedRevision(entry, reviewer.id);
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
      if (previous.answers.length) fail(409, 'This draft already used its clarification round. Edit the policy text and save a new draft.');
      const review = capReviewQuestions(await storage.read(reviewKey(entry.id, entry.reviewId)));
      if (entry.status !== 'questions' || data.reviewId !== entry.reviewId ||
          !Array.isArray(data.answers) || data.answers.length !== review?.findings.length) {
        fail(409, 'Reload and answer the questions from the current review.');
      }
      if (previous.title !== title || previous.text !== text) fail(409, 'Save policy edits before answering.');
      answers = review.findings.map(({ question }, index) => ({
        question, answer: field(data.answers[index], 'Answer', 1500),
      }));
    }
    const policyId = entry?.id || randomUUID();
    const revision = {
      id: randomUUID(), parentId: previous?.id || null, title, text, answers,
      createdAt: new Date().toISOString(), createdBy: reviewer.id,
    };
    const revisionIds = [revision.id, ...(entry?.revisionIds ?? (entry ? [entry.draftId] : []))];
    const next = queueReview({
      ...entry, id: policyId, title, draftId: revision.id, revisionIds, updatedAt: revision.createdAt,
      publishAfterReviewBy: action === 'answer' ? reviewer.id : undefined,
    });
    await storage.write(revisionKey(policyId, revision.id), revision);
    await updateCatalog(next);
    startReview(next);
    return details(next);
  }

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

  async function webhook(req, res) {
    if (!rampSecret) fail(503, 'Ramp webhook intake is not configured.');
    const event = rampEvent(await readRaw(req), req.headers['x-ramp-signature'], rampSecret, settings.RAMP_BUSINESS_ID);
    if (!event) return json(res, { ignored: true });
    if (event.challenge) {
      await storage.write(challengeKey, { challenge: event.challenge, receivedAt: new Date().toISOString() });
      return json(res, { received: true });
    }
    const result = await expenses.submitRamp(event);
    return json(res, { id: result.expense.id, duplicate: result.duplicate }, 202);
  }

  async function handle(req, res, path, search, user) {
    if (req.method === 'GET' && path === '/api/session') {
      return json(res, { user, workspace: { id: storage.id }, databaseResetEnabled: canReview(user) && databaseResetEnabled });
    }
    if (path === '/settings' || path === '/settings.js' || path === '/api/settings/database') {
      requireReviewer(user);
    }
    if (path === '/api/settings/database') {
      if (!databaseResetEnabled) fail(404, 'Database reset is disabled.');
      if (req.method !== 'DELETE') {
        res.setHeader('Allow', 'DELETE');
        fail(405, 'Use DELETE to wipe the database.');
      }
      const { host, origin } = req.headers;
      if ((origin && origin !== (publicOrigin || 'http://' + host) && origin !== 'https://' + host) ||
          req.headers['sec-fetch-site'] === 'cross-site') fail(403, 'Open Settings on this app to wipe the database.');
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) fail(415, 'Send a JSON confirmation.');
      const body = await readBody(req);
      if (body?.confirm !== 'wipe db' || Object.keys(body).length !== 1) fail(400, 'Confirm the database wipe in Settings.');
      if (['admin', 'config', 'local'].includes(expenseDb.databaseName.toLowerCase())) fail(403, 'Cannot wipe a MongoDB system database.');
      try {
        await handleExpense.resetDatabase(() => expenseDb.dropDatabase());
      } catch (error) {
        console.error('MongoDB wipe failed', error.name);
        fail(503, 'Could not confirm the database reset and indexes. Check the MongoDB connection and permissions.');
      }
      return json(res, { wiped: true });
    }
    if (path === '/' && !canReview(user)) {
      res.writeHead(303, { Location: '/expenses' });
      return res.end();
    }
    if (/^\/api\/(?:expenses|policies)(?:\/|$)/.test(path)) requireReviewer(user);
    if (req.method === 'GET' && (path === '/reimbursements' || path === '/reimbursements/')) {
      res.writeHead(303, { Location: '/expenses' + search });
      return res.end();
    }
    const asset = assets.get(path);
    if (req.method === 'GET' && asset) return sendAsset(res, asset, path);
    if (await handleExpense(req, res, path)) return;
    if (path === '/api/integrations/ramp/verification' && req.method === 'GET') {
      requireReviewer(user);
      const challenge = await storage.read(challengeKey);
      if (!challenge) fail(404, 'No signed verification challenge has arrived.');
      return json(res, challenge);
    }
    if (path === '/api/expense-context' && req.method === 'PUT') {
      requireReviewer(user);
      const data = await readBody(req);
      return json(res, await expenses.saveCompany(data.records));
    }
    if (path === '/api/expense-reviews/extract-receipt' && req.method === 'POST') {
      if (canReview(user)) fail(403, 'Use a submitter account to scan a receipt.');
      if (!extractReceipt) fail(503, 'Receipt autofill is unavailable. Enter the details manually.');
      if (extractingReceipts.has(user.id)) fail(429, 'A receipt scan is already running.');
      extractingReceipts.add(user.id);
      try {
        return json(res, await extractReceipt(await readReceipt(await readForm(req))));
      } finally {
        extractingReceipts.delete(user.id);
      }
    }
    if (path === '/api/expense-reviews') {
      if (req.method === 'GET') return json(res, { mode: storage.mode, expenses: expenses.list(user) });
      if (req.method === 'POST') {
        if (canReview(user)) fail(403, 'Use a submitter account to submit an expense.');
        let data;
        let receipt;
        if (/^multipart\/form-data(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
          const form = await readForm(req);
          receipt = await readReceipt(form);
          data = {
            amountMinor: Number(form.get('amountMinor')), currency: form.get('currency'),
            merchant: form.get('merchant'), memo: form.get('memo'), categoryHint: form.get('categoryHint'),
            department: form.get('department'), receiptText: form.get('receiptText'),
          };
        } else data = await readBody(req);
        const result = await expenses.submitManual(data, req.headers['idempotency-key'], user, receipt);
        return json(res, result, 202);
      }
    }
    const expenseRoute = path.match(/^\/api\/expense-reviews\/([a-f0-9]{32})(?:\/(decision|retry|receipt|question))?$/);
    if (expenseRoute) {
      const [, id, action] = expenseRoute;
      if (action === 'receipt' && req.method === 'GET') {
        const receipt = await expenses.getReceipt(id, user);
        if (!receipt) fail(404, 'Receipt not found.');
        res.writeHead(200, { 'Content-Type': receipt.contentType });
        return res.end(receipt.bytes);
      }
      if (!action && req.method === 'GET') {
        const expense = expenses.get(id, user);
        if (!expense) fail(404, 'Expense not found.');
        return json(res, expense);
      }
      if (action === 'decision' && req.method === 'POST') {
        requireReviewer(user);
        return json(res, await expenses.decide(id, await readBody(req), user));
      }
      if (action === 'question' && req.method === 'POST') {
        requireReviewer(user);
        return json(res, await expenses.ask(id, await readBody(req), user));
      }
      if (action === 'retry' && req.method === 'POST') {
        requireReviewer(user);
        return json(res, await expenses.retry(id, user), 202);
      }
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
    const match = path.match(/^\/api\/policies\/([0-9a-f-]{36})(?:\/(publish|revalidate|answer|delete))?$/);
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
        return mutate(entry, req.method, match?.[2], data, user);
      });
      return json(res, result, creating ? 201 : 200);
    }
    fail(404, 'Not found.');
  }

  return { handle, webhook, legacyHealth: handleExpense };
}

const companies = new Map(await Promise.all([...companyConfigs].map(async ([id, config]) =>
  [id, await createCompany(config)])));

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', contentSecurityPolicy);
  try {
    const { pathname: path, search } = new URL(req.url, 'http://localhost');
    const rampRoute = /^\/webhooks\/ramp(?:\/([a-z0-9_-]+))?$/.exec(path);
    if (req.method === 'POST' && rampRoute) {
      const company = companies.get(rampRoute[1] ?? defaultCompany);
      if (!company) fail(404, 'Unknown Ramp connection.');
      return await company.webhook(req, res);
    }
    if (req.method === 'GET' && path === '/healthz') {
      if (!configuredCompanies && await companies.get(defaultCompany).legacyHealth(req, res, path)) return;
      return json(res, { ready: true });
    }
    if (req.method === 'GET' && path === '/favicon.ico') {
      res.writeHead(204);
      return res.end();
    }
    if (req.method === 'GET' && publicAssets.has(path)) return sendAsset(res, assets.get(path), path);
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const expected = publicOrigin || (process.env.SESSION_SECURE === 'true' ? 'https://' : 'http://') + req.headers.host;
      if (req.headers['sec-fetch-site'] === 'cross-site' ||
          (req.headers.origin && req.headers.origin !== expected)) fail(403, 'Use the Baskin app to send this request.');
    }
    if (req.method === 'POST' && path === '/api/session') {
      const account = await auth.login(req, res, await readBody(req));
      if (!account) fail(401, 'Invalid username or password.');
      return json(res, { user: account });
    }
    if (req.method === 'DELETE' && path === '/api/session') {
      auth.logout(req, res);
      return json(res, { signedOut: true });
    }
    const user = auth.user(req);
    if (!user) {
      if (req.method === 'GET' && (assets.get(path)?.type === 'text/html' ||
          path === '/reimbursements' || path === '/reimbursements/')) {
        const next = path === '/reimbursements' ? '/reimbursements/' : path;
        res.writeHead(303, { Location: '/login?next=' + encodeURIComponent(next) });
        return res.end();
      }
      fail(401, 'Sign in to Baskin.');
    }
    return await companies.get(user.companyId).handle(req, res, path, search, user);
  } catch (error) {
    if (!error.status) console.error('API request failed', error.name);
    json(res, { message: error.status ? error.message : 'An unexpected error occurred.' }, error.status || 500);
  }
});


server.listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1', () => {
  console.log('Policy Studio listening at http://' + server.address().address + ':' + server.address().port);
  for (const [company, { storage }] of companyConfigs) {
    console.log('[' + storage.mode + '] workspace connected', { company, diskId: storage.diskId });
  }
});
