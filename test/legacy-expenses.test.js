import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { makeExpenses } from '../expense-reviews.js';

test('legacy owner mappings validate before saving and can be reapplied', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'baskin-legacy-owners-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'owners.json');
  const mappedId = 'a'.repeat(32);
  const unmappedId = 'b'.repeat(32);
  const missingId = 'c'.repeat(32);
  const alice = { id: '123e4567-e89b-12d3-a456-426614174000', role: 'submitter' };
  const bobby = { id: '123e4567-e89b-12d3-a456-426614174001', role: 'submitter' };
  let state = Object.fromEntries([mappedId, unmappedId].map((id) => [id, {
    id, status: 'declined', source: { kind: 'manual' }, submittedAt: '2026-01-01T00:00:00.000Z',
  }]));
  const write = t.mock.fn(async (_key, next) => { state = next; });
  const options = {
    org: 'demo', legacyOwnersFile: path,
    storage: { mode: 'local', read: async () => state, write },
    auth: { getUser: (id) => [alice, bobby].find((user) => user.id === id) },
  };

  const aliceAssignment = { expenseId: mappedId, ownerId: alice.id };
  const bobbyAssignment = { expenseId: mappedId, ownerId: bobby.id };
  await writeFile(path, JSON.stringify([aliceAssignment, { expenseId: missingId, ownerId: bobby.id }]));
  await assert.rejects(makeExpenses(options), /existing manual expense and submitter account/);
  assert.equal(write.mock.callCount(), 0);
  assert.equal(state[mappedId].ownerId, undefined);

  await writeFile(path, JSON.stringify([aliceAssignment, bobbyAssignment]));
  await assert.rejects(makeExpenses(options), /appears more than once/);
  assert.equal(write.mock.callCount(), 0);

  await writeFile(path, JSON.stringify([aliceAssignment]));
  const expenses = await makeExpenses(options);
  assert.equal(write.mock.callCount(), 1);
  assert.equal(state[mappedId].ownerId, alice.id);
  assert.equal(expenses.get(unmappedId, alice), null);
  await makeExpenses(options);
  assert.equal(write.mock.callCount(), 1);

  await writeFile(path, JSON.stringify([bobbyAssignment]));
  await assert.rejects(makeExpenses(options), /already belongs to another submitter/);
  assert.equal(write.mock.callCount(), 1);
});
