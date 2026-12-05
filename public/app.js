const $ = (id) => document.getElementById(id);
const base = '/api/policies';
let selected = null;
let policies = [];
let busy = false;
let refreshToken = 0;
let announceTimer;
const labels = { queued: 'Checking', questions: 'Needs answers', needs_edit: 'Needs edits', ready: 'Ready', failed: 'Review failed', stale: 'Review outdated' };

function el(tag, content, className) {
  const node = document.createElement(tag);
  node.textContent = content;
  if (className) node.className = className;
  return node;
}

async function api(path = '', method = 'GET', data) {
  const res = await fetch(base + path, {
    method,
    ...(data && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
  });
  const body = await res.json();
  if (res.status === 401) location.replace('/login');
  if (!res.ok) throw new Error(body.message);
  return body;
}

function notice(text, error = false) {
  clearTimeout(announceTimer);
  $('notice').textContent = text;
  $('notice').hidden = !text;
  $('notice').classList.toggle('is-error', error);
  if (text) announceTimer = setTimeout(() => { $('notice').hidden = true; }, 6500);
}

function stateOf(policy) {
  if (policy.archived) return 'Archived';
  return policy.publishedId && policy.draftId === policy.publishedId ? 'Published' : 'Draft';
}

function list() {
  $('policy-list').replaceChildren();
  $('archived').replaceChildren();
  const filter = $('policy-status').value;
  const visible = policies.filter((policy) => filter === 'all' || (!policy.archived &&
    (filter === 'open' ? policy.draftId !== policy.publishedId : !!policy.publishedId)));
  $('archive-list').hidden = !visible.some((policy) => policy.archived);
  if (!visible.some((policy) => !policy.archived)) {
    $('policy-list').append(el('p', policies.length ? 'No policies match this filter.' : 'No policies yet.', 'muted'));
  }
  for (const policy of visible.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    const row = $('policy-row').content.firstElementChild.cloneNode(true);
    row.querySelector('.policy-title').textContent = policy.title;
    row.querySelector('.pill').textContent = stateOf(policy);
    row.setAttribute('aria-current', String(selected?.id === policy.id));
    row.addEventListener('click', () => select(policy.id));
    $(policy.archived ? 'archived' : 'policy-list').append(row);
  }
}

function button(title, handler) {
  const node = el('button', title, 'primary');
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}

function dirty() {
  return $('title').value !== (selected?.draft?.title ?? '') ||
    $('policy-text').value !== (selected?.draft?.text ?? '');
}

function renderReview() {
  const content = $('review-content');
  content.replaceChildren();
  const status = $('review-status');
  status.hidden = !selected || selected.archived;
  if (!selected || selected.archived) {
    content.append(el('p', selected ? 'This policy is archived.' : 'Save a draft to check it against published policies.', 'muted'));
    return;
  }
  const state = selected.stale ? 'stale' : selected.status;
  status.textContent = labels[state];
  status.dataset.state = state;

  if (state === 'queued') {
    content.append(el('p', 'Checking this draft against published policies…', 'muted'));
    return;
  }
  if (state === 'stale' || state === 'failed') {
    content.append(el('p', state === 'stale' ? 'Published policies changed since this draft was reviewed.' : selected.review?.error || 'This review failed.', 'finding muted'));
    content.append(button('Revalidate draft', () => action('revalidate', {}, 'Review queued.')));
    return;
  }
  const { rules, findings } = selected.review;
  if (rules.length) {
    const section = el('div', '', 'rules');
    section.append(el('h3', 'Extracted rules'));
    const ul = el('ul', '');
    for (const rule of rules) {
      const cap = rule.capCents === null ? '' : ' up to ' + new Intl.NumberFormat(undefined, {
        style: 'currency', currency: rule.currency,
      }).format(rule.capCents / 100);
      ul.append(el('li', (rule.effect === 'allow' ? 'Allow ' : 'Deny ') + rule.category +
        ' for ' + rule.audience + cap + (rule.evidence ? '. Evidence: ' + rule.evidence : '') +
        (rule.budgetBucket ? '. Budget: ' + rule.budgetBucket : '')));
    }
    section.append(ul);
    content.append(section);
  }
  if (state === 'ready') {
    if (selected.draftId === selected.publishedId) {
      content.append(el('p', 'This revision is published.', 'muted'));
    } else {
      const publish = button('Publish revision', () => action('publish', {}, 'Policy published.'));
      publish.id = 'publish';
      publish.disabled = dirty();
      content.append(publish);
    }
    return;
  }
  const form = document.createElement('form');
  const needsEdit = state === 'needs_edit';
  if (needsEdit) content.append(el('p', 'Some issues remain after your answers. Edit the policy text and save it again.', 'muted'));
  const inputs = findings.map((finding, index) => {
    const block = el('div', '', 'finding');
    block.append(el('h3', finding.question), el('p', finding.example, 'example'),
      el('blockquote', 'Draft: “' + finding.draftQuote + '”'));
    if (finding.related) block.append(el('blockquote', 'Published: “' + finding.related.quote + '”'));
    if (needsEdit) {
      content.append(block);
      return null;
    }
    const input = document.createElement('textarea');
    input.id = 'answer-' + index;
    input.required = true;
    input.maxLength = 1500;
    input.rows = 2;
    const label = el('label', 'Your answer');
    label.htmlFor = input.id;
    block.append(label, input);
    form.append(block);
    return input;
  });
  if (needsEdit) return;
  const submit = el('button', 'Submit answers & publish', 'primary');
  submit.id = 'answer-submit';
  submit.disabled = dirty();
  form.append(submit);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    action('answer', { title: $('title').value, text: $('policy-text').value,
      reviewId: selected.reviewId, answers: inputs.map((input) => input.value) }, 'Answers saved. Publishing if validation clears.');
  });
  content.append(form);
}

function renderPublished() {
  $('published').hidden = !selected?.published;
  $('published-text').textContent = selected?.published ?
    [selected.published.text, ...selected.published.answers.map(({ question, answer }) => question + '\n' + answer)].join('\n\n') : '';
}

function renderEditor() {
  $('editor-heading').textContent = selected ? 'Policy editor' : 'New policy';
  $('title').value = selected?.draft?.title || '';
  $('policy-text').value = selected?.draft?.text || '';
  const archived = !!selected?.archived;
  $('title').readOnly = archived;
  $('policy-text').readOnly = archived;
  $('save').hidden = archived;
  $('archive').hidden = !selected || archived;
  $('delete-policy').hidden = !selected;
  $('status').hidden = !selected;
  $('status').textContent = selected ? stateOf(selected) : '';
  const answers = selected?.draft?.answers || [];
  $('clarifications').hidden = !answers.length;
  $('clarification-text').textContent = answers.map(({ question, answer }) => question + '\n' + answer).join('\n\n');
  renderPublished();
  $('history').hidden = !selected?.draft?.parentId;
  $('history').open = false;
  $('history-content').replaceChildren();
  if (selected?.draft?.parentId) addHistoryButton(selected.id, selected.draft.parentId);
  renderReview();
  list();
}

function addHistoryButton(policyId, revisionId) {
  const next = button('Load previous revision', async () => {
    next.disabled = true;
    try {
      const revision = await api('/' + policyId + '/revisions/' + revisionId);
      if (!next.isConnected) return;
      const item = el('div', '', 'pre');
      item.append(el('h3', revision.title + ' · ' + new Date(revision.createdAt).toLocaleString()),
        el('p', [revision.text, ...revision.answers.map(({ question, answer }) => question + '\n' + answer)].join('\n\n')));
      next.replaceWith(item);
      if (revision.parentId) addHistoryButton(policyId, revision.parentId);
    } catch (error) {
      if (next.isConnected) {
        notice(error.message, true);
        next.disabled = false;
      }
    }
  });
  next.className = 'quiet';
  $('history-content').append(next);
}

async function refreshList() {
  const data = await api();
  policies = data.policies;
  $('mode').textContent = data.mode === 'local' ? 'Local demo' : 'Archil workspace';
  list();
}

async function select(id) {
  if (busy || (dirty() && !window.confirm('Discard unsaved edits?'))) return;
  const token = ++refreshToken;
  try {
    const next = id ? await api('/' + id) : null;
    if (token !== refreshToken) return;
    selected = next;
    renderEditor();
    $(id ? 'editor-heading' : 'title').focus();
  } catch (error) {
    notice(error.message, true);
  }
}

async function action(name, data, message) {
  if (busy || (['publish', 'answer'].includes(name) && dirty())) return;
  const current = selected;
  const path = current ? '/' + current.id : '';
  let method = 'POST';
  let suffix = '';
  if (name === 'save' && current) method = 'PATCH';
  if (name === 'archive') method = 'DELETE';
  if (['publish', 'answer', 'revalidate', 'delete'].includes(name)) suffix = '/' + name;
  busy = true;
  ++refreshToken;
  $('editor').querySelectorAll('input, textarea, button').forEach((node) => { node.disabled = true; });
  try {
    const next = await api(path + suffix, method, { ...data, revisionId: current?.draftId });
    selected = ['archive', 'delete'].includes(name) ? null : next;
    renderEditor();
    notice(message);
    await refreshList();
  } catch (error) {
    notice(error.message, true);
  } finally {
    busy = false;
    $('editor').querySelectorAll('input, textarea, button').forEach((node) => { node.disabled = false; });
    if (!selected) $('title').focus();
  }
}

$('editor').addEventListener('submit', (event) => {
  event.preventDefault();
  action('save', { title: $('title').value, text: $('policy-text').value }, 'Draft saved. Review queued.');
});
$('editor').addEventListener('input', () => {
  for (const id of ['publish', 'answer-submit']) {
    if ($(id)) $(id).disabled = dirty();
  }
});
$('new-policy').addEventListener('click', () => select(null));
$('policy-status').addEventListener('change', list);
$('archive').addEventListener('click', () => {
  if (window.confirm('Archive this policy? It will no longer apply to future expenses.')) {
    action('archive', {}, 'Policy archived.');
  }
});
$('delete-policy').addEventListener('click', () => {
  if (!selected || busy) return;
  if (window.confirm('Delete “' + selected.title + '” from the policy library? It will stop applying to future expenses.')) {
    action('delete', {}, 'Policy deleted.');
  }
});
await refreshList().catch((error) => notice(error.message, true));

async function poll() {
  if (!busy && selected && !selected.archived) {
    const previous = selected;
    const token = refreshToken;
    try {
      const next = await api('/' + previous.id);
      if (token === refreshToken && !busy && next.draftId === previous.draftId &&
          (next.status !== previous.status || next.stale !== previous.stale ||
            next.reviewId !== previous.reviewId || next.publishedId !== previous.publishedId)) {
        selected = next;
        $('status').textContent = stateOf(next);
        renderPublished();
        policies = policies.map((policy) => policy.id === next.id ? next : policy);
        list();
        renderReview();
        if (next.publishedId !== previous.publishedId && next.publishedId === next.draftId) {
          notice('Policy published.');
        }
      }
    } catch (error) {
      if (previous.status === 'queued') notice(error.message, true);
    }
  }
  setTimeout(poll, 1500);
}
setTimeout(poll, 1500);
