import { exactConflict } from './agent/conflicts.js';
import { makeSandboxWorker } from './sandbox.js';

const usable = (value) => typeof value === 'string' && value.trim().length > 0;
const excerpts = (revision) => [revision.text, ...revision.answers.map(({ answer }) => answer)];
const cited = (revision, quote) => usable(quote) && excerpts(revision).some((text) => text.includes(quote));

function validateReview(review, { draft, published }) {
  if (!Array.isArray(review?.rules) || !Array.isArray(review.findings) ||
      (!review.rules.length && !review.findings.length)) throw new Error('Invalid review');
  for (const rule of review.rules) {
    if (![rule.category, rule.audience].every(usable) || typeof rule.evidence !== 'string' ||
        (rule.requiresReceipt !== null && typeof rule.requiresReceipt !== 'boolean') ||
        !['allow', 'deny'].includes(rule.effect) || !cited(draft, rule.quote) ||
        (rule.capCents !== null && (!Number.isSafeInteger(rule.capCents) || rule.capCents < 0 ||
          !/^[A-Z]{3}$/.test(rule.currency ?? ''))) ||
        (rule.budgetBucket !== null && !usable(rule.budgetBucket))) throw new Error('Invalid extracted rule');
  }
  for (const finding of review.findings) {
    if (![finding.question, finding.example].every(usable) || !cited(draft, finding.draftQuote)) {
      throw new Error('Invalid review finding');
    }
    if (finding.related !== null) {
      const policy = published.find(({ id }) => id === finding.related?.revisionId);
      if (!policy || !cited(policy, finding.related.quote)) throw new Error('Invalid related citation');
    }
  }
  for (const rule of review.rules) {
    for (const revision of published) {
      const conflict = exactConflict(rule, revision);
      if (conflict && !review.findings.some((finding) => finding.related?.revisionId === revision.id &&
        finding.draftQuote === rule.quote && finding.related.quote === conflict.quote)) {
        review.findings.push({
          question: 'Should this expense category be allowed or denied for ' + rule.audience + '?',
          example: 'An expense in ' + rule.category + ' submitted by someone in ' + rule.audience + '.',
          draftQuote: rule.quote,
          related: { revisionId: revision.id, quote: conflict.quote },
        });
      }
    }
  }
  return review;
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
        question: 'Should the client dinner policy cover food only, excluding alcohol?',
        example: 'A client dinner costs $80, including $15 of wine. Which charges qualify?',
        draftQuote: dinner,
        related: { revisionId: alcoholPolicy.id, quote: excerpts(alcoholPolicy).find(excludesAlcohol) },
      });
    }
  }
  if (!rules.length || (dinner && cap === undefined)) {
    findings.push({
      question: 'Can you restate this as a client dinner allowance or an alcohol exclusion for the demo?',
      example: 'Client dinners are reimbursable up to $100, excluding alcohol.',
      draftQuote: draft.text,
      related: null,
    });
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
  return async (input) => validateReview(await run(input), input);
}
