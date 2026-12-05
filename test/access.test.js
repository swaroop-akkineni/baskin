import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { passwordRecord } from '../users.js';

test('reviewer and submitter roles scope policies, expenses and evidence', { timeout: 15_000 }, async (t) => {
  const data = await mkdtemp(join(tmpdir(), 'baskin-roles-'));
  t.after(() => rm(data, { recursive: true, force: true }));
  const businessId = randomUUID();
  const rampUserId = randomUUID();
  const password = 'Synthetic-test-password!';
  const passwords = await passwordRecord(password);
  const accounts = [
    { id: randomUUID(), username: 'reviewer', role: 'reviewer', name: 'Review User' },
    { id: randomUUID(), username: 'alice', role: 'submitter', name: 'Alice', ramp: { businessId, userId: rampUserId } },
    { id: randomUUID(), username: 'bobby', role: 'submitter', name: 'Bobby' },
  ];
  await writeFile(join(data, 'users.json'), JSON.stringify(accounts.map((item) => ({ ...item, ...passwords }))));
  const legacyKey = 'old-request';
  const legacyId = createHash('sha256').update(JSON.stringify(['manual', legacyKey])).digest('hex').slice(0, 32);
  const legacyExpense = {
    merchant: 'Legacy Bistro', currency: 'USD', amountMinor: 900,
    memo: '', receiptText: '', department: '', employeeReference: 'legacy-reference', categoryHint: '',
  };
  const expenseDir = join(data, 'orgs', 'demo', 'expenses');
  const legacyPrivateNote = 'Reviewed with internal historical context.';
  await mkdir(expenseDir, { recursive: true });
  await writeFile(join(expenseDir, 'state.json'), JSON.stringify({
    [legacyId]: { id: legacyId, source: { kind: 'manual' }, expense: legacyExpense,
      report: { reason: legacyPrivateNote }, agentNote: { text: legacyPrivateNote },
      status: 'declined', submittedAt: '2026-01-01T00:00:00.000Z' },
  }));
  const legacyOwners = join(data, 'legacy-owners.json');
  await writeFile(legacyOwners, JSON.stringify([{ expenseId: legacyId, ownerId: accounts[1].id }]));

  const linkedTransaction = randomUUID();
  const unlinkedTransaction = randomUUID();
  const ramp = createServer((req, res) => {
    const id = req.url.split('/').at(-1);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      id, merchant_name: 'Ramp Bistro', memo: 'Client dinner', entity_amount: { currency: 'USD', value: 1000 },
      card_holder: { user_id: id === linkedTransaction ? rampUserId : randomUUID() },
    }));
  });
  await new Promise((ok, reject) => ramp.once('error', reject).listen(0, '127.0.0.1', ok));
  t.after(() => ramp.close());
  const rampSecret = 'fixture-ramp-secret';
  const app = spawn(process.execPath, ['server.js'], {
    env: {
      PATH: process.env.PATH, PORT: '0', DATA_DIR: data, RAMP_WEBHOOK_SECRET: rampSecret,
      RAMP_ACCESS_TOKEN: 'fixture-token', RAMP_API_BASE_URL: 'http://127.0.0.1:' + ramp.address().port,
      SESSION_SECURE: 'true', BASKIN_LEGACY_EXPENSE_OWNERS_FILE: legacyOwners,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(async () => {
    if (app.exitCode !== null) return;
    const exit = once(app, 'exit');
    app.kill();
    await exit;
  });
  const base = await new Promise((resolve, reject) => {
    let stdout = '';
    app.once('exit', (code) => reject(new Error('App process exited with ' + code)));
    app.stdout.on('data', (chunk) => {
      stdout += chunk;
      const origin = stdout.match(/listening at (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      if (origin) resolve(origin);
    });
  });

  async function request(path, { cookie, status = 200, body, method = 'GET', headers = {} } = {}) {
    const response = await fetch(base + path, {
      method, redirect: 'manual',
      headers: { ...(cookie && { Cookie: cookie }), ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    assert.equal(response.status, status, await response.clone().text());
    return response;
  }
  async function signIn(username) {
    const response = await request('/api/session', { method: 'POST', body: { username, password } });
    const cookie = response.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly; SameSite=Strict; Max-Age=28800; Secure/);
    const { user } = await response.json();
    assert.equal(user.username, username);
    assert.equal(user.passwordHash, undefined);
    return cookie.split(';')[0];
  }
  async function waitFor(path, cookie, status) {
    for (let attempt = 0; attempt < 60; attempt++) {
      const value = await (await request(path, { cookie })).json();
      if (value.status === status) return value;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail('Status never reached: ' + status);
  }
  const inbox = '/api/expense-reviews';
  await request(inbox, { status: 401 });
  const theme = await request('/theme.css');
  assert.match(theme.headers.get('content-type'), /^text\/css/);
  const login = await (await request('/login')).text();
  assert.match(login, /<form id="login-form" method="post"/);
  assert.match(login, /<button[^>]*type="submit"[^>]*disabled/);
  assert.equal((await request('/expenses', { status: 303 })).headers.get('location'), '/login?next=%2Fexpenses');
  assert.equal((await request('/reimbursements/', { status: 303 })).headers.get('location'),
    '/login?next=%2Freimbursements%2F');
  await request('/api/session', { method: 'POST', body: { username: 'alice', password: 'incorrect' }, status: 401 });
  const reviewer = await signIn('reviewer');
  const alice = await signIn('alice');
  const bobby = await signIn('bobby');
  const { expenses: olderExpenses } = await (await request(inbox, { cookie: alice })).json();
  const [olderExpense] = olderExpenses;
  assert.equal(olderExpense.id, legacyId);
  assert.equal(olderExpense.status, 'declined');
  assert.match(olderExpense.justification.text, /contact a reviewer/i);
  assert.equal(olderExpense.agentNote, undefined);
  assert.equal(olderExpense.report, undefined);
  const original = await (await request(inbox + '/' + legacyId, { cookie: reviewer })).json();
  assert.equal(original.report.reason, legacyPrivateNote);
  await request(inbox + '/' + legacyId, { cookie: bobby, status: 404 });
  const replay = await (await request(inbox, {
    cookie: alice, method: 'POST', status: 202, headers: { 'Idempotency-Key': legacyKey },
    body: legacyExpense,
  })).json();
  assert.equal(replay.duplicate, true);
  assert.equal(replay.expense.id, legacyId);
  await request(inbox, {
    cookie: alice, method: 'POST', status: 409, headers: { 'Idempotency-Key': legacyKey },
    body: { ...legacyExpense, amountMinor: 901 },
  });
  await request('/api/policies', { cookie: alice, status: 403 });
  await request('/api/policies', { cookie: alice, method: 'POST', body: {}, status: 403 });
  await request('/api/expenses', { cookie: alice, status: 403 });
  const policy = await (await request('/api/policies', {
    cookie: reviewer, method: 'POST', status: 201,
    body: { title: 'Meals', text: 'Client dinners are reimbursable up to $100, excluding alcohol.' },
  })).json();
  await waitFor('/api/policies/' + policy.id, reviewer, 'ready');
  await request('/api/policies/' + policy.id + '/publish', {
    cookie: reviewer, method: 'POST', body: { revisionId: policy.draftId },
  });

  async function submit(cookie, details) {
    const { expense } = await (await request(inbox, {
      cookie, method: 'POST', status: 202, headers: { 'Idempotency-Key': 'counter-1' },
      body: { amountMinor: 1000, currency: 'USD', ...details },
    })).json();
    return expense;
  }
  const pending = await submit(alice, { merchant: 'Alice Bistro', memo: 'Client dinner',
    ownerId: accounts[2].id, employeeReference: 'forged-reference' });
  assert.equal(pending.justification.by, 'system');
  const approved = await submit(bobby, { merchant: 'Bobby Bistro', memo: 'Client dinner', receiptText: 'Pasta $10' });
  const [aliceExpense, bobbyExpense] = await Promise.all([
    waitFor(inbox + '/' + pending.id, alice, 'needs_review'),
    waitFor(inbox + '/' + approved.id, bobby, 'approved'),
  ]);
  assert.notEqual(pending.id, approved.id);
  assert.match(aliceExpense.agentNote.text, /itemized receipt/i);
  assert.equal(aliceExpense.justification.by, 'agent');
  assert.equal(bobbyExpense.agentNote.recommendation, 'approve');
  assert.match(bobbyExpense.report.policies[0].quote, /reimbursable/);
  assert.equal(bobbyExpense.report.citations[0].quote, 'Pasta $10');
  assert.equal(bobbyExpense.ownerId, undefined);
  assert.equal(bobbyExpense.budgetRemainingMinor, undefined);
  assert.equal(bobbyExpense.expense.employeeReference, undefined);
  await request(inbox + '/' + approved.id, { cookie: alice, status: 404 });
  await request(inbox + '/' + pending.id + '/retry', { cookie: alice, method: 'POST', status: 403 });
  await request(inbox + '/' + pending.id + '/decision', {
    cookie: alice, method: 'POST', body: { decision: 'decline', note: 'No receipt.' }, status: 403,
  });

  const reviewerNote = 'The requested itemized receipt was unavailable.';
  await request(inbox + '/' + pending.id + '/decision', {
    cookie: reviewer, method: 'POST', body: { decision: 'decline', note: reviewerNote },
  });
  const declined = await (await request(inbox + '/' + pending.id, { cookie: alice })).json();
  assert.equal(declined.status, 'declined');
  assert.equal(declined.justification.text, reviewerNote);
  assert.equal(declined.agentNote.text, aliceExpense.agentNote.text);

  async function sendRamp(id) {
    const body = { id: randomUUID(), type: 'transactions.cleared', business_id: businessId, object: { id } };
    const signature = createHmac('sha256', rampSecret).update(JSON.stringify(body)).digest('hex');
    const queued = await (await request('/webhooks/ramp', {
      method: 'POST', status: 202, body, headers: { 'X-Ramp-Signature': signature },
    })).json();
    return waitFor(inbox + '/' + queued.id, reviewer, 'needs_review');
  }
  const linked = await sendRamp(linkedTransaction);
  const unlinked = await sendRamp(unlinkedTransaction);
  assert.equal(linked.submittedBy, 'Alice');
  assert.match(unlinked.justification.text, /No submitter account is linked/);
  assert.equal((await request(inbox + '/' + linked.id, { cookie: alice })).status, 200);
  await request(inbox + '/' + linked.id, { cookie: bobby, status: 404 });
  await request(inbox + '/' + unlinked.id, { cookie: alice, status: 404 });
  const { expenses: visible } = await (await request(inbox, { cookie: reviewer })).json();
  assert.deepEqual(new Set(visible.map(({ status }) => status)), new Set(['declined', 'approved', 'needs_review']));
  assert.equal(visible.find(({ id }) => id === pending.id).expense.employeeReference, rampUserId);

  const logout = await request('/api/session', { cookie: alice, method: 'DELETE' });
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  await request(inbox, { cookie: alice, status: 401 });
});
