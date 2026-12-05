import assert from 'node:assert/strict';
import test from 'node:test';
import { capReviewQuestions, finishClarificationReview, makeReviewer } from '../review.js';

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


test('follow-up clarifications do not block verified rules after the first round', () => {
  const question = { kind: 'clarification', question: 'Is there an optional receipt format?' };
  const conflict = { kind: 'conflict', question: 'Which of the incompatible limits applies?' };
  const rules = [{ category: 'Client dinners' }];
  assert.deepEqual(finishClarificationReview({ rules, findings: [question] }), { rules, findings: [] });
  assert.deepEqual(finishClarificationReview({ rules, findings: [question, conflict] }), { rules, findings: [conflict] });
  assert.deepEqual(finishClarificationReview({ rules: [], findings: [question] }), { rules: [], findings: [question] });
  const capped = capReviewQuestions({ rules, findings: [...Array(4).fill(question), conflict] });
  assert.equal(capped.findings[0], conflict);
});
