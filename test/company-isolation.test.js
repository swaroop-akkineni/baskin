import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { archilS3Storage } from '../archil-s3.js';
import { loadCompanies } from '../companies.js';
import { passwordRecord } from '../users.js';

const live = process.env.BASKIN_TEST_ARCHIL_ISOLATION === '1';

test('each company has its own Cognee dataset in registry mode', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'baskin-memory-companies-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const registry = join(folder, 'companies.json');
  const env = { BASKIN_COMPANIES_FILE: registry, COGNEE_API_KEY: 'global-fixture-key' };
  const cognee = { baseUrl: 'https://cognee.example', apiKey: 'company-fixture-key', datasetId: randomUUID() };
  await writeFile(registry, JSON.stringify([{ id: 'alpha', cognee }, { id: 'beta' }]));
  const companies = await loadCompanies(env);
  assert.equal(companies.get('alpha').settings.COGNEE_DATASET_ID, cognee.datasetId);
  assert.equal(companies.get('beta').settings.COGNEE_API_KEY, undefined);
  await writeFile(registry, JSON.stringify([{ id: 'alpha', cognee }, { id: 'beta', cognee }]));
  await assert.rejects(loadCompanies(env), /unique dataset/);
});

test('one API isolates two companies’ sessions, Ramp events, and data', { timeout: 150_000 }, async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'baskin-companies-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const password = 'Synthetic-company-test-password!';
  const hashed = await passwordRecord(password);
  const companies = ['alpha', 'beta'].map((id) => ({
    id, ramp: { businessId: randomUUID(), webhookSecret: randomUUID() },
  }));
  if (live) {
    const { createDisk } = await import('disk');
    for (const company of companies) {
      const { disk } = await createDisk({ name: 'baskin-company-test-' + randomUUID() });
      t.after(() => disk.delete());
      const creds = await disk.createS3Credentials({ nickname: 'isolation-test', ttl: '1h' });
      Object.assign(company, {
        diskId: disk.id, region: process.env.ARCHIL_REGION,
        accessKeyId: creds.s3AccessKeyId, secretAccessKey: creds.s3SecretKey,
      });
    }
  }
  const registry = join(folder, 'companies.json');
  await writeFile(registry, JSON.stringify(companies), { mode: 0o600 });
  const accounts = companies.map(({ id }) => ({
    id: randomUUID(), username: id, companyId: id, name: id, role: 'reviewer', ...hashed,
  }));
  const env = {
    PATH: process.env.PATH, PORT: '0', DATA_DIR: folder, BASKIN_COMPANIES_FILE: registry,
    BASKIN_USERS_BASE64: Buffer.from(JSON.stringify(accounts)).toString('base64'),
  };
  if (live) {
    for (const name of ['ARCHIL_API_KEY', 'ARCHIL_REGION', 'MODEL_API_KEY', 'OPENAI_API_KEY', 'MODEL_BASE_URL', 'MODEL_ID']) {
      if (process.env[name]) env[name] = process.env[name];
    }
  }
  const server = spawn(process.execPath, ['server.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let diagnostics = '';
  server.stderr.on('data', (chunk) => { diagnostics = (diagnostics + chunk).slice(-2000); });
  t.after(async () => {
    if (server.exitCode !== null) return;
    const exit = once(server, 'exit');
    server.kill();
    await exit;
  });
  const origin = await new Promise((resolve, reject) => {
    let stdout = '';
    server.once('exit', (code) => reject(new Error('Baskin exited with code ' + code)));
    server.stdout.on('data', (chunk) => {
      stdout += chunk;
      const url = stdout.match(/listening at (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      if (url) resolve(url);
    });
  });
  async function request(path, { cookie, method = 'GET', body, headers = {}, status = 200 } = {}) {
    const response = await fetch(origin + path, {
      method,
      headers: { ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': 'application/json' }), ...headers },
      body: body && JSON.stringify(body),
    });
    assert.equal(response.status, status, await response.clone().text());
    return response;
  }
  async function login(username) {
    const response = await request('/api/session', { method: 'POST', body: { username, password, companyId: 'beta' } });
    assert.equal((await response.json()).user.companyId, username);
    return response.headers.get('set-cookie').split(';')[0];
  }
  const alpha = await login('alpha');
  const beta = await login('beta');
  const create = await request('/api/policies', {
    method: 'POST', cookie: alpha, status: 201,
    body: { title: 'Alpha policy', text: 'Client dinners are reimbursable up to $100, excluding alcohol.' },
  });
  const policy = await create.json();
  await request('/api/policies/' + policy.id, { cookie: beta, status: 404, headers: { 'X-Company-Id': 'alpha' } });
  assert.deepEqual((await (await request('/api/policies', { cookie: beta })).json()).policies, []);

  const [{ ramp }] = companies;
  const challenge = { type: 'webhooks.verification', challenge: 'alpha-challenge' };
  const signature = createHmac('sha256', ramp.webhookSecret).update(JSON.stringify(challenge)).digest('hex');
  const webhook = { method: 'POST', body: challenge, headers: { 'x-ramp-signature': signature } };
  await request('/webhooks/ramp/beta', { ...webhook, status: 401 });
  await request('/webhooks/ramp/alpha', webhook);
  await request('/api/integrations/ramp/verification', { cookie: beta, status: 404 });
  assert.equal((await (await request('/api/integrations/ramp/verification', { cookie: alpha })).json()).challenge,
    'alpha-challenge');

  if (live) {
    const [companyA, companyB] = companies;
    const wrongDisk = archilS3Storage({ ...companyA, diskId: companyB.diskId });
    await assert.rejects(wrongDisk.read('orgs/beta/policies/catalog.json'), { name: 'AccessDenied' });
    await assert.rejects(wrongDisk.write('orgs/beta/cross-company-test.json', true), { name: 'AccessDenied' });
    const deadline = Date.now() + 115_000;
    for (;;) {
      const current = await (await request('/api/policies/' + policy.id, { cookie: alpha })).json();
      if (current.status !== 'queued') {
        assert.ok(['ready', 'questions'].includes(current.status), 'Policy validator returned ' + current.status + '\n' + diagnostics);
        break;
      }
      assert.ok(Date.now() < deadline, 'Policy sandbox did not finish');
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
});
