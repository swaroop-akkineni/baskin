import assert from 'node:assert/strict';
import test from 'node:test';
import { conflictReview, makeReviewer, policyReviewStatus } from '../review.js';

test('policy validation states all conflicts with published policies', async () => {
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
    published.map(({ id }) => id));
});


test('saved reviews hide legacy clarification questions while retaining conflicts', () => {
  const clarification = { kind: 'clarification', question: 'Which receipt format?' };
  const conflict = { kind: 'conflict', description: 'Two rules allow and deny the same meal.' };
  const rules = [{ category: 'Client dinners' }];
  assert.equal(policyReviewStatus(conflictReview({ rules, findings: [clarification] })), 'ready');
  assert.deepEqual(conflictReview({ rules, findings: [clarification, conflict] }), { rules, findings: [conflict] });
  assert.equal(policyReviewStatus(conflictReview({ rules: [], findings: [clarification] })), 'needs_edit');
});
