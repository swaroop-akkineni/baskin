const labels = { queued: 'Reviewing', needs_review: 'Needs human review', approved: 'Approved', declined: 'Declined' };

function el(tag, text = '', className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

const format = (currency) => new Intl.NumberFormat(undefined, { style: 'currency', currency });
const precision = (currency) => format(currency).resolvedOptions().maximumFractionDigits;
const money = (amount, currency) => typeof amount === 'number' && currency ?
  format(currency).format(amount / (10 ** precision(currency))) : 'Unavailable';

function status(entry) {
  if (entry.status === 'approved' && entry.approvedMinor < entry.expense.amountMinor) return 'Partially approved';
  return labels[entry.status];
}

function badge(entry) {
  const label = el('span', status(entry), 'expense-status');
  label.dataset.state = entry.status;
  return label;
}

function title(entry) {
  return entry.expense?.merchant || (entry.source.kind === 'ramp' ? 'Ramp expense' : 'Reimbursement');
}

function section(container, label) {
  const group = el('div', '', 'expense-section');
  group.append(el('h3', label));
  container.append(group);
  return group;
}

function detail(panel, entry, mutate) {
  panel.replaceChildren();
  const heading = el('div', '', 'field-heading');
  heading.append(el('h2', title(entry)), badge(entry));
  panel.append(heading);
  const summary = el('div', '', 'expense-summary');
  const submitted = el('div', 'Submitted', 'history-message');
  submitted.append(el('strong', money(entry.expense?.amountMinor, entry.expense?.currency)));
  const approved = el('div', 'Approved', 'history-message');
  approved.append(el('strong', entry.status === 'approved' ? money(entry.approvedMinor, entry.expense.currency) : '—'));
  summary.append(submitted, approved);
  const source = { ramp: 'Ramp', reimbursement: 'Reimbursement form', manual: 'Manual submission' };
  panel.append(summary, el('p', 'Source: ' + (source[entry.source.kind] ?? 'Other'), 'history-message'));
  for (const value of [entry.expense?.department, entry.expense?.memo]) {
    if (value) panel.append(el('p', value, 'pre'));
  }
  if (entry.expense?.receiptText) {
    const receipt = el('details');
    receipt.append(el('summary', 'Receipt details'), el('p', entry.expense.receiptText, 'pre'));
    panel.append(receipt);
  }
  const report = entry.report;
  if (entry.status === 'queued') {
    panel.append(el('p', 'Checking published policies and available evidence…', 'history-message'));
    return;
  }
  if (report) {
    const review = section(panel, report.category || 'Review findings');
    if (report.tags?.length) {
      const tags = el('div', '', 'tags');
      for (const tag of report.tags) tags.append(el('span', tag, 'expense-status'));
      review.append(tags);
    }
    review.append(el('p', report.reason, 'pre'));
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
    if (entry.status === 'declined') budget.append(el('p', 'No budget was available.', 'history-message'));
  }
  if (entry.resolution) {
    section(panel, 'Human decision').append(el('p', entry.resolution.note, 'pre'));
  }
  if (entry.status === 'needs_review') renderResolution(panel, entry, mutate);
}

function renderResolution(panel, entry, mutate) {
  const group = section(panel, 'Human review');
  const form = el('form', '', 'receipt-input');
  const label = el('label', 'Decision note');
  label.htmlFor = 'decision-note';
  const note = el('textarea');
  note.id = 'decision-note';
  note.rows = 2;
  note.required = true;
  note.maxLength = 1500;
  const fields = el('fieldset');
  const actions = el('div', '', 'confirmation-actions');
  for (const [value, text] of [['approve', 'Approve within budget'], ['decline', 'Decline']]) {
    const button = el('button', text, value === 'approve' ? 'primary' : 'secondary');
    button.type = 'submit';
    button.value = value;
    if (value === 'approve' && (!(entry.expense?.amountMinor > 0) || entry.expense.nonExpense)) button.disabled = true;
    actions.append(button);
  }
  const retry = el('button', 'Retry agent review', 'secondary');
  retry.type = 'button';
  retry.addEventListener('click', () => mutate(fields, 'retry', {}));
  actions.append(retry);
  fields.append(label, note, actions);
  form.append(fields);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (event.submitter) mutate(fields, 'decision', { decision: event.submitter.value, note: note.value });
  });
  group.append(form);
}

export function startReviewPanel(onChange) {
  const panel = document.getElementById('review-detail');
  const content = document.getElementById('review-content');
  const message = document.getElementById('review-message');
  let timer;
  let selection = 0;

  function open() {
    const version = ++selection;
    clearTimeout(timer);
    const id = /^#review-([a-f0-9]{32})$/.exec(location.hash)?.[1];
    panel.hidden = !id;
    if (!id) return;
    panel.id = 'review-' + id;
    panel.focus();
    message.textContent = 'Loading review…';
    content.replaceChildren();
    const path = '/api/expense-reviews/' + id;

    async function load() {
      try {
        const response = await fetch(path);
        if (!response.ok) throw new Error(response.status === 404 ? 'This review could not be found.' : 'Could not load review.');
        const entry = await response.json();
        if (version !== selection) return;
        message.textContent = '';
        show(entry);
      } catch (error) {
        if (version !== selection) return;
        message.textContent = error.message;
        const retry = el('button', 'Try again', 'text-button');
        retry.type = 'button';
        retry.addEventListener('click', open);
        content.replaceChildren(retry);
      }
    }

    function show(entry) {
      detail(content, entry, mutate);
      if (entry.status === 'queued') timer = setTimeout(load, 2000);
    }

    async function mutate(fields, action, data) {
      if (fields.disabled) return;
      fields.disabled = true;
      try {
        const response = await fetch(path + '/' + action, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
        });
        const entry = await response.json();
        if (!response.ok) throw new Error(entry.message || 'Could not update review.');
        onChange();
        if (version !== selection) return;
        show(entry);
        message.textContent = action === 'retry' ? 'Review queued.' : 'Decision saved.';
      } catch (error) {
        if (version === selection) message.textContent = error.message;
      } finally {
        fields.disabled = false;
      }
    }

    void load();
  }

  const url = new URL(location.href);
  const bookmarked = url.searchParams.get('review');
  if (bookmarked && /^[a-f0-9]{32}$/.test(bookmarked)) {
    url.searchParams.delete('review');
    url.hash = 'review-' + bookmarked;
    history.replaceState(null, '', url);
  }
  window.addEventListener('hashchange', open);
  open();
}
