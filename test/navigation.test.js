import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

async function startApp(t, env = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'baskin-navigation-'));
  const server = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
    cwd, env: { PORT: '0', MONGODB_URI: 'mongodb://127.0.0.1:1', ...env },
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
  return base;
}

test('Settings is reachable from each page and old review links still open reimbursements', async (t) => {
  const base = await startApp(t);
  for (const path of ['/', '/reimbursements/', '/settings']) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /<a\b[^>]*href="\/settings"[^>]*>Settings<\/a>/);
    if (path === '/settings') assert.match(html, /<button\b[^>]*>wipe db<\/button>/);
    const nav = html.match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/)[1];
    assert.deepEqual([...nav.matchAll(/href="([^"]+)"/g)].map(([, href]) => href), ['/', '/reimbursements/']);
    if (path === '/reimbursements/') assert.match(html, /<form\b[^>]*id="expense-form"/);
  }
  for (const path of ['/expenses', '/expenses/']) {
    for (const query of ['', '?review=0123456789abcdef0123456789abcdef']) {
      const response = await fetch(base + path + query, { redirect: 'manual' });
      assert.equal(response.status, 308);
      assert.equal(response.headers.get('location'), '/reimbursements/' + query);
    }
  }
  assert.equal((await fetch(base + '/expenses.js')).status, 404);
  assert.equal((await fetch(base + '/settings.js')).status, 200);
});

test('a wipe requires a deliberate same-origin request to the configured app database', async (t) => {
  const base = await startApp(t, { MONGODB_DATABASE: 'admin' });
  const url = base + '/api/settings/database';
  const request = (body, headers = {}) => fetch(url, { method: 'DELETE', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...headers } });
  const confirm = { confirm: 'wipe db' };
  assert.equal((await fetch(url)).status, 405);
  assert.equal((await request({})).status, 400);
  assert.equal((await request({ ...confirm, database: 'another' })).status, 400);
  assert.equal((await request(confirm, { Origin: 'https://other.example' })).status, 403);
  assert.equal((await request(confirm, { 'Content-Type': 'text/plain' })).status, 415);
  const reserved = await request(confirm, { Origin: base });
  assert.equal(reserved.status, 403);
  assert.match((await reserved.json()).message, /system database/);
});

test('the admin password protects the wipe and unavailable MongoDB never reports success', async (t) => {
  const base = await startApp(t, { ADMIN_PASSWORD: 'test-only' });
  const opts = { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: '{"confirm":"wipe db"}' };
  assert.equal((await fetch(base + '/api/settings/database', opts)).status, 401);
  opts.headers.Authorization = 'Basic ' + Buffer.from('admin:test-only').toString('base64');
  const offline = await fetch(base + '/api/settings/database', opts);
  assert.equal(offline.status, 503);
  assert.match((await offline.json()).message, /Could not confirm/);
});
