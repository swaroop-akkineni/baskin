import { activeUser } from './session.js';
import { mountReceipt } from './receipt.js';

const $ = (id) => document.getElementById(id);
const user = await activeUser;
const reviewer = user?.role === 'reviewer';
const base = '/api/expense-reviews';
let entries = [];
let selectedId = null;
let submittedId = null;
let submitKey;
let busy = false;
let receiptFile = null;
let checkingReceipt = false;
const labels = { queued: 'Reviewing', needs_review: 'Needs review', approved: 'Approved', declined: 'Declined' };
const submittedDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

function el(tag, text = '', className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function notice(message = '', error = false) {
  $('notice').textContent = message;
  $('notice').hidden = !message;
  $('notice').classList.toggle('is-error', error);
}

async function request(path, method = 'GET', body, key) {
  const multipart = body instanceof FormData;
  const response = await fetch(base + path, {
    method,
    ...(body && { body: multipart ? body : JSON.stringify(body), headers: {
      ...(!multipart && { 'Content-Type': 'application/json' }), ...(key && { 'Idempotency-Key': key }),
    } }),
  });
  const payload = await response.json();
  if (response.status === 401) location.replace('/login');
  if (!response.ok) throw new Error(payload.message);
  return payload;
}

const format = (currency) => new Intl.NumberFormat(undefined, { style: 'currency', currency });
const precision = (currency) => format(currency).resolvedOptions().maximumFractionDigits;
const money = (amount, currency) => typeof amount === 'number' && currency ?
  format(currency).format(amount / (10 ** precision(currency))) : 'Unavailable';

function minorUnits(amount, currency) {
  const match = amount.match(/^(\d*)(?:\.(\d+))?$/);
  const places = precision(currency);
  const minor = match && Number(match[1] + (match[2] || '').padEnd(places, '0'));
  if (!match || (match[2]?.length || 0) > places || !Number.isSafeInteger(minor) || minor <= 0) {
    throw new Error('Enter a valid amount for ' + currency + '.');
  }
  return minor;
}

function status(entry) {
  if (entry.status === 'approved' && entry.approvedMinor < entry.expense.amountMinor) return 'Partially approved';
  return labels[entry.status];
}

function badge(entry) {
  const label = el('span', status(entry), 'expense-status');
  label.dataset.state = entry.status;
  return label;
}

function list() {
  const inbox = $('expense-list');
  inbox.replaceChildren();
  const filter = $('expense-status').value;
  const visible = entries.filter(({ status }) => filter === 'all' || filter === status ||
    (filter === 'pending' && ['queued', 'needs_review'].includes(status)));
  $('expense-table').hidden = !visible.length;
  $('expense-empty').hidden = !!visible.length;
  $('expense-empty').textContent = entries.length ? 'No expenses match this status.' : 'Your submitted expenses will appear here.';
  for (const entry of visible) {
    const row = el('tr');
    const identity = el('th');
    identity.scope = 'row';
    const open = el('button', entry.expense?.merchant || 'Ramp expense', 'text-button expense-category');
    open.type = 'button';
    if (entry.id === selectedId) open.setAttribute('aria-current', 'true');
    open.addEventListener('click', () => selectExpense(entry));
    identity.append(open);
    if (reviewer) identity.append(el('span', entry.submittedBy || 'Unlinked submitter', 'expense-owner'));
    const amount = el('td', money(entry.expense?.amountMinor, entry.expense?.currency), 'expense-amount');
    const date = el('td');
    const time = el('time', submittedDate.format(new Date(entry.submittedAt)));
    time.dateTime = entry.submittedAt;
    date.append(time);
    const state = el('td');
    state.append(badge(entry));
    row.append(identity, amount, date, state);
    inbox.append(row);
  }
}

function selectExpense(entry) {
  selectedId = entry.id;
  notice();
  list();
  detail(entry);
  $('detail-heading').focus();
}

function section(container, label) {
  const group = el('div', '', 'expense-section');
  group.append(el('h3', label));
  container.append(group);
  return group;
}

function detail(entry) {
  const panel = $('detail');
  panel.hidden = !entry;
  panel.replaceChildren();
  if (!entry) return;
  const heading = el('div', '', 'section-heading');
  const title = el('h2', entry.expense?.merchant || 'Ramp expense');
  title.id = 'detail-heading';
  title.tabIndex = -1;
  heading.append(title, badge(entry));
  panel.append(heading);
  const summary = el('div', '', 'expense-summary');
  const submitted = el('div', 'Submitted', 'muted');
  submitted.append(el('strong', money(entry.expense?.amountMinor, entry.expense?.currency)));
  const approved = el('div', 'Approved', 'muted');
  approved.append(el('strong', entry.status === 'approved' ? money(entry.approvedMinor, entry.expense.currency) : '—'));
  summary.append(submitted, approved);
  panel.append(summary, el('p', entry.source.kind === 'ramp' ? 'Source: Ramp' : 'Source: Manual submission', 'muted'));
  if (reviewer) panel.append(el('p', entry.submittedBy || 'Unlinked submitter', 'muted'));
  for (const value of [entry.expense?.department, entry.expense?.memo]) {
    if (value) panel.append(el('p', value, 'pre'));
  }
  if (entry.receipt || entry.expense?.receiptText) {
    const receipt = el('details');
    receipt.append(el('summary', entry.receipt ? 'View receipt' : 'Receipt details'));
    if (entry.receipt) {
      const preview = el('img', '', 'saved-receipt');
      preview.alt = 'Uploaded receipt';
      receipt.addEventListener('toggle', () => {
        if (receipt.open && !preview.hasAttribute('src')) preview.src = base + '/' + entry.id + '/receipt';
      });
      receipt.append(preview);
    }
    if (entry.expense?.receiptText) receipt.append(el('p', entry.expense.receiptText, 'pre'));
    panel.append(receipt);
  }
  const report = entry.report;
  const agentNote = entry.agentNote || (report?.reason && report.category ? { text: report.reason } : null);
  if (entry.justification && (!agentNote || entry.justification.text !== agentNote.text)) {
    const labels = { system: 'Review status', agent: 'Agent justification', reviewer: 'Reviewer justification' };
    section(panel, labels[entry.justification.by])
      .append(el('p', entry.justification.text, 'expense-line expense-reason'));
  }
  if (reviewer && entry.reviewMemoryEnabled) renderReviewQuestion(panel, entry);
  if (entry.status === 'queued') return;
  if (report) {
    const review = section(panel, agentNote ? 'Agent note' : 'Review findings');
    if (agentNote) review.append(el('p', agentNote.text, 'expense-line expense-reason'));
    if (report.category) review.append(el('p', report.category, 'expense-line muted'));
    if (report.tags?.length) {
      const tags = el('div', '', 'tags');
      for (const tag of report.tags) tags.append(el('span', tag, 'pill'));
      review.append(tags);
    }
    if (report.policies?.length || report.citations?.length) review.append(el('h3', 'Evidence', 'expense-line'));
    for (const policy of report.policies || []) {
      review.append(el('blockquote', policy.title + ': “' + policy.quote + '”'));
    }
    for (const citation of report.citations || []) {
      const quote = el('blockquote', '“' + citation.quote + '” ');
      if (citation.url && /^https?:\/\//.test(citation.url)) {
        const link = el('a', citation.title);
        link.href = citation.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        quote.append(link);
      } else {
        quote.append(document.createTextNode(citation.title));
      }
      review.append(quote);
    }
  }
  const connected = Object.entries(entry.contextStatus || {}).filter(([, state]) => state !== 'not_configured');
  if (connected.length) {
    const context = section(panel, 'Connected systems');
    const states = {
      available: 'Records found', no_match: 'No matching records',
      missing_reference: 'Employee reference missing', unavailable: 'Lookup failed',
    };
    for (const [system, state] of connected) {
      context.append(el('p', (system === 'hr' ? 'HR' : 'Finance') + ' · ' + states[state], 'pre'));
    }
  }
  if (entry.budgetBucket) {
    const budget = section(panel, 'Budget');
    budget.append(el('p', 'Remaining after this decision: ' +
      money(entry.budgetRemainingMinor, entry.expense.currency), 'pre'));
    if (entry.status === 'declined') budget.append(el('p', 'No budget was available.', 'muted'));
  }
  if (entry.resolution) {
    section(panel, 'Human decision').append(el('p', entry.resolution.reviewerName || 'Reviewer', 'pre'));
  }
  if (reviewer && entry.status === 'needs_review') renderResolution(panel, entry);
}

function renderReviewQuestion(panel, entry) {
  const group = section(panel, 'Past review decisions');
  const form = el('form', '', 'expense-line');
  const label = el('label', 'Question about past reviews');
  label.htmlFor = 'review-question';
  const question = el('textarea');
  question.id = 'review-question';
  question.rows = 2;
  question.required = true;
  question.maxLength = 500;
  const ask = el('button', 'Ask', 'quiet');
  ask.type = 'submit';
  const result = el('div', '', 'expense-line');
  result.setAttribute('role', 'status');
  form.append(label, question, ask);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!question.value.trim() || ask.disabled) return;
    ask.disabled = true;
    result.textContent = 'Checking past decisions…';
    try {
      const { decisions } = await request('/' + entry.id + '/question', 'POST', { question: question.value.trim() });
      if (!decisions.length) {
        result.textContent = 'No matching past decisions.';
        return;
      }
      const matches = el('ul');
      for (const { outcome, topics } of decisions) {
        matches.append(el('li', `${outcome[0].toUpperCase()}${outcome.slice(1)} · ${topics.join(', ')}`));
      }
      result.replaceChildren(matches);
    } catch (error) {
      result.textContent = error.message;
    } finally {
      ask.disabled = false;
    }
  });
  group.append(form, result);
}

function renderResolution(panel, entry) {
  const group = section(panel, 'Human review');
  const form = el('form', '', 'expense-line');
  const label = el('label', 'Decision note');
  label.htmlFor = 'decision-note';
  const note = el('textarea');
  note.id = 'decision-note';
  note.rows = 2;
  note.required = true;
  note.maxLength = 1500;
  const actions = el('div', '', 'editor-actions');
  for (const [value, text] of [['approve', 'Approve within budget'], ['decline', 'Decline']]) {
    const button = el('button', text, value === 'approve' ? 'primary' : 'quiet');
    button.type = 'submit';
    button.value = value;
    if (value === 'approve' && (!(entry.expense?.amountMinor > 0) || entry.expense.nonExpense)) button.disabled = true;
    actions.append(button);
  }
  const retry = el('button', 'Retry agent review', 'quiet');
  retry.type = 'button';
  retry.addEventListener('click', () => mutate(entry, 'retry', {}));
  actions.append(retry);
  form.append(label, note, actions);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (event.submitter) mutate(entry, 'decision', { decision: event.submitter.value, note: note.value });
  });
  group.append(form);
}

async function mutate(entry, action, data) {
  if (busy) return;
  busy = true;
  try {
    const next = await request('/' + entry.id + '/' + action, 'POST', data);
    entries = entries.map((item) => item.id === next.id ? next : item);
    list();
    if (selectedId === next.id) detail(next);
    notice(action === 'retry' ? 'Review queued.' : 'Decision saved.');
  } catch (error) {
    notice(error.message, true);
  } finally {
    busy = false;
  }
}

$('new-expense').addEventListener('click', () => {
  submittedId = null;
  notice();
  $('confirmation').hidden = true;
  $('expense-form').hidden = false;
  receiptUpload.clear();
  delete $('currency').dataset.edited;
  $('choose-file').focus();
});
$('view-submission').addEventListener('click', () => {
  const entry = entries.find(({ id }) => id === submittedId);
  if (entry) selectExpense(entry);
});

function submissionError(message) {
  $('submission-error').textContent = message;
  $('submission-error').hidden = !message;
}

const extractionButton = $('extract-receipt');
const extractionStatus = $('extraction-status');
let extraction;

function extractionMessage(message) {
  extractionStatus.textContent = message;
  extractionStatus.hidden = !message;
}

extractionButton.addEventListener('click', async () => {
  if (!receiptFile || busy || extraction) return;
  const controller = new AbortController();
  extraction = controller;
  extractionButton.disabled = true;
  $('submit').disabled = true;
  extractionMessage('Reading receipt…');
  const form = new FormData();
  form.append('receipt', receiptFile);
  const currencyBefore = $('currency').value;
  try {
    const response = await fetch('/api/expense-reviews/extract-receipt', {
      method: 'POST', body: form, signal: controller.signal,
    });
    const details = await response.json();
    if (!response.ok) throw new Error(details.message);
    if (controller.signal.aborted || busy) return;

    const currency = $('currency');
    const amount = $('amount');
    if (details.currency && !amount.value && currency.value === currencyBefore && !currency.dataset.edited) {
      currency.value = details.currency;
    }
    let filled = false;
    for (const [id, value] of [
      ['merchant', details.merchant],
      ['amount', details.amount_cents && (!details.currency || details.currency === currency.value.toUpperCase())
        ? String(details.amount_cents / 100)
        : null],
      ['receipt-text', details.receipt_text],
    ]) {
      const field = $(id);
      if (value && !field.value.trim()) {
        field.value = value;
        filled = true;
      }
    }
    if (filled) submitKey = undefined;
    extractionMessage(filled ? 'Check the autofilled details before submitting.' : 'No empty fields could be autofilled. Check the receipt and enter any missing details.');
  } catch (error) {
    if (!controller.signal.aborted) extractionMessage(error.message || 'Autofill failed. Enter the details manually.');
  } finally {
    if (extraction === controller) {
      extraction = undefined;
      extractionButton.disabled = false;
      $('submit').disabled = busy || checkingReceipt;
    }
  }
});
$('currency').addEventListener('input', (event) => { event.currentTarget.dataset.edited = 'true'; });

const receiptUpload = mountReceipt({
  onChange(file) {
    extraction?.abort();
    extraction = undefined;
    extractionButton.disabled = false;
    extractionMessage('');
    receiptFile = file;
    if (!busy) submitKey = undefined;
  },
  onError: submissionError,
  onChecking(value) {
    checkingReceipt = value;
    $('submit').disabled = checkingReceipt || busy || !!extraction;
  },
});

$('expense-form').addEventListener('input', () => { if (!busy) submitKey = undefined; });
$('expense-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy || checkingReceipt || extraction) return;
  busy = true;
  notice();
  submissionError('');
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  receiptUpload.setDisabled(true);
  try {
    if (!receiptFile && !data.receiptText.trim()) {
      $('choose-file').focus();
      throw new Error('Attach a receipt or enter the itemized receipt text.');
    }
    data.currency = data.currency.toUpperCase();
    data.amountMinor = minorUnits(data.amount.trim(), data.currency);
    delete data.amount;
    submitKey ??= crypto.randomUUID();
    let body = data;
    if (receiptFile) {
      body = new FormData();
      for (const [name, value] of Object.entries(data)) body.append(name, String(value));
      body.append('receipt', receiptFile);
    }
    const { expense } = await request('', 'POST', body, submitKey);
    form.reset();
    submitKey = undefined;
    entries = [expense, ...entries.filter((item) => item.id !== expense.id)];
    submittedId = expense.id;
    selectedId = null;
    list();
    detail(null);
    $('confirmation-merchant').textContent = expense.expense.merchant;
    $('confirmation-amount').textContent = money(expense.expense.amountMinor, expense.expense.currency);
    $('confirmation-category').textContent = data.categoryHint[0].toUpperCase() + data.categoryHint.slice(1);
    $('confirmation-id').textContent = expense.id;
    form.hidden = true;
    $('confirmation').hidden = false;
    $('confirmation-heading').focus();
  } catch (error) {
    submissionError(error.message);
  } finally {
    busy = false;
    receiptUpload.setDisabled(false);
  }
});

async function refresh() {
  if (!busy) {
    try {
      const next = await request('');
      if (!busy) {
        const before = entries.find(({ id }) => id === selectedId);
        const after = next.expenses.find(({ id }) => id === selectedId);
        if (JSON.stringify(entries) !== JSON.stringify(next.expenses)) {
          entries = next.expenses;
          list();
          if (JSON.stringify(before) !== JSON.stringify(after)) detail(after);
        } else if ($('expense-empty').textContent === 'Loading expenses…') list();
        $('mode').textContent = next.mode === 'local' ? 'Local demo' : 'Archil workspace';
      }
    } catch (error) {
      notice(error.message, true);
    }
  }
  setTimeout(refresh, 2000);
}
$('expense-status').addEventListener('change', list);
if (user) {
  $('intake').hidden = reviewer;
  $('history-link').hidden = reviewer;
  $('expense-heading').textContent = reviewer ? 'Expense reviews' : 'Submit an expense';
  $('expenses-link').textContent = reviewer ? 'Expense reviews' : 'Reimbursements';
  $('expense-description').textContent = reviewer ?
    'Filter submissions by status and open an expense to see its decision and evidence.' :
    'Upload a receipt, enter the amount, and choose a category.';
  $('inbox-heading').textContent = reviewer ? 'Expense inbox' : 'Your expenses';
  detail(null);
  void refresh();
}
