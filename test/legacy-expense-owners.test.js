import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { assignLegacyExpenseOwners } from '../legacy-expense-owners.js';

test('verified legacy ownership is atomic, company scoped, and idempotent', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'baskin-legacy-owners-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'owners.json');
  const expenseId = '1'.repeat(32);
  const otherExpenseId = '2'.repeat(32);
  const ownerId = randomUUID();
  const anotherOwner = randomUUID();
  const outsideCompany = randomUUID();
  const unlinked = { source: { kind: 'manual' } };
  const withOwner = { ...unlinked, ownerId: anotherOwner };
  const entries = { [expenseId]: unlinked, [otherExpenseId]: withOwner };
  const auth = {
    getUser(id) {
      if (id === ownerId || id === anotherOwner) return { role: 'submitter' };
    },
  };
  async function importAssignments(assignments) {
    await writeFile(path, JSON.stringify(assignments));
    return assignLegacyExpenseOwners(entries, auth, path);
  }

  const valid = { expenseId, ownerId };
  await assert.rejects(importAssignments([valid, valid]), /duplicate expense ID/);
  await assert.rejects(importAssignments([{ ...valid, ownerId: outsideCompany }]), /in this company/);
  await assert.rejects(importAssignments([valid, { ...valid, expenseId: otherExpenseId }]), /different owner/);
  assert.equal(entries[expenseId], unlinked);
  assert.equal(unlinked.ownerId, undefined);

  const linked = await importAssignments([valid]);
  assert.deepEqual(linked[expenseId], { ...unlinked, ownerId, legacyReview: true });
  assert.equal(linked[otherExpenseId], withOwner);
  assert.equal(await assignLegacyExpenseOwners(linked, auth, path), linked);
});
