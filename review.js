import { exactConflict } from './agent/conflicts.js';
import { makeSandboxWorker } from './sandbox.js';

const usable = (value) => typeof value === 'string' && value.trim().length > 0;
const excerpts = (revision) => [revision.text, ...revision.answers.map(({ answer }) => answer)];
const cited = (revision, quote) => usable(quote) && excerpts(revision).some((text) => text.includes(quote));
const invalid = (message) => Object.assign(new Error(message), { name: 'InvalidPolicyReview' });

const isConflictFinding = (finding) =>
  finding.kind === 'conflict' || (finding.kind === undefined && !!finding.related);

export function conflictReview(review) {
  if (!review || review.error) return review;
  return { ...review, findings: review.findings.filter(isConflictFinding) };
}

export function policyReviewStatus(review) {
  if (review.error) return 'failed';
  if (review.findings.length) return 'conflict';
  return review.rules.length ? 'ready' : 'needs_edit';
}

function validateReview(review, { draft, published }) {
  if (!Array.isArray(review?.rules) || !Array.isArray(review.findings)) throw invalid('Return rules and conflicts as arrays.');
  for (const rule of review.rules) {
    if (![rule.category, rule.audience].every(usable) || typeof rule.evidence !== 'string' ||
        (rule.requiresReceipt !== null && typeof rule.requiresReceipt !== 'boolean') ||
        !['allow', 'deny'].includes(rule.effect) ||
        (rule.capCents !== null && (!Number.isSafeInteger(rule.capCents) || rule.capCents < 0 ||
          !/^[A-Z]{3}$/.test(rule.currency ?? ''))) ||
        (rule.budgetBucket !== null && !usable(rule.budgetBucket))) throw invalid('Check rule scope, receipt flag, cap, and currency. Use null for an unspecified cap or budget bucket.');
    if (!cited(draft, rule.quote)) throw invalid('Copy each rule quote exactly from the draft or an answer, including punctuation.');
  }
  for (const finding of review.findings) {
    if (![finding.description, finding.example].every(usable) || !cited(draft, finding.draftQuote)) {
      throw invalid('Each conflict needs a description, an example, and an exact draft quote.');
    }
    if (finding.related !== null) {
      const policy = published.find(({ id }) => id === finding.related?.revisionId);
      if (!policy || !cited(policy, finding.related.quote)) throw invalid('Use the published revision ID and an exact quote from that revision.');
    }
  }
  for (const rule of review.rules) {
    for (const revision of [{ rules: review.rules }, ...published]) {
      const conflict = exactConflict(rule, revision);
      if (!conflict) continue;
      const existing = review.findings.find((finding) => finding.draftQuote === rule.quote &&
        (revision.id ? finding.related?.revisionId === revision.id && finding.related.quote === conflict.quote : !finding.related));
      if (existing) {
        existing.kind = 'conflict';
      } else {
        review.findings.push({
          kind: 'conflict',
          description: 'Rules both allow and deny ' + rule.category + ' for ' + rule.audience + '.',
          example: 'An expense in ' + rule.category + ' submitted by someone in ' + rule.audience + '.',
          draftQuote: rule.quote,
          related: revision.id ? { revisionId: revision.id, quote: conflict.quote } : null,
        });
      }
    }
  }
  return conflictReview(review);
}

function demoDinnerCap(text) {
  const allowance = text.trim().replace(/\s+/g, ' ').replace(/[.!]$/, '')
    .replace(/,? (?:excluding (?:alcohol|wine)|no alcohol|food[- ]only)$/i, '');
  const [statement, amount, ...extra] = allowance.split(/\s+up to\s+/i);
  const dinnerIsAllowed = /^(?:client|business) dinners? (?:(?:(?:is|are|may be|can be) )?(?:reimbursable|reimbursed|allowed|eligible)|qualif(?:y|ies))(?: for reimbursement)?$/i;
  const companyAllowsDinner = /^(?:we |the company )?(?:allow|reimburse)s? (?:client|business) dinners?$/i;
  if (extra.length || !(dinnerIsAllowed.test(statement) || companyAllowsDinner.test(statement))) return undefined;
  if (amount === undefined) return null;
  const match = /^\$((?:\d{1,3}(?:,\d{3})+|\d+))(?:\.(\d{1,2}))?$/.exec(amount);
  if (!match) return undefined;
  const cents = Number(match[1].replaceAll(',', '') + (match[2] || '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : undefined;
}

function demoReview({ draft, published }) {
  const input = excerpts(draft);
  const excludesAlcohol = (text) =>
    /(?:food[- ]only|only\s+(?:the\s+)?food|excluding\s+(?:alcohol|wine)|no\s+alcohol|alcohol[^.]{0,45}(?:never|not|excluded|ineligible))/i.test(text);
  const dinner = input.find((text) => /(?:client|business)\s+dinners?/i.test(text));
  const exclusion = input.find(excludesAlcohol);
  const alcoholPolicy = published.find((item) => excerpts(item).some((text) => /alcohol/i.test(text) && excludesAlcohol(text)));
  const cap = dinner && demoDinnerCap(dinner);
  const rules = [];
  const findings = [];
  const rule = (category, effect, quote, capCents = null) => ({
    category, audience: 'All employees', effect, evidence: '', requiresReceipt: false, capCents,
    currency: capCents === null ? null : 'USD', budgetBucket: null, quote,
  });
  if (exclusion && /alcohol/i.test(exclusion)) rules.push(rule('Alcohol', 'deny', exclusion));
  if (dinner && cap !== undefined) {
    rules.push(rule(exclusion ? 'Client dinner food' : 'Client dinners', 'allow', dinner, cap));
    if (alcoholPolicy && !exclusion) {
      findings.push({
        kind: 'conflict',
        description: 'The draft allows client dinners without excluding alcohol, which a published policy excludes.',
        example: 'A client dinner costs $80, including $15 of wine. Which charges qualify?',
        draftQuote: dinner,
        related: { revisionId: alcoholPolicy.id, quote: excerpts(alcoholPolicy).find(excludesAlcohol) },
      });
    }
  }
  return { rules, findings };
}

export async function makeReviewer(mode) {
  if (mode === 'local') return async (input) => validateReview(demoReview(input), input);
  const run = await makeSandboxWorker({
    kind: 'policy',
    entry: new URL('./validator.js', import.meta.url),
    instructionsPath: new URL('./agent/instructions.md', import.meta.url),
  });
  return async (input) => {
    let feedback;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return validateReview(await run({ ...input, feedback }), input);
      } catch (error) {
        if (error.name !== 'InvalidPolicyReview') throw error;
        feedback = error.message;
      }
    }
    return { rules: [], findings: [] };
  };
}
