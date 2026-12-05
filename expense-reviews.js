import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { assessExpense, budgetConfig, bucketId, resolveBudget, supportedCurrency } from './expense-decision.js';
import { makeSandboxWorker } from './sandbox.js';
import { withExpenseWorkspace } from './expense-workspace.js';
import { makeContextConnectors, normalizeCompany } from './expense-context.js';
import { canReview, uuid } from './users.js';

function reject(status, message) {
  throw Object.assign(new Error(message), { status });
}

function inputText(input, field, max, required = false) {
  const value = input[field] ?? '';
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) {
    reject(400, 'Invalid ' + field + '.');
  }
  return value.trim();
}

function manualExpense(input, employeeReference) {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 || !supportedCurrency(input.currency)) {
    reject(400, 'Provide a positive integer amount in the currency’s minor unit and a valid currency.');
  }
  return {
    merchant: inputText(input, 'merchant', 160, true), currency: input.currency, amountMinor: input.amountMinor,
    memo: inputText(input, 'memo', 2000), receiptText: inputText(input, 'receiptText', 8000),
    department: inputText(input, 'department', 120),
    employeeReference, categoryHint: '',
  };
}

function demoExpenseReview({ expense, published }) {
  const text = [expense.memo, expense.receiptText, expense.categoryHint].join(' ');
  const category = /\b(?:alcohol|beer|wine|liquor)\b/i.test(text) ? 'Alcohol' :
    /\b(?:dinner|food|meal)\b/i.test(text) ? 'Client dinners' : expense.categoryHint || 'Uncategorized';
  const normalized = category.toLowerCase();
  const candidates = published.flatMap((policy) => policy.rules.flatMap((rule, ruleIndex) =>
    (rule.category.toLowerCase() === normalized ||
      (normalized === 'client dinners' && rule.category.toLowerCase() === 'client dinner food')) &&
    /^all employees$/i.test(rule.audience)
      ? [{ revisionId: policy.id, ruleIndex, rule }] : []));
  const deny = candidates.filter(({ rule }) => rule.effect === 'deny');
  const allow = candidates.filter(({ rule }) => rule.effect === 'allow');
  const noReceipt = !expense.receiptText && category === 'Client dinners';
  const ambiguous = category === 'Alcohol' && /\b(?:dinner|meal|food)\b/i.test(text);
  const decision = ambiguous || noReceipt || (!deny.length && !allow.length) ? 'escalate' :
    deny.length ? 'decline' : 'approve';
  return {
    category, tags: category === 'Uncategorized' ? [] : [category],
    decision,
    eligibleMinor: decision === 'approve' ? expense.amountMinor : decision === 'decline' ? 0 : null,
    reason: ambiguous ? 'An itemized review is needed to separate the food and alcohol charges.' :
      noReceipt ? 'Provide itemized receipt evidence for the client meal.' :
      decision === 'approve' ? 'The supplied expense and receipt match a published allowance.' :
      decision === 'decline' ? 'A published exclusion applies to this expense.' :
      'The local demo could not match the expense to a published policy.',
    policies: (decision === 'decline' ? deny : decision === 'approve' ? allow : [])
      .map(({ revisionId, ruleIndex }) => ({ revisionId, ruleIndex })),
    citations: expense.receiptText ? [{ sourceId: 'expense-receipt', quote: expense.receiptText.slice(0, 500) }] : [],
  };
}

const expenseId = (parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);

const queuedJustification = { by: 'system', text: 'Queued for the agent to check the published policies and available evidence.' };

function currentJustification(entry) {
  if (entry.status === 'queued') return queuedJustification;
  return entry.justification ||
    (entry.resolution?.note ? { by: 'reviewer', text: entry.resolution.note } :
      entry.status === 'declined' && entry.report?.decision === 'approve' ?
      { by: 'system', text: 'The expense qualified under policy, but the applicable budget is exhausted.' } :
      { by: entry.report?.reason ? 'agent' : 'system',
        text: entry.report?.reason || 'The available record has no review explanation.' });
}

async function assignLegacyOwners(entries, auth, path) {
  const owners = JSON.parse(await readFile(path, 'utf8'));
  if (!Array.isArray(owners)) {
    throw new Error('The legacy expense owners file must contain an array of assignments.');
  }

  const seen = new Set();
  const assignments = [];
  for (const assignment of owners) {
    const id = assignment?.expenseId;
    const ownerId = assignment?.ownerId;
    const entry = typeof id === 'string' && /^[a-f0-9]{32}$/.test(id) ? entries[id] : null;
    if (entry?.source?.kind !== 'manual' || !uuid(ownerId) || auth.getUser(ownerId)?.role !== 'submitter') {
      throw new Error('The mapping must use an existing manual expense and submitter account.');
    }
    if (seen.has(id)) {
      throw new Error('Expense ' + id + ' appears more than once in the legacy owners file.');
    }
    seen.add(id);
    if (entry.ownerId && entry.ownerId !== ownerId) {
      throw new Error('Expense ' + id + ' already belongs to another submitter.');
    }
    if (!entry.ownerId) assignments.push([id, { ...entry, ownerId, legacyReview: true }]);
  }
  return assignments.length ? { ...entries, ...Object.fromEntries(assignments) } : entries;
}

export async function makeExpenses({
  storage, org, serialize, getPolicies, getPolicyVersion, ramp, auth,
  legacyOwnersFile = process.env.BASKIN_LEGACY_EXPENSE_OWNERS_FILE,
}) {
  const root = 'orgs/' + org + '/';
  const stateKey = root + 'expenses/state.json';
  const budgets = budgetConfig(process.env.EXPENSE_BUDGETS_JSON, storage.mode);
  const lookupContext = makeContextConnectors();
  let entries = await storage.read(stateKey) || {};
  if (legacyOwnersFile) {
    const migrated = await assignLegacyOwners(entries, auth, legacyOwnersFile);
    if (migrated !== entries) await storage.write(stateKey, migrated);
    entries = migrated;
  }
  let queue = Promise.resolve();
  const jobs = new Set();
  const ownerOf = (entry) => entry.ownerId || (entry.source.kind === 'ramp' ?
    auth.rampOwner(entry.source.businessId, entry.expense?.rampUserId ?? entry.expense?.employeeReference) : null);
  const canSee = (entry, user) => entry && (canReview(user) || ownerOf(entry) === user.id);
  function view(entry, user) {
    const owner = ownerOf(entry);
    const reviewer = canReview(user);
    const legacyReview = entry.legacyReview && !reviewer;
    const justification = legacyReview && entry.status !== 'queued' ?
      { by: 'system', text: 'Contact a reviewer for the original review details for this expense.' } :
      currentJustification(entry);
    if (reviewer) return { ...entry, justification, submittedBy: owner ? auth.getUser(owner)?.name || null : null };
    const { id, status, approvedMinor, submittedAt, reviewedAt, expense, report, agentNote } = entry;
    return {
      id, status, approvedMinor, submittedAt, reviewedAt, justification,
      agentNote: legacyReview ? undefined : agentNote,
      source: { kind: entry.source.kind },
      expense: expense && {
        merchant: expense.merchant, amountMinor: expense.amountMinor, currency: expense.currency,
        memo: expense.memo, receiptText: expense.receiptText,
      },
      report: !legacyReview && report ? {
        category: report.category, tags: report.tags,
        policies: report.policies?.map(({ title, quote }) => ({ title, quote })),
        citations: report.citations?.filter(({ system, url }) => system === 'expense' || !!url),
      } : undefined,
    };
  }
  const run = storage.mode === 'local' ? demoExpenseReview : await makeSandboxWorker({
    kind: 'expense',
    entry: new URL('./expense-worker.js', import.meta.url),
    instructionsPath: new URL('./agent/expense-instructions.md', import.meta.url),
    extraEnv: { ...(process.env.YOU_API_KEY && { YOU_API_KEY: process.env.YOU_API_KEY }) },
  });

  async function save(entry) {
    const next = { ...entries, [entry.id]: entry };
    await storage.write(stateKey, next);
    entries = next;
    return entry;
  }

  function schedule(entry) {
    if (jobs.has(entry.reviewId)) return;
    jobs.add(entry.reviewId);
    queue = queue.then(() => processExpense(entry)).catch((error) => {
      console.error('Could not persist expense review', entry.id, error.name);
    }).finally(() => jobs.delete(entry.reviewId));
  }

  async function processExpense(entry) {
    let expense = entry.expense;
    let report;
    let policyVersion;
    let retryable = false;
    let contextStatus;
    let agentNote;
    try {
      if (entry.source.kind === 'ramp') expense = await ramp.fetchExpense(entry.source);
      else expense = { ...expense, employeeReference: entry.ownerId ? auth.employeeReference(entry.ownerId) : '' };
      if (expense.nonExpense || !(expense.amountMinor > 0) || !supportedCurrency(expense.currency)) {
        report = { decision: 'escalate', reason: 'Verify the settlement amount, currency, or refund before deciding.' };
      } else {
        const { version, published } = await getPolicies();
        policyVersion = version;
        const [stored, context] = await Promise.all([
          storage.read(root + 'company/context.json'), lookupContext(entry, expense),
        ]);
        const company = [...normalizeCompany(stored), ...context.records];
        contextStatus = context.status;
        const evidence = [...company, ...(expense.receiptText ? [{
          id: 'expense-receipt', system: 'expense', title: 'Itemized receipt', text: expense.receiptText,
        }] : [])];
        const { employeeReference, rampUserId, receiptText, ...expenseSummary } = expense;
        const input = { reviewId: entry.reviewId, expense: expenseSummary, contextStatus };
        const raw = storage.mode === 'local' ? await run({ expense, published }) :
          await withExpenseWorkspace({ storage, root, published, evidence }, (mounts) => run(input, mounts));
        report = assessExpense(raw, expense, published, evidence);
        agentNote = { text: report.reason, recommendation: report.decision };
        const unavailable = Object.entries(contextStatus).filter(([, status]) => status === 'unavailable');
        if (unavailable.length) {
          const systems = unavailable.map(([system]) => system === 'hr' ? 'HR' : 'Finance').join(' and ');
          report = { ...report, decision: 'escalate', reason: systems + ' lookup failed. Retry or review manually.' };
          retryable = true;
        }
      }
    } catch (error) {
      console.error('Expense review failed', entry.id, error.name);
      report = { decision: 'escalate', reason: 'Expense lookup or research failed. Retry the review.' };
      retryable = true;
    }
    await serialize(async () => {
      if (entries[entry.id]?.reviewId !== entry.reviewId) return;
      if (policyVersion !== undefined && policyVersion !== getPolicyVersion()) {
        report = { ...report, decision: 'escalate', reason: 'Published policies changed. Retry with the current policy set.' };
        retryable = true;
      }
      let status = report.decision === 'decline' ? 'declined' : 'needs_review';
      let approved = { approvedMinor: 0, budgetBucket: null };
      let justification = { by: retryable || !report.category ? 'system' : 'agent', text: report.reason };
      const ownerId = ownerOf({ ...entry, expense });
      if (entry.source.kind === 'ramp' && !ownerId) {
        status = 'needs_review';
        justification = { by: 'system', text: 'No submitter account is linked to the Ramp user. A reviewer must check ownership before approving.' };
      } else if (report.decision === 'approve') {
        const allocation = resolveBudget(entries, budgets, expense.currency, report.eligibleMinor, report.budgetBucket);
        if (allocation) {
          approved = allocation;
          status = allocation.approvedMinor ? 'approved' : 'declined';
          if (!allocation.approvedMinor) {
            justification = { by: 'system', text: 'The expense qualified under policy, but the applicable budget is exhausted.' };
          } else if (allocation.approvedMinor < expense.amountMinor) {
            const limit = allocation.approvedMinor < report.eligibleMinor ? 'the available budget' : 'the policy-eligible portion';
            justification = { by: 'agent', text: report.reason + ' The approval is limited to ' + limit + '.' };
          }
        } else {
          report = { ...report, reason: 'Configure a budget in the expense currency before approving.' };
          justification = { by: 'system', text: report.reason };
          retryable = true;
        }
      }
      const completed = {
        ...entry, ...approved, expense, report, policyVersion, contextStatus, status, retryable, justification, agentNote,
        ownerId,
        reviewedAt: new Date().toISOString(),
      };
      delete completed.legacyReview;
      await save(completed);
    });
  }

  async function submit(id, source, expense, ownerId = null, legacyId = null) {
    return serialize(async () => {
      const legacy = legacyId && entries[legacyId];
      const existing = entries[id] ?? (legacy?.source?.kind === 'manual' && legacy.ownerId === ownerId ? legacy : null);
      if (existing) {
        // Legacy requests carried a client-supplied employee reference.
        const previous = existing === legacy ?
          { ...existing.expense, employeeReference: expense.employeeReference } : existing.expense;
        if (source.kind === 'manual' && JSON.stringify(expense) !== JSON.stringify(previous)) {
          reject(409, 'The idempotency key belongs to a different expense.');
        }
        if (existing.status === 'queued') schedule(existing);
        return { expense: existing, duplicate: true };
      }
      const entry = await save({
        id, source, expense, ownerId, reviewId: randomUUID(), status: 'queued', justification: queuedJustification,
        approvedMinor: 0, budgetBucket: null, submittedAt: new Date().toISOString(),
      });
      schedule(entry);
      return { expense: entry, duplicate: false };
    });
  }

  for (const entry of Object.values(entries)) if (entry.status === 'queued') schedule(entry);

  return {
    async saveCompany(records) {
      if (!Array.isArray(records)) reject(400, 'Provide a records array.');
      let company;
      try {
        company = normalizeCompany(records);
      } catch {
        reject(400, 'Invalid company records. Use unique IDs, titles, and text.');
      }
      await serialize(() => storage.write(root + 'company/context.json', company));
      return { count: company.length };
    },
    list: (user) => Object.values(entries).filter((entry) => canSee(entry, user))
      .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt)).map((entry) => view(entry, user)),
    get(id, user) {
      const entry = entries[id];
      return canSee(entry, user) ? view(entry, user) : null;
    },
    async submitManual(input, idempotencyKey, user) {
      if (idempotencyKey && !/^[\w-]{1,128}$/.test(idempotencyKey)) reject(400, 'Invalid idempotency key.');
      const legacyId = idempotencyKey ? expenseId(['manual', idempotencyKey]) : null;
      const result = await submit(idempotencyKey ? expenseId(['manual', user.id, idempotencyKey]) : expenseId([randomUUID()]),
        { kind: 'manual' }, manualExpense(input, auth.employeeReference(user.id)), user.id, legacyId);
      return { ...result, expense: view(result.expense, user) };
    },
    submitRamp(source) {
      return submit(expenseId(['ramp', source.businessId, source.resource, source.resourceId]),
        { ...source, kind: 'ramp' }, null);
    },
    async retry(id, reviewer) {
      return serialize(async () => {
        const entry = entries[id];
        if (!entry) reject(404, 'Expense not found.');
        if (entry.status !== 'needs_review' && entry.status !== 'queued') reject(409, 'This expense is already decided.');
        if (entry.status === 'queued' && jobs.has(entry.reviewId)) return view(entry, reviewer);
        const next = await save({ ...entry, reviewId: randomUUID(), status: 'queued', retryable: false, justification: queuedJustification });
        schedule(next);
        return view(next, reviewer);
      });
    },
    async decide(id, data, reviewer) {
      const note = inputText(data, 'note', 1500, true);
      if (!['approve', 'decline'].includes(data.decision)) reject(400, 'Choose approve or decline.');
      return serialize(async () => {
        const entry = entries[id];
        if (!entry) reject(404, 'Expense not found.');
        if (entry.status !== 'needs_review') reject(409, 'This expense is not awaiting review.');
        let approved = { approvedMinor: 0, budgetBucket: null };
        if (data.decision === 'approve') {
          if (entry.source.kind === 'ramp' && !ownerOf(entry)) reject(409, 'Link the Ramp user to a submitter before approving.');
          const expense = entry.expense;
          if (!expense || expense.nonExpense || !(expense.amountMinor > 0) || !supportedCurrency(expense.currency)) {
            reject(409, 'A positive expense amount and currency are required.');
          }
          const bucket = data.budgetBucket || entry.report?.budgetBucket || 'default';
          if (!bucketId(bucket)) reject(400, 'Invalid budget bucket.');
          const eligible = data.eligibleMinor ?? entry.report?.eligibleMinor ?? expense.amountMinor;
          if (!Number.isSafeInteger(eligible) || eligible < 1 || eligible > expense.amountMinor) {
            reject(400, 'Enter a positive eligible amount up to the expense total.');
          }
          approved = resolveBudget(entries, budgets, expense.currency, eligible, bucket);
          if (!approved?.approvedMinor) reject(409, 'No funds are available in that budget and currency.');
        }
        const next = await save({
          ...entry, ...approved, status: data.decision === 'approve' ? 'approved' : 'declined',
          justification: { by: 'reviewer', text: note + (data.decision === 'approve' &&
            approved.approvedMinor < entry.expense.amountMinor ? ' Only part of the submitted amount was approved.' : '') },
          resolution: { note, reviewerId: reviewer.id, reviewerName: reviewer.name, at: new Date().toISOString() }, retryable: false,
        });
        return view(next, reviewer);
      });
    },
  };
}
