import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { passwordRecord } from '../users.js';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

async function startApp(t, env = {}, role = 'reviewer') {
  const cwd = await mkdtemp(join(tmpdir(), 'baskin-navigation-'));
  const password = 'Synthetic-test-password!';
  await writeFile(join(cwd, 'users.json'), JSON.stringify([{
    id: randomUUID(), username: role, role, name: 'Synthetic user',
    ...await passwordRecord(password),
  }]));
  const server = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
    cwd, env: { PORT: '0', BASKIN_USERS_FILE: join(cwd, 'users.json'), MONGODB_URI: 'mongodb://127.0.0.1:1', ...env },
    stdio: ['ignore', 'pipe', 'inherit'], timeout: 15_000,
  });
  const closed = once(server, 'close');
  t.after(async () => {
    server.kill();
    await closed;
    await rm(cwd, { recursive: true, force: true });
  });
  const lines = createInterface({ input: server.stdout });
  const { value } = await lines[Symbol.asyncIterator]().next();
  const base = value?.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(base, 'Expected the server to start on a local port');
  const session = await fetch(base + '/api/session', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: role, password }),
  });
  assert.equal(session.status, 200);
  const Cookie = session.headers.get('set-cookie').split(';')[0];
  return { base, headers: { Cookie } };
}

test('the ice cream assets are public while Settings requires a reviewer session', async (t) => {
  const { base, headers } = await startApp(t, { BASKIN_ENABLE_DATABASE_RESET: 'true' });
  for (const path of ['/brand.svg', '/sundae.svg']) {
    const asset = await fetch(base + path);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('content-type'), 'image/svg+xml');
  }
  const settings = base + '/settings';
  assert.equal((await fetch(settings, { redirect: 'manual' })).status, 303);
  const page = await fetch(settings, { headers });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Wipe database/);
  const state = await fetch(base + '/api/session', { headers });
  assert.equal((await state.json()).databaseResetEnabled, true);
});

test('reviewers can open Settings with reset disabled while submitters are denied', async (t) => {
  const reviewer = await startApp(t);
  const page = await fetch(reviewer.base + '/settings', { headers: reviewer.headers });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /id="wipe-db"[^>]* disabled/);
  assert.equal((await fetch(reviewer.base + '/settings.js', { headers: reviewer.headers })).status, 200);
  const state = await fetch(reviewer.base + '/api/session', { headers: reviewer.headers });
  assert.equal((await state.json()).databaseResetEnabled, false);
  const disabledReset = await fetch(reviewer.base + '/api/settings/database', { headers: reviewer.headers });
  assert.equal(disabledReset.status, 404);

  const submitter = await startApp(t, { BASKIN_ENABLE_DATABASE_RESET: 'true' }, 'submitter');
  assert.equal((await fetch(submitter.base + '/settings', { headers: submitter.headers })).status, 403);
  assert.equal((await fetch(submitter.base + '/api/settings/database', { headers: submitter.headers })).status, 403);
});

test('a wipe requires opt-in, authentication, a same-origin request, and a non-system database', async (t) => {
  const { base, headers } = await startApp(t, { BASKIN_ENABLE_DATABASE_RESET: 'true', MONGODB_DATABASE: 'admin' });
  const url = base + '/api/settings/database';
  const request = (body, extra = {}) => fetch(url, { method: 'DELETE', body: JSON.stringify(body),
    headers: { ...headers, 'Content-Type': 'application/json', ...extra } });
  const confirm = { confirm: 'wipe db' };
  assert.equal((await fetch(url, { method: 'DELETE' })).status, 401);
  assert.equal((await request({})).status, 400);
  assert.equal((await request(confirm, { Origin: 'https://other.example' })).status, 403);
  assert.equal((await request(confirm, { 'Content-Type': 'text/plain' })).status, 415);
  const reserved = await request(confirm, { Origin: base });
  assert.equal(reserved.status, 403);
  assert.match((await reserved.json()).message, /system database/);
});
