import { readFile } from 'node:fs/promises';
import { uuid } from './users.js';

export async function assignLegacyExpenseOwners(entries, auth, path) {
  const owners = JSON.parse(await readFile(path, 'utf8'));
  if (!Array.isArray(owners)) throw new Error('The legacy expense owners file must contain an array of assignments.');

  const seen = new Set();
  const assignments = [];
  for (const assignment of owners) {
    const { expenseId, ownerId } = assignment ?? {};
    const entry = typeof expenseId === 'string' && /^[a-f0-9]{32}$/.test(expenseId) ? entries[expenseId] : null;
    if (entry?.source?.kind !== 'manual' || !uuid(ownerId) || auth.getUser(ownerId)?.role !== 'submitter') {
      throw new Error('Each assignment must use a manual expense and submitter account in this company.');
    }
    if (seen.has(expenseId)) throw new Error('The legacy expense owners file contains a duplicate expense ID.');
    seen.add(expenseId);
    if (entry.ownerId && entry.ownerId !== ownerId) throw new Error('A legacy expense already has a different owner.');
    if (!entry.ownerId) assignments.push([expenseId, { ...entry, ownerId, legacyReview: true }]);
  }
  return assignments.length ? { ...entries, ...Object.fromEntries(assignments) } : entries;
}
