import assert from 'node:assert/strict';
import test from 'node:test';
import { companyWorkspace } from '../company-workspace.js';

test('company storage scopes reads, writes, deletes, and Archil mounts', async () => {
  const files = new Map();
  const backing = {
    diskId: 'shared-disk',
    read: (key) => files.get(key),
    write: (key, value) => files.set(key, value),
    removeMany: (keys) => keys.forEach((key) => files.delete(key)),
  };
  const alpha = companyWorkspace(backing, 'alpha');
  const beta = companyWorkspace(backing, 'beta');
  const catalog = 'policies/catalog.json';
  await alpha.write(catalog, 'Alpha policy');
  await beta.write(catalog, 'Beta policy');

  assert.equal(await alpha.read(catalog), 'Alpha policy');
  assert.equal(await beta.read(catalog), 'Beta policy');
  for (const path of ['../beta/' + catalog, '/orgs/beta/' + catalog, 'policies\\..\\beta']) {
    assert.throws(() => alpha.read(path), /within the company workspace/);
    assert.throws(() => alpha.removeMany([catalog, path]), /within the company workspace/);
  }
  assert.equal(await alpha.read(catalog), 'Alpha policy');
  await alpha.removeMany([catalog]);
  assert.equal(await beta.read(catalog), 'Beta policy');

  const review = 'expense-workspaces/47e30ea1-f2e6-42ce-baf3-44e863fc93b3';
  assert.deepEqual(alpha.reviewMount(review), {
    disk: 'shared-disk', path: '/context', subdirectory: 'orgs/alpha/' + review, readOnly: true,
  });
  assert.throws(() => alpha.reviewMount('orgs/beta/' + review), /staged expense review/);
});
