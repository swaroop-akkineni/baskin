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

function receiptRequirement(rule) {
  if (typeof rule.evidence !== 'string') return null;
  if (Object.hasOwn(rule, 'requiresReceipt')) {
    return typeof rule.requiresReceipt === 'boolean' ? rule.requiresReceipt : null;
  }
  // Published revisions are immutable. Only interpret unambiguous legacy evidence.
  const text = rule.evidence.trim().toLowerCase().replace(/[.!]$/, '');
  if (!/\breceipts?\b/.test(text)) return false;
  if (/^(?:an? )?(?:itemi[sz]ed )?receipts?(?: (?:is |are )?required)?$/.test(text)) return true;
  if (/^no (?:itemi[sz]ed )?receipts? (?:is |are )?(?:required|needed)$/.test(text) ||
      /^(?:an? )?(?:itemi[sz]ed )?receipts? (?:is |are )?(?:optional|not required|not needed)$/.test(text)) return false;
  return null;
}

function outsideDepartment(audience, department) {
  if (!department) return false;
  // A role such as "managers" can apply in any department. Only compare explicit department names.
  const explicit = /^(?:department:\s*([\p{L}\p{N}_-]+)|([\p{L}\p{N}_-]+) department)$/iu;
  const scope = explicit.exec(key(audience));
  if (!scope) return false;
  const name = scope[1] || scope[2];
  const label = explicit.exec(key(department));
  const employeeDepartment = label ? label[1] || label[2] : key(department);
  if (/^(?:all|any|each|every|other|another|their|our|your|the)$/.test(name) ||
      /^(?:unknown|unspecified|unassigned|none)$/.test(employeeDepartment) ||
      !/^[\p{L}\p{N}_-]+$/u.test(employeeDepartment)) return false;
  return name !== employeeDepartment;
}

export function assessExpense(report, expense, published, company, verifiedDepartment) {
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
      title: source.title, quote, ...(source.url && { url: source.url }),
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
  if (!rules.length || rules.some((rule) => rule.effect !== effect || outsideDepartment(rule.audience, verifiedDepartment))) {
    return escalate('The proposed decision has no consistent published policy support.');
  }
  const cited = new Set(report.policies.map(({ revisionId, ruleIndex }) => revisionId + ':' + ruleIndex));
  const missingRestriction = published.some((policy) => policy.rules.some((other, index) => {
    if (cited.has(policy.id + ':' + index) || outsideDepartment(other.audience, verifiedDepartment)) return false;
    const overlapping = rules.some((rule) => key(rule.category) === key(other.category) &&
      (key(rule.audience) === key(other.audience) || key(rule.audience) === 'all employees' ||
        key(other.audience) === 'all employees'));
    return overlapping && (other.effect !== effect || (effect === 'allow' &&
      (other.capCents !== null || other.budgetBucket || receiptRequirement(other) !== false || other.evidence.trim())));
  }));
  if (missingRestriction) return escalate('An overlapping published restriction needs review.');
  if (report.decision === 'decline') return { ...evidence, decision: 'decline' };
  if (!Number.isSafeInteger(report.eligibleMinor) || report.eligibleMinor < 1) {
    return escalate('The eligible portion could not be established.');
  }
  const caps = rules.filter(({ capCents }) => capCents !== null);
  if (caps.some((rule) => rule.currency !== expense.currency || digits(expense.currency) !== 2)) {
    return escalate('A policy cap requires a currency or precision check.');
  }
  const receipts = rules.map(receiptRequirement);
  if (receipts.includes(null)) return escalate('The applicable receipt requirement needs clarification.');
  if (!expense.receiptText?.trim() && receipts.includes(true)) {
    return escalate('The applicable policy refers to receipt evidence that was not available.');
  }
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
