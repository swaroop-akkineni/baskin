import assert from 'node:assert/strict';
import test from 'node:test';
import { makeReviewer } from '../review.js';

test('policy validation caps clarification questions after checking published conflicts', async () => {
  const review = await makeReviewer('local');
  const draft = { text: 'Client dinners are reimbursable up to $100.', answers: [] };
  const denial = 'Client dinners are ineligible.';
  const published = Array.from({ length: 6 }, (_, index) => ({
    id: 'published-' + index,
    text: denial,
    answers: [],
    rules: [{ category: 'Client dinners', audience: 'All employees', effect: 'deny', quote: denial }],
  }));

  const result = await review({ draft, published });
  assert.equal(result.rules.length, 1);
  assert.deepEqual(result.findings.map(({ related }) => related.revisionId),
    published.slice(0, 4).map(({ id }) => id));
});
