import { randomUUID } from 'node:crypto';
import { openExpenseLedger, reviewHash } from './expense-ledger.js';
import { assessExpense, budgetConfig, bucketId, resolveBudget, supportedCurrency } from './expense-decision.js';
import { makeSandboxWorker } from './sandbox.js';
import { withExpenseWorkspace } from './expense-workspace.js';
import { makeContextConnectors, normalizeCompany } from './expense-context.js';
import { isReviewLessonTopic, makeReviewLessonPublisher, makeReviewMemory } from './review-memory.js';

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

function manualExpense(input) {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 || !supportedCurrency(input.currency)) {
    reject(400, 'Provide a positive integer amount in the currency’s minor unit and a valid currency.');
  }
  return {
    merchant: inputText(input, 'merchant', 160, true), currency: input.currency, amountMinor: input.amountMinor,
    memo: inputText(input, 'memo', 2000), receiptText: inputText(input, 'receiptText', 8000),
    department: inputText(input, 'department', 120),
    employeeReference: inputText(input, 'employeeReference', 160), categoryHint: '',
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
    citations: [],
  };
}

export async function makeExpenses({ storage, org, serialize, getPolicies, getPolicyVersion, ramp,
  createWorker = makeSandboxWorker, publishLessons = makeReviewLessonPublisher() }) {
  const root = 'orgs/' + org + '/';
  const budgets = budgetConfig(process.env.EXPENSE_BUDGETS_JSON, storage.mode);
  const lookupContext = makeContextConnectors();
  const { entries, save, reconcile } = await openExpenseLedger(storage, root);
  const recall = storage.mode === 'archil' ? await makeReviewMemory(process.env, fetch, () =>
    Object.values(entries).map((entry) => entry.resolution?.reusableLesson).filter((lesson) => lesson?.dataId)) : null;
  let queue = Promise.resolve();
  const jobs = new Set();
  let lessonQueue = Promise.resolve();
  const lessonJobs = new Set();
  const run = storage.mode === 'local' ? demoExpenseReview : await createWorker({
    kind: 'expense',
    entry: new URL('./expense-worker.js', import.meta.url),
    instructionsPath: new URL('./agent/expense-instructions.md', import.meta.url),
    extraEnv: { ...(process.env.YOU_API_KEY && { YOU_API_KEY: process.env.YOU_API_KEY }) },
  });

  const writeExpense = (task) => serialize(async () => {
    const recovered = await reconcile();
    if (recovered?.status === 'queued') schedule(recovered);
    return task();
  });

  function schedule(entry) {
    if (jobs.has(entry.reviewId)) return;
    jobs.add(entry.reviewId);
    queue = queue.then(() => processExpense(entry)).catch((error) => {
      console.error('Could not persist expense review', entry.id, error.name);
      jobs.delete(entry.reviewId);
    });
  }

  function reusableLesson(id, input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) reject(400, 'Provide a reusable lesson.');
    const topic = inputText(input, 'topic', 80, true).toLowerCase();
    if (!isReviewLessonTopic(topic)) reject(400, 'Choose a lesson topic.');
    return { lessonId: id, topics: [topic], appliesWhen: inputText(input, 'appliesWhen', 200, true),
      check: inputText(input, 'check', 500, true), datasetId: publishLessons?.datasetId ?? null };
  }

  function saveResolvedLesson(entry, lesson) {
    return save({ ...entry, resolution: { ...entry.resolution, reusableLesson: lesson } });
  }

  function scheduleLesson(entry) {
    const lesson = entry.resolution?.reusableLesson;
    if (!publishLessons || !lesson || lesson.dataId || (lesson.datasetId && lesson.datasetId !== publishLessons.datasetId) ||
        lessonJobs.has(entry.id)) return;
    lessonJobs.add(entry.id);
    lessonQueue = lessonQueue.then(async () => {
      const bound = lesson.datasetId ? lesson : { ...lesson, datasetId: publishLessons.datasetId };
      if (!lesson.datasetId) {
        await writeExpense(() => saveResolvedLesson(entries[entry.id], bound));
      }
      const dataId = await publishLessons.remember(bound);
      await writeExpense(() => saveResolvedLesson(entries[entry.id], { ...bound, dataId }));
    }).catch((error) => {
      console.warn('Reusable expense lesson will retry', error.name);
    }).finally(() => lessonJobs.delete(entry.id));
  }

  function recoverLessons() {
    for (const entry of Object.values(entries)) scheduleLesson(entry);
  }

  async function processExpense(entry) {
    let expense = entry.expense;
    let report;
    let policyVersion;
    let retryable = false;
    let contextStatus;
    try {
      if (entry.source.kind === 'ramp') expense = await ramp.fetchExpense(entry.source);
      if (expense.nonExpense || !(expense.amountMinor > 0) || !supportedCurrency(expense.currency)) {
        report = { decision: 'escalate', reason: 'Verify the settlement amount, currency, or refund before deciding.' };
      } else {
        const { version, published } = await getPolicies();
        policyVersion = version;
        const [stored, context, researchHints] = await Promise.all([
          storage.read(root + 'company/context.json'), lookupContext(entry, expense), recall?.(expense),
        ]);
        const company = [...normalizeCompany(stored), ...context.records];
        contextStatus = context.status;
        const evidence = [...company, ...(expense.receiptText ? [{
          id: 'expense-receipt', system: 'expense', title: 'Itemized receipt', text: expense.receiptText,
        }] : [])];
        const { employeeReference, receiptText, ...expenseSummary } = expense;
        const input = { reviewId: entry.reviewId, expense: expenseSummary, contextStatus,
          ...(researchHints?.length && { researchHints }) };
        const raw = storage.mode === 'local' ? await run({ expense, published }) :
          await withExpenseWorkspace({ storage, root, published, evidence }, (mounts) => run(input, mounts));
        // A submitter's department hint alone cannot rule out a published restriction.
        report = assessExpense(raw, expense, published, evidence, entry.source.kind === 'ramp' ? expense.department : undefined);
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
    const commit = async () => {
      if (entries[entry.id]?.reviewId !== entry.reviewId || entries[entry.id].status !== 'queued') return;
      if (policyVersion !== undefined && policyVersion !== getPolicyVersion()) {
        report = { ...report, decision: 'escalate', reason: 'Published policies changed. Retry with the current policy set.' };
        retryable = true;
      }
      let status = report.decision === 'decline' ? 'declined' : 'needs_review';
      let approved = { approvedMinor: 0, budgetBucket: null };
      if (report.decision === 'approve') {
        const allocation = resolveBudget(entries, budgets, expense.currency, report.eligibleMinor, report.budgetBucket);
        if (allocation) {
          approved = allocation;
          status = allocation.approvedMinor ? 'approved' : 'declined';
        } else {
          report = { ...report, reason: 'Configure a budget in the expense currency before approving.' };
          retryable = true;
        }
      }
      await save({
        ...entry, ...approved, expense, report, policyVersion, contextStatus, status, retryable,
        reviewedAt: new Date().toISOString(),
      });
    };
    // Retain this job and its result during backoff. Unrelated jobs may still finish.
    async function persist(wait) {
      try {
        await writeExpense(commit);
        jobs.delete(entry.reviewId);
      } catch (error) {
        console.error('Retrying expense review write', entry.id, error.name);
        setTimeout(() => persist(Math.min(wait * 2, 30_000)), wait).unref();
      }
    }
    await persist(250);
  }

  async function submit(id, source, expense) {
    return writeExpense(async () => {
      const existing = entries[id];
      if (existing) {
        if (source.kind === 'manual' && JSON.stringify(expense) !== JSON.stringify(existing.expense)) {
          reject(409, 'The idempotency key belongs to a different expense.');
        }
        if (existing.status === 'queued') schedule(existing);
        return { expense: existing, duplicate: true };
      }
      const entry = await save({
        id, source, expense, reviewId: randomUUID(), status: 'queued',
        approvedMinor: 0, budgetBucket: null, submittedAt: new Date().toISOString(),
      });
      schedule(entry);
      return { expense: entry, duplicate: false };
    });
  }

  for (const entry of Object.values(entries)) if (entry.status === 'queued') schedule(entry);
  if (publishLessons) {
    recoverLessons();
    setInterval(recoverLessons, 30_000).unref();
  }

  return {
    lessonPublishingEnabled: Boolean(publishLessons),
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
    list: () => Object.values(entries).sort((a, b) => b.submittedAt.localeCompare(a.submittedAt)),
    get: (id) => entries[id] ?? null,
    getReimbursement: (resourceId) => entries[reviewHash(['reimbursement', resourceId])] ?? null,
    submitReimbursement(resourceId, expense) {
      return submit(reviewHash(['reimbursement', resourceId]), { kind: 'reimbursement', resourceId }, expense);
    },
    submitManual(input, idempotencyKey) {
      if (idempotencyKey && !/^[\w-]{1,128}$/.test(idempotencyKey)) reject(400, 'Invalid idempotency key.');
      return submit(idempotencyKey ? reviewHash(['manual', idempotencyKey]) : reviewHash([randomUUID()]),
        { kind: 'manual' }, manualExpense(input));
    },
    submitRamp(source) {
      return submit(reviewHash(['ramp', source.businessId, source.resource, source.resourceId]),
        { ...source, kind: 'ramp' }, null);
    },
    async retry(id) {
      return writeExpense(async () => {
        const entry = entries[id];
        if (!entry) reject(404, 'Expense not found.');
        if (entry.status !== 'needs_review' && entry.status !== 'queued') reject(409, 'This expense is already decided.');
        if (entry.status === 'queued' && jobs.has(entry.reviewId)) return entry;
        const next = await save({ ...entry, reviewId: randomUUID(), status: 'queued', retryable: false });
        schedule(next);
        return next;
      });
    },
    async decide(id, data) {
      const note = inputText(data, 'note', 1500, true);
      const lesson = Object.hasOwn(data, 'reusableLesson') ? reusableLesson(id, data.reusableLesson) : null;
      if (!['approve', 'decline'].includes(data.decision)) reject(400, 'Choose approve or decline.');
      const decided = await writeExpense(async () => {
        const entry = entries[id];
        if (!entry) reject(404, 'Expense not found.');
        if (entry.status !== 'needs_review') reject(409, 'This expense is not awaiting review.');
        let approved = { approvedMinor: 0, budgetBucket: null };
        if (data.decision === 'approve') {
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
        return save({
          ...entry, ...approved, status: data.decision === 'approve' ? 'approved' : 'declined',
          resolution: { note, at: new Date().toISOString(), ...(lesson && { reusableLesson: lesson }) }, retryable: false,
        });
      });
      scheduleLesson(decided);
      return decided;
    },
    async saveLesson(id, input) {
      const lesson = reusableLesson(id, input);
      const recorded = await writeExpense(() => {
        const entry = entries[id];
        if (!entry) reject(404, 'Expense not found.');
        if (!entry.resolution || !['approved', 'declined'].includes(entry.status)) {
          reject(409, 'Resolve this expense by hand before saving a lesson.');
        }
        const existing = entry.resolution.reusableLesson;
        if (existing) {
          if (existing.topics[0] !== lesson.topics[0] || existing.appliesWhen !== lesson.appliesWhen || existing.check !== lesson.check) {
            reject(409, 'A reusable lesson is already saved for this expense.');
          }
          return entry;
        }
        return saveResolvedLesson(entry, lesson);
      });
      scheduleLesson(recorded);
      return recorded;
    },
  };
}
