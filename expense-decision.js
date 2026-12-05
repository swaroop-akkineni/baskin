const key = (value) => value.trim().toLowerCase();
const currencyCode = (value) => typeof value === 'string' && /^[A-Z]{3}$/.test(value);
export const bucketId = (value) => typeof value === 'string' && /^[a-z0-9_-]{1,80}$/i.test(value);
const currencies = new Set(Intl.supportedValuesOf('currency'));
export const supportedCurrency = (value) => currencyCode(value) && currencies.has(value);
const digits = (currency) => new Intl.NumberFormat('en', { style: 'currency', currency })
  .resolvedOptions().maximumFractionDigits;

export function budgetConfig(raw, mode) {
  const input = raw ? JSON.parse(raw) : mode === 'local' ? {
    default: { currency: 'USD', limitMinor: 4000 },
  } : {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid EXPENSE_BUDGETS_JSON');
  for (const [id, budget] of Object.entries(input)) {
    if (!bucketId(id) || !supportedCurrency(budget?.currency) ||
        !Number.isSafeInteger(budget.limitMinor) || budget.limitMinor < 0) {
      throw new Error('Invalid expense budget: ' + id);
    }
  }
  return input;
}

export function resolveBudget(expenses, budgets, currency, eligible, bucket = 'default') {
  const budget = Object.hasOwn(budgets, bucket) ? budgets[bucket] : null;
  if (!budget || budget.currency !== currency) return null;
  const spent = Object.values(expenses).reduce((sum, entry) =>
    entry.budgetBucket === bucket && entry.expense?.currency === currency ? sum + entry.approvedMinor : sum, 0);
  const available = Math.max(0, budget.limitMinor - spent);
  return {
    approvedMinor: Math.min(available, eligible),
    budgetBucket: bucket,
    budgetRemainingMinor: Math.max(0, available - eligible),
  };
}

export function assessExpense(report, expense, published, company) {
  const category = report.category.trim().slice(0, 120) || 'Uncategorized';
  const tags = [...new Set(report.tags.map((tag) => tag.trim().slice(0, 40)).filter(Boolean))].slice(0, 8);
  const rules = report.policies.map(({ revisionId, ruleIndex }) => {
    const policy = published.find(({ id }) => id === revisionId);
    const rule = policy?.rules[ruleIndex];
    return rule && { ...rule, revisionId, title: policy.title };
  });
  const sources = new Map([...company, ...(report.webSources || [])].map((source) => [source.id, source]));
  const citations = report.citations.map(({ sourceId, quote }) => {
    const source = sources.get(sourceId);
    return source && quote.trim() && source.text.includes(quote) && {
      title: source.title, quote, system: source.system || (source.url ? 'web' : 'company'),
      ...(source.url && { url: source.url }),
    };
  });
  const evidence = {
    category, tags, reason: report.reason.trim().slice(0, 3000),
    policies: rules.filter(Boolean), citations: citations.filter(Boolean),
  };
  const escalate = (reason) => ({ ...evidence, decision: 'escalate', reason });
  if (rules.some((rule) => !rule) || citations.some((citation) => !citation) || !evidence.reason) {
    return escalate('The review contains evidence that could not be verified.');
  }
  if (report.decision === 'escalate') return { ...evidence, decision: 'escalate' };
  const effect = report.decision === 'approve' ? 'allow' : 'deny';
  if (!rules.length || rules.some((rule) => rule.effect !== effect)) {
    return escalate('The proposed decision has no consistent published policy support.');
  }
  if (report.decision === 'decline') return { ...evidence, decision: 'decline' };
  if (!Number.isSafeInteger(report.eligibleMinor) || report.eligibleMinor < 1) {
    return escalate('The eligible portion could not be established.');
  }
  const caps = rules.filter(({ capCents }) => capCents !== null);
  if (caps.some((rule) => rule.currency !== expense.currency || digits(expense.currency) !== 2)) {
    return escalate('A policy cap requires a currency or precision check.');
  }
  if (!expense.receiptText && rules.some(({ evidence, requiresReceipt }) => requiresReceipt === true || /\breceipt\b/i.test(evidence))) {
    return escalate('The applicable policy refers to receipt evidence that was not available.');
  }
  const conflictingRule = published.some((policy) => policy.rules.some((rule) =>
    rule.effect === 'deny' && rules.some((allow) =>
      key(allow.category) === key(rule.category) &&
      (key(allow.audience) === key(rule.audience) || key(rule.audience) === 'all employees'))));
  if (conflictingRule) return escalate('A published denial overlaps an applicable allowance.');
  const buckets = [...new Set(rules.map(({ budgetBucket }) => budgetBucket).filter(Boolean))];
  if (buckets.length > 1 || (buckets.length && !bucketId(buckets[0]))) {
    return escalate('The applicable budget bucket is ambiguous.');
  }
  const eligibleMinor = Math.min(expense.amountMinor, report.eligibleMinor, ...caps.map(({ capCents }) => capCents));
  return {
    ...evidence,
    decision: eligibleMinor ? 'approve' : 'decline',
    eligibleMinor,
    budgetBucket: buckets[0] || 'default',
    reason: eligibleMinor ? evidence.reason : 'The applicable policy cap is zero.',
  };
}
