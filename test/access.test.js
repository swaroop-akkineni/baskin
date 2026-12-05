import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
  async function startServer(workspaceId) {
    const app = spawn(process.execPath, ['server.js'], {
      env: {
        PATH: process.env.PATH, PORT: '0', DATA_DIR: data, RAMP_WEBHOOK_SECRET: rampSecret,
        RAMP_ACCESS_TOKEN: 'fixture-token', RAMP_API_BASE_URL: 'http://127.0.0.1:' + ramp.address().port,
        SESSION_SECURE: 'true', POLICY_ORG: workspaceId,
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    t.after(async () => {
      if (app.exitCode !== null) return;
      const exit = once(app, 'exit');
      app.kill();
      await exit;
    });
    return new Promise((resolve, reject) => {
      let stdout = '';
      app.once('exit', (code) => reject(new Error('App process exited with ' + code)));
      app.stdout.on('data', (chunk) => {
        stdout += chunk;
        const origin = stdout.match(/listening at (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
        if (origin) resolve(origin);
      });
    });
  }
  const base = await startServer('demo');

  async function request(path, { cookie, status = 200, body, method = 'GET', headers = {}, origin = base } = {}) {
    const multipart = body instanceof FormData;
    const response = await fetch(origin + path, {
      method, redirect: 'manual',
      headers: { ...(cookie && { Cookie: cookie }), ...(body !== undefined && !multipart && { 'Content-Type': 'application/json' }), ...headers },
      ...(body !== undefined && { body: multipart ? body : JSON.stringify(body) }),
    });
    assert.equal(response.status, status, await response.clone().text());
    return response;
  }
  async function signIn(username, origin = base) {
    const response = await request('/api/session', { method: 'POST', body: { username, password }, origin });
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
  const login = await (await request('/login')).text();
  assert.match(login, /<form id="login-form" method="post"/);
  assert.match(login, /<button[^>]*type="submit"[^>]*disabled/);
  const theme = await request('/theme.css');
  assert.match(theme.headers.get('content-type'), /^text\/css/);
  assert.equal((await request('/expenses', { status: 303 })).headers.get('location'), '/login?next=%2Fexpenses');
  assert.equal((await request('/reimbursements/', { status: 303 })).headers.get('location'),
    '/login?next=%2Freimbursements%2F');
  await request('/api/session', { method: 'POST', body: { username: 'alice', password: 'incorrect' }, status: 401 });
  const reviewer = await signIn('reviewer');
  const alice = await signIn('alice');
  const bobby = await signIn('bobby');
  assert.equal((await request('/reimbursements/', { cookie: alice, status: 303 })).headers.get('location'), '/expenses');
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
  const approved = await submit(bobby, { merchant: 'Bobby Bistro', categoryHint: 'food', memo: 'Client dinner', receiptText: 'Pasta $10' });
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
  const questionPath = inbox + '/' + pending.id + '/question';
  const question = { question: 'How have past meal reviews been resolved?' };
  await request(questionPath, { method: 'POST', body: question, status: 401 });
  await request(questionPath, { cookie: alice, method: 'POST', body: question, status: 403 });
  await request(questionPath, { cookie: reviewer, method: 'POST', body: question, status: 503 });

  const reviewerNote = 'The requested itemized receipt was unavailable.';
  await request(inbox + '/' + pending.id + '/decision', {
    cookie: reviewer, method: 'POST', body: { decision: 'decline', note: reviewerNote },
  });
  const declined = await (await request(inbox + '/' + pending.id, { cookie: alice })).json();
  assert.equal(declined.status, 'declined');
  assert.equal(declined.justification.text, reviewerNote);
  assert.equal(declined.agentNote.text, aliceExpense.agentNote.text);

  const image = await readFile(new URL('../reimbusement-mock-server/frontend/samples/forma-athletics.png', import.meta.url));
  const form = new FormData();
  form.append('receipt', new Blob([image], { type: 'image/png' }), 'sample.png');
  form.append('merchant', 'Receipt upload');
  form.append('categoryHint', 'food');
  form.append('receiptText', 'Frozen food $10');
  form.append('amountMinor', '1000');
  form.append('currency', 'USD');
  const upload = async (expectedDuplicate = false) => {
    const response = await request(inbox, {
      cookie: alice, method: 'POST', body: form, status: 202, headers: { 'Idempotency-Key': 'receipt-demo' },
    });
    const payload = await response.json();
    assert.equal(payload.duplicate, expectedDuplicate);
    return payload.expense;
  };
  const uploaded = await upload();
  assert.equal(uploaded.id, (await upload(true)).id);
  assert.deepEqual(uploaded.receipt, { contentType: 'image/png', sizeBytes: image.length });
  const foodExpense = await waitFor(inbox + '/' + uploaded.id, reviewer, 'needs_review');
  assert.equal(foodExpense.expense.categoryHint, 'food');
  assert.equal(foodExpense.report.category, 'Food');
  const receiptPath = inbox + '/' + uploaded.id + '/receipt';
  await request(receiptPath, { cookie: bobby, status: 404 });
  for (const cookie of [alice, reviewer]) {
    const receipt = await request(receiptPath, { cookie });
    assert.equal(receipt.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await receipt.arrayBuffer()), image);
  }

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

  const secondWorkspace = await startServer('other-company');
  const otherReviewer = await signIn('reviewer', secondWorkspace);
  const otherSession = await (await request('/api/session', { origin: secondWorkspace, cookie: otherReviewer })).json();
  assert.equal(otherSession.workspace.id, 'other-company');
  const isolated = { origin: secondWorkspace, cookie: otherReviewer };
  assert.deepEqual((await (await request('/api/policies', isolated)).json()).policies, []);
  assert.deepEqual((await (await request(inbox, isolated)).json()).expenses, []);
  await request('/api/policies/' + policy.id, { ...isolated, status: 404 });
  await request(receiptPath, { ...isolated, status: 404 });
  await request(questionPath, { ...isolated, method: 'POST', body: question, status: 404 });
  await request(inbox, { origin: secondWorkspace, cookie: reviewer, status: 401 });

  const deletePath = '/api/policies/' + policy.id + '/delete';
  const deletion = { method: 'POST', body: { revisionId: policy.draftId } };
  await request(deletePath, { ...deletion, cookie: alice, status: 403 });
  await request(deletePath, { ...deletion, ...isolated, status: 404 });
  await request(deletePath, { ...deletion, cookie: reviewer, body: { revisionId: randomUUID() }, status: 409 });
  await request(deletePath, { ...deletion, cookie: reviewer });
  assert.deepEqual((await (await request('/api/policies', { cookie: reviewer })).json()).policies, []);
  await request('/api/policies/' + policy.id, { cookie: reviewer, status: 404 });
  await request('/api/policies/' + policy.id + '/revisions/' + policy.draftId, { cookie: reviewer, status: 404 });
  const past = await (await request(inbox + '/' + approved.id, { cookie: bobby })).json();
  assert.equal(past.status, 'approved');
  assert.deepEqual(past.report.policies, bobbyExpense.report.policies);

  const afterDeletion = await (await request(inbox, {
    cookie: bobby, method: 'POST', status: 202,
    body: { merchant: 'Bobby Bistro', amountMinor: 1000, currency: 'USD', memo: 'Client dinner', receiptText: 'Pasta $10' },
  })).json();
  await waitFor(inbox + '/' + afterDeletion.expense.id, bobby, 'needs_review');

  const archivedPolicy = await (await request('/api/policies', {
    cookie: reviewer, method: 'POST', status: 201,
    body: { title: 'Archived meals draft', text: 'Client dinners are reimbursable.' },
  })).json();
  const archivedPath = '/api/policies/' + archivedPolicy.id;
  const archivedRevision = { revisionId: archivedPolicy.draftId };
  await request(archivedPath, { cookie: reviewer, method: 'DELETE', body: archivedRevision });
  assert.equal((await (await request(archivedPath, { cookie: reviewer })).json()).archived, true);
  await request(archivedPath + '/delete', { cookie: reviewer, method: 'POST', body: archivedRevision });
  await request(archivedPath, { cookie: reviewer, status: 404 });

  await t.test('reviewers can answer only one round of up to four questions per draft', async () => {
    const policyText = { title: 'Fitness', text: 'Fitness expenses are reimbursable.' };
    const draftPolicy = await (await request('/api/policies', {
      cookie: reviewer, method: 'POST', status: 201, body: policyText,
    })).json();
    const path = '/api/policies/' + draftPolicy.id;
    const { review } = await waitFor(path, reviewer, 'questions');
    const reviewFile = join(data, 'orgs', 'demo', 'policies', draftPolicy.id, 'reviews', review.id + '.json');
    const findings = Array.from({ length: 6 }, (_, index) => ({
      ...review.findings[0], question: `Does fitness expense ${index + 1} qualify?`,
    }));
    await writeFile(reviewFile, JSON.stringify({ ...review, findings }));

    const current = await (await request(path, { cookie: reviewer })).json();
    assert.deepEqual(current.review.findings, findings.slice(0, 4));
    const answers = ['Yes', 'No', 'Yes', 'No'];
    const answered = await (await request(path + '/answer', {
      cookie: reviewer, method: 'POST',
      body: { ...policyText, revisionId: current.draftId, reviewId: current.reviewId, answers },
    })).json();
    assert.deepEqual(answered.draft.answers, findings.slice(0, 4).map(({ question }, index) => ({
      question, answer: answers[index],
    })));
    const blocked = await waitFor(path, reviewer, 'needs_edit');
    await request(path + '/answer', {
      cookie: reviewer, method: 'POST', status: 409,
      body: { ...policyText, revisionId: blocked.draftId, reviewId: blocked.reviewId, answers: ['Yes'] },
    });
    await request(path + '/publish', {
      cookie: reviewer, method: 'POST', status: 409, body: { revisionId: blocked.draftId },
    });
    await request(path + '/revalidate', {
      cookie: reviewer, method: 'POST', body: { revisionId: blocked.draftId },
    });
    await waitFor(path, reviewer, 'needs_edit');
    await request(path, {
      cookie: reviewer, method: 'PATCH',
      body: { ...policyText, text: 'Gym membership fees are reimbursable with a receipt.', revisionId: blocked.draftId },
    });
    const edited = await waitFor(path, reviewer, 'questions');
    assert.deepEqual(edited.draft.answers, []);
  });

  await t.test('resolved clarification answers publish the verified revision', async () => {
    const policyText = { title: 'Client meal clarification', text: 'A reimbursement policy for meals at client meetings.' };
    const draftPolicy = await (await request('/api/policies', {
      cookie: reviewer, method: 'POST', status: 201, body: policyText,
    })).json();
    const path = '/api/policies/' + draftPolicy.id;
    const current = await waitFor(path, reviewer, 'questions');
    const submitted = await (await request(path + '/answer', {
      cookie: reviewer, method: 'POST', body: {
        ...policyText, revisionId: current.draftId, reviewId: current.reviewId,
        answers: ['Client dinners are reimbursable up to $100, excluding alcohol.'],
      },
    })).json();
    const result = await waitFor(path, reviewer, 'ready');
    assert.equal(result.publishedId, submitted.draftId);
    assert.equal(result.publishedBy, accounts[0].id);
    assert.equal(result.publishedReviewId, result.reviewId);
  });

  const logout = await request('/api/session', { cookie: alice, method: 'DELETE' });
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  await request(inbox, { cookie: alice, status: 401 });
});
