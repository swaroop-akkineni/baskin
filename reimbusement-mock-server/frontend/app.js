import { startReviewPanel } from './review.js';

const byId = (id) => document.getElementById(id);

const form = byId('expense-form');
const fileInput = byId('receipt');
const dropArea = byId('drop-area');
const chooseFile = byId('choose-file');
const useSample = byId('use-sample');
const formError = byId('form-error');
const fileSummary = byId('file-summary');
const fileName = byId('file-name');
const removeFile = byId('remove-file');
const receiptStatus = byId('receipt-status');
const extractionDisclosure = byId('extraction-disclosure');
const extractionStatus = byId('extraction-status');
const retryExtraction = byId('retry-extraction');
const placeholder = byId('preview-placeholder');
const receiptImage = byId('receipt-image');
const previewDetails = byId('preview-details');
const previewName = byId('preview-name');
const previewSize = byId('preview-size');
const amountInput = byId('amount');
const receiptFields = byId('receipt-fields');
const detailInputs = {
  merchant: byId('merchant'),
  purchase_date: byId('purchase-date'),
  purchaser: byId('purchaser'),
  merchant_address: byId('merchant-address'),
  receipt_text: byId('receipt-text'),
};
const categories = byId('categories');
const submitButton = byId('submit-expense');
const submitLabel = byId('submit-label');
const confirmation = byId('confirmation');
const confirmationId = byId('confirmation-id');
const confirmationCategory = byId('confirmation-category');
const confirmationAmount = byId('confirmation-amount');
const confirmationMerchant = byId('confirmation-merchant');
const confirmationMerchantRow = byId('confirmation-merchant-row');
const newExpense = byId('new-expense');
const expensesEmpty = byId('expenses-empty');
const expensesTable = byId('expenses-table-wrap');
const expensesBody = byId('expenses-body');
const expensesCount = byId('expenses-count');
const expensesLoading = byId('expenses-loading');
const expensesError = byId('expenses-error');
const expensesErrorMessage = byId('expenses-error-message');
const expensesLimit = byId('expenses-limit');
const expensesLegacyNote = byId('expenses-legacy-note');
const retryExpenses = byId('retry-expenses');
const defaultSubmitLabel = submitLabel.textContent;
const categoryLabels = { wellness: 'Wellness', gym: 'Gym', education: 'Education' };
const reviewLabels = { queued: 'Reviewing', needs_review: 'Needs human review', approved: 'Approved', declined: 'Declined' };
const expensesUrl = '/api/expenses';
const extractionUrl = expensesUrl + '/extract';
const maxSavedExpenses = 50;
const historyKey = 'baskin.reimbursement.expenses.v1';
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const currency = 'USD';
const amountFormat = new Intl.NumberFormat(undefined, { style: 'currency', currency });
const fractionFormat = new Intl.NumberFormat(undefined, { minimumIntegerDigits: 2, useGrouping: false });
const maxReceiptBytes = 5 * 1024 * 1024;
const imageSignatures = new Map([
  ['image/png', [137, 80, 78, 71, 13, 10, 26, 10]],
  ['image/jpeg', [255, 216, 255]],
]);

let receipt = null;
let selectionVersion = 0;
let extractionRequest = null;
let editVersion = 0;
const lastEdits = new Map();
const autofilled = new Set();
let isChecking = false;
let isSubmitting = false;
let submissionKey;
let errorField = null;
let savedExpenses = [];
let historyRequest = 0;
let historyLoading = false;
let historyError = '';
let reviewTimer;
const demoExpenses = loadDemoExpenses();

function validCents(cents) {
  return Number.isSafeInteger(cents) && cents > 0;
}

function parseAmount(value) {
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const cents = Number(`${whole}${fraction.padEnd(2, '0')}`);
  return validCents(cents) ? cents : null;
}

function formatAmount(cents) {
  if (!validCents(cents)) return '—';
  const fraction = cents % 100;
  const whole = (cents - fraction) / 100;
  return amountFormat.formatToParts(whole).map((part) =>
    part.type === 'fraction' ? fractionFormat.format(fraction) : part.value,
  ).join('');
}

function readExpense(record, demo = false) {
  if (!record) return null;
  const { id, category, status, submitted_at, amount_cents } = record;
  if (typeof id !== 'string' || !id
    || typeof category !== 'string' || !Object.hasOwn(categoryLabels, category)
    || status !== 'submitted' || typeof submitted_at !== 'string' || !Number.isFinite(Date.parse(submitted_at))) {
    return null;
  }

  const amount = record.currency === currency && validCents(amount_cents) ? amount_cents : null;
  if (!demo && amount_cents !== undefined && amount === null) return null;
  const merchant = typeof record.merchant === 'string' ? record.merchant.trim() : '';
  const review = !demo && record.review && Object.hasOwn(reviewLabels, record.review.status) ? record.review : null;
  return { id, category, status, submitted_at, amount_cents: amount, merchant, demo, review };
}

function loadDemoExpenses() {
  try {
    const records = JSON.parse(localStorage.getItem(historyKey) ?? '[]');
    return Array.isArray(records) ? records.map((record) => readExpense(record, true)).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function newestFirst(a, b) {
  return Date.parse(b.submitted_at) - Date.parse(a.submitted_at);
}

function renderDecision(container, expense) {
  const review = expense.review;
  const badge = document.createElement('span');
  const partial = review?.status === 'approved' && validCents(review.approvedMinor) &&
    review.approvedMinor < expense.amount_cents;
  badge.className = expense.demo ? 'expense-status is-demo' : 'expense-status';
  badge.textContent = review ? (partial ? 'Partially approved' : reviewLabels[review.status]) :
    expense.demo ? 'Demo only' : 'Submitted';
  container.replaceChildren(badge);
  if (!review) return;
  badge.dataset.state = review.status;
  if (partial) {
    const amount = document.createElement('strong');
    amount.className = 'review-detail';
    amount.textContent = formatAmount(review.approvedMinor) + ' of ' + formatAmount(expense.amount_cents) + ' approved';
    container.append(amount);
  }
  if (typeof review.reason === 'string' && review.reason) {
    const reason = document.createElement('span');
    reason.className = 'review-detail';
    reason.textContent = review.reason;
    container.append(reason);
  }
  if (typeof review.id === 'string' && /^[a-f0-9]{32}$/.test(review.id)) {
    const link = document.createElement('a');
    link.className = 'text-button review-link';
    link.href = '#review-' + review.id;
    link.textContent = 'View review';
    container.append(link);
  }
}

function expenseRow(expense) {
  const row = document.createElement('tr');
  const heading = document.createElement('th');
  heading.scope = 'row';

  if (expense.merchant) {
    const merchant = document.createElement('div');
    merchant.className = 'expense-merchant';
    merchant.textContent = expense.merchant;
    heading.append(merchant);
  }

  const category = document.createElement('div');
  category.className = 'expense-category';
  category.textContent = categoryLabels[expense.category];
  const id = document.createElement('code');
  id.className = 'expense-id';
  id.textContent = expense.id;
  heading.append(category, id);
  row.append(heading);

  const amount = row.insertCell();
  amount.className = 'expense-amount';
  amount.textContent = formatAmount(expense.amount_cents);

  const date = document.createElement('time');
  date.dateTime = expense.submitted_at;
  date.textContent = dateFormat.format(new Date(expense.submitted_at));
  row.insertCell().append(date);

  renderDecision(row.insertCell(), expense);
  return row;
}

function renderExpenses() {
  const expenses = [...savedExpenses, ...demoExpenses].sort(newestFirst);
  const rows = document.createDocumentFragment();
  for (const expense of expenses) rows.append(expenseRow(expense));

  expensesBody.replaceChildren(rows);
  expensesEmpty.hidden = expenses.length > 0 || historyLoading || !!historyError;
  expensesTable.hidden = !expenses.length;
  expensesCount.hidden = !expenses.length;
  expensesCount.textContent = `${expenses.length} ${expenses.length === 1 ? 'expense' : 'expenses'}`;
  expensesLoading.hidden = !historyLoading;
  expensesError.hidden = !historyError;
  expensesErrorMessage.textContent = historyError;
  retryExpenses.disabled = historyLoading;
  expensesLimit.hidden = savedExpenses.length < maxSavedExpenses;
  expensesLegacyNote.hidden = !demoExpenses.length;
}

async function expenseApi(options, failureMessage) {
  let response;
  try {
    response = await fetch(expensesUrl, options);
  } catch {
    throw new Error(failureMessage);
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body?.error?.message;
    throw new Error(typeof message === 'string' && message ? message : failureMessage);
  }
  return body;
}

async function refreshExpenses(quiet = false) {
  clearTimeout(reviewTimer);
  const request = ++historyRequest;
  const failureMessage = 'Could not load saved expenses. Try again.';
  historyLoading = !quiet;
  historyError = '';
  let changed = true;
  if (!quiet) renderExpenses();
  try {
    const body = await expenseApi({ cache: 'no-store' }, failureMessage);
    if (request !== historyRequest) return;
    const records = Array.isArray(body?.expenses) ? body.expenses.map((record) => readExpense(record)) : null;
    if (!records || records.some((record) => record === null)) throw new Error(failureMessage);
    const next = records.sort(newestFirst).slice(0, maxSavedExpenses);
    const previous = savedExpenses.find(({ id }) => id === confirmationId.textContent);
    changed = !quiet || JSON.stringify(next) !== JSON.stringify(savedExpenses);
    savedExpenses = next;
    const confirmed = !confirmation.hidden && savedExpenses.find(({ id }) => id === confirmationId.textContent);
    if (confirmed && JSON.stringify(confirmed.review) !== JSON.stringify(previous?.review)) {
      renderDecision(byId('confirmation-review'), confirmed);
    }
  } catch (error) {
    if (request === historyRequest) historyError = error.message;
  } finally {
    if (request === historyRequest) {
      historyLoading = false;
      if (changed) renderExpenses();
      if (!historyError && savedExpenses.some(({ review }) => review?.status === 'queued')) {
        reviewTimer = setTimeout(() => refreshExpenses(true), 2000);
      }
    }
  }
}

function setError(message = '', field = null) {
  errorField = field;
  formError.textContent = message;
  formError.hidden = !message;
  if (field === 'amount') {
    amountInput.setAttribute('aria-invalid', 'true');
  } else {
    amountInput.removeAttribute('aria-invalid');
  }
}

function announce(message) {
  if (receiptStatus) receiptStatus.textContent = message;
}

function showExtractionStatus(message, state = '', canRetry = false) {
  extractionStatus.textContent = message;
  extractionStatus.dataset.state = state;
  retryExtraction.hidden = !canRetry;
}

async function loadExtractionSettings() {
  let enabled = false;
  try {
    const response = await fetch(extractionUrl, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    enabled = response.ok && (await response.json()).enabled === true;
  } catch {
    // A settings failure keeps the form usable with manual entry.
  }
  extractionDisclosure.hidden = !enabled;
  return enabled;
}

function stopExtraction() {
  if (!extractionRequest) return;
  extractionRequest.abort();
  extractionRequest = null;
  showExtractionStatus('');
}

function clearAutofilled() {
  for (const input of autofilled) input.value = '';
  autofilled.clear();
}

function fillSuggested(input, value, initialEditVersion) {
  if (typeof value !== 'string' || !value.trim() || input.value.trim()
    || (lastEdits.get(input) || 0) > initialEditVersion) return false;

  const trimmed = value.trim();
  input.value = input.maxLength > 0 ? trimmed.slice(0, input.maxLength) : trimmed;
  if (!input.value) return false;
  autofilled.add(input);
  return true;
}

function applySuggestions(details, initialEditVersion) {
  let changed = 0;
  for (const [field, input] of Object.entries(detailInputs)) {
    if (fillSuggested(input, details[field], initialEditVersion)) changed++;
  }

  const cents = details.amount_cents;
  const reportedCurrency = details.currency;
  if (validCents(cents) && /^[A-Z]{3}$/.test(reportedCurrency) && reportedCurrency !== currency) {
    showExtractionStatus(`This receipt shows ${reportedCurrency}. Review the details and enter the USD amount.`, 'notice');
    return;
  }

  if (validCents(cents) && (reportedCurrency === currency || reportedCurrency === null)) {
    const fractional = cents % 100;
    const value = `${(cents - fractional) / 100}.${String(fractional).padStart(2, '0')}`;
    if (fillSuggested(amountInput, value, initialEditVersion)) {
      changed++;
      if (errorField === 'amount') setError();
      if (reportedCurrency === null) {
        showExtractionStatus('Review the suggested details and verify the amount is in USD.', 'notice');
        return;
      }
    }
  }

  showExtractionStatus(changed
    ? 'Review the suggested details before submitting.'
    : 'No suggestions were added. You can complete the details manually.');
}

async function extractDetails(file, version, initialEditVersion) {
  if (!await extractionReady || version !== selectionVersion || isSubmitting || form.hidden) return;
  const controller = new AbortController();
  extractionRequest = controller;
  showExtractionStatus('Reading receipt…');
  try {
    const data = new FormData();
    data.append('receipt', file);
    const response = await fetch(extractionUrl, { method: 'POST', body: data, signal: controller.signal });
    const body = response.ok ? await response.json() : null;
    if (controller.signal.aborted || version !== selectionVersion) return;
    if (!body?.details || typeof body.details !== 'object' || Array.isArray(body.details)) throw new Error();
    applySuggestions(body.details, initialEditVersion);
  } catch {
    if (!controller.signal.aborted && version === selectionVersion) {
      showExtractionStatus('Could not read the receipt automatically. You can enter the details manually.', 'notice', true);
    }
  } finally {
    if (extractionRequest === controller) extractionRequest = null;
  }
}

function updateControls() {
  submitButton.disabled = isChecking || isSubmitting;
  chooseFile.disabled = isSubmitting;
  useSample.disabled = isChecking || isSubmitting;
  removeFile.disabled = isSubmitting;
  receiptFields.disabled = isSubmitting;
  categories.disabled = isSubmitting;
  submitLabel.textContent = isSubmitting ? 'Submitting…' : defaultSubmitLabel;
  form.setAttribute('aria-busy', String(isSubmitting));
}

function formatSize(bytes) {
  const value = bytes >= 1024 * 1024 ? bytes / (1024 * 1024) : bytes / 1024;
  const unit = bytes >= 1024 * 1024 ? 'MiB' : 'KiB';
  if (bytes < 1024) return `${bytes} B`;
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value)} ${unit}`;
}

function renderReceipt() {
  const hasReceipt = receipt !== null;
  fileSummary.hidden = !hasReceipt;
  receiptImage.hidden = !hasReceipt;
  previewDetails.hidden = !hasReceipt;
  placeholder.hidden = hasReceipt;

  if (hasReceipt) {
    fileName.textContent = receipt.file.name;
    previewName.textContent = receipt.file.name;
    previewSize.textContent = formatSize(receipt.file.size);
    receiptImage.src = receipt.url;
  } else {
    receiptImage.removeAttribute('src');
    fileName.textContent = '';
    previewName.textContent = '';
    previewSize.textContent = '';
  }
}

async function checkReceipt(file) {
  if (file.size > maxReceiptBytes) throw new Error('Choose an image that is 5 MiB or smaller.');
  const signature = imageSignatures.get(file.type);
  if (!signature) throw new Error('Choose a PNG or JPEG image.');

  const header = new Uint8Array(await file.slice(0, signature.length).arrayBuffer());
  if (header.length !== signature.length || !signature.every((byte, index) => header[index] === byte)) {
    throw new Error('This file does not match its image format. Choose a readable PNG or JPEG.');
  }

  const url = URL.createObjectURL(file);
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
    return { file, url };
  } catch {
    URL.revokeObjectURL(url);
    throw new Error('This image could not be opened. Try another PNG or JPEG.');
  }
}

async function selectReceipt(loadFile, { sample = false } = {}) {
  const version = ++selectionVersion;
  const initialEditVersion = editVersion;
  stopExtraction();
  showExtractionStatus('');
  isChecking = true;
  setError();
  announce(sample ? 'Loading sample receipt.' : 'Checking receipt.');
  updateControls();

  try {
    const next = await checkReceipt(await loadFile());
    if (version !== selectionVersion) {
      URL.revokeObjectURL(next.url);
      return;
    }

    if (receipt) URL.revokeObjectURL(receipt.url);
    clearAutofilled();
    receipt = next;
    renderReceipt();

    if (sample && !form.querySelector('input[name="category"]:checked')) {
      form.querySelector('input[name="category"][value="gym"]').checked = true;
    }
    announce(`${receipt.file.name} selected.`);
    extractDetails(receipt.file, version, initialEditVersion);
  } catch (error) {
    if (version !== selectionVersion) return;
    setError(error.message);
    announce('');
  } finally {
    if (version === selectionVersion) {
      isChecking = false;
      updateControls();
    }
  }
}

function clearReceipt() {
  selectionVersion++;
  stopExtraction();
  showExtractionStatus('');
  clearAutofilled();
  isChecking = false;
  if (receipt) URL.revokeObjectURL(receipt.url);
  receipt = null;
  fileInput.value = '';
  renderReceipt();
  updateControls();
}

async function loadSample() {
  try {
    const response = await fetch('samples/forma-athletics.png');
    if (!response.ok) throw new Error();
    return new File([await response.blob()], 'forma-athletics.png', { type: 'image/png' });
  } catch {
    throw new Error('The sample could not be loaded. Choose a receipt or try again.');
  }
}

async function submitExpense(file, category, amountCents) {
  const data = new FormData();
  data.append('receipt', file);
  data.append('category', category);
  data.append('amount_cents', String(amountCents));
  data.append('currency', currency);
  for (const [field, input] of Object.entries(detailInputs)) {
    const value = input.value.trim();
    if (value) data.append(field, value);
  }
  const failureMessage = 'Could not confirm the expense. Check your expenses before trying again.';
  submissionKey ??= crypto.randomUUID();
  const body = await expenseApi({ method: 'POST', body: data, headers: { 'Idempotency-Key': submissionKey } }, failureMessage);
  const expense = readExpense(body);
  if (expense?.amount_cents !== amountCents) throw new Error(failureMessage);
  return expense;
}

chooseFile.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const [file] = fileInput.files;
  fileInput.value = '';
  if (file && !isSubmitting) selectReceipt(() => file);
});
useSample.addEventListener('click', () => selectReceipt(loadSample, { sample: true }));
removeFile.addEventListener('click', () => {
  clearReceipt();
  setError();
  announce('Receipt removed.');
  chooseFile.focus();
});

function isFileDrag(event) {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

function highlightDropArea(event) {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = isSubmitting ? 'none' : 'copy';
  if (!isSubmitting) dropArea.classList.add('is-dragging');
}

dropArea.addEventListener('dragenter', highlightDropArea);
dropArea.addEventListener('dragover', highlightDropArea);
dropArea.addEventListener('dragleave', (event) => {
  if (!dropArea.contains(event.relatedTarget)) dropArea.classList.remove('is-dragging');
});
dropArea.addEventListener('drop', (event) => {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  dropArea.classList.remove('is-dragging');
  if (isSubmitting) return;

  const files = event.dataTransfer.files;
  if (files.length === 1) selectReceipt(() => files[0]);
  if (files.length > 1) setError('Choose one receipt at a time.');
});

categories.addEventListener('change', () => {
  if (errorField === 'category') setError();
});

for (const input of [amountInput, ...Object.values(detailInputs)]) {
  input.addEventListener('input', () => {
    lastEdits.set(input, ++editVersion);
    autofilled.delete(input);
    if (errorField === input.name) setError();
  });
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (isChecking || isSubmitting) return;
  setError();

  if (!receipt) {
    setError('Add a receipt before submitting.');
    chooseFile.focus();
    return;
  }

  const category = form.querySelector('input[name="category"]:checked')?.value;
  if (!Object.hasOwn(categoryLabels, category)) {
    setError('Choose an expense category.', 'category');
    categories.querySelector('input[name="category"]').focus();
    return;
  }

  const amountText = amountInput.value.trim();
  const amountCents = parseAmount(amountText);
  if (amountCents === null) {
    setError(amountText ? 'Enter a positive USD amount with up to two decimal places.' : 'Enter the receipt total.', 'amount');
    amountInput.focus();
    return;
  }

  const purchaseDate = detailInputs.purchase_date;
  if (purchaseDate.validity.badInput) {
    setError('Enter a complete purchase date or leave it blank.', purchaseDate.name);
    purchaseDate.focus();
    return;
  }

  stopExtraction();
  isSubmitting = true;
  updateControls();
  try {
    const result = await submitExpense(receipt.file, category, amountCents);
    savedExpenses = [result, ...savedExpenses.filter((expense) => expense.id !== result.id)]
      .sort(newestFirst).slice(0, maxSavedExpenses);
    refreshExpenses();
    confirmationId.textContent = result.id;
    confirmationCategory.textContent = categoryLabels[result.category];
    confirmationAmount.textContent = formatAmount(result.amount_cents);
    confirmationMerchant.textContent = result.merchant;
    confirmationMerchantRow.hidden = !result.merchant;
    renderDecision(byId('confirmation-review'), result);
    form.hidden = true;
    confirmation.hidden = false;
    confirmation.tabIndex = -1;
    confirmation.focus();
  } catch (error) {
    setError(error.message);
  } finally {
    isSubmitting = false;
    updateControls();
  }
});

newExpense.addEventListener('click', () => {
  submissionKey = undefined;
  form.reset();
  clearReceipt();
  setError();
  announce('');
  confirmation.hidden = true;
  form.hidden = false;
  chooseFile.focus();
});

retryExpenses.addEventListener('click', () => refreshExpenses());
window.addEventListener('pageshow', (event) => {
  if (event.persisted) refreshExpenses();
});
retryExtraction.addEventListener('click', () => {
  if (receipt && !extractionRequest) extractDetails(receipt.file, selectionVersion, editVersion);
});
const extractionReady = loadExtractionSettings();
refreshExpenses();
startReviewPanel(() => refreshExpenses(true));
