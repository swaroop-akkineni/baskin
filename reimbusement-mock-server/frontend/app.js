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
const placeholder = byId('preview-placeholder');
const receiptImage = byId('receipt-image');
const previewDetails = byId('preview-details');
const previewName = byId('preview-name');
const previewSize = byId('preview-size');
const amountInput = byId('amount');
const categories = byId('categories');
const submitButton = byId('submit-expense');
const submitLabel = byId('submit-label');
const confirmation = byId('confirmation');
const confirmationId = byId('confirmation-id');
const confirmationCategory = byId('confirmation-category');
const confirmationAmount = byId('confirmation-amount');
const newExpense = byId('new-expense');
const expensesEmpty = byId('expenses-empty');
const expensesTable = byId('expenses-table-wrap');
const expensesBody = byId('expenses-body');
const expensesCount = byId('expenses-count');
const expensesStorageNote = byId('expenses-storage-note');
const defaultSubmitLabel = submitLabel.textContent;
const categoryLabels = { wellness: 'Wellness', gym: 'Gym', education: 'Education' };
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
let isChecking = false;
let isSubmitting = false;
let errorField = null;
let expenses = loadExpenses();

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

function loadExpenses() {
  try {
    const records = JSON.parse(localStorage.getItem(historyKey) ?? '[]');
    if (!Array.isArray(records)) return [];

    return records.flatMap((record) => {
      if (!record) return [];
      const { id, category, status, submitted_at } = record;
      if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)
        || typeof category !== 'string' || !Object.hasOwn(categoryLabels, category)
        || status !== 'submitted' || typeof submitted_at !== 'string' || !Number.isFinite(Date.parse(submitted_at))) {
        return [];
      }
      const metadata = { id, category, status, submitted_at };
      if (record.currency === currency && validCents(record.amount_cents)) {
        metadata.amount_cents = record.amount_cents;
        metadata.currency = record.currency;
      }
      return [metadata];
    });
  } catch {
    return [];
  }
}

function expenseRow(expense) {
  const row = document.createElement('tr');
  const heading = document.createElement('th');
  heading.scope = 'row';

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

  const status = document.createElement('span');
  status.className = 'expense-status';
  status.textContent = 'Submitted';
  row.insertCell().append(status);
  return row;
}

function renderExpenses() {
  const rows = document.createDocumentFragment();
  const newestFirst = [...expenses].sort((a, b) => Date.parse(b.submitted_at) - Date.parse(a.submitted_at));
  for (const expense of newestFirst) rows.append(expenseRow(expense));

  expensesBody.replaceChildren(rows);
  expensesEmpty.hidden = expenses.length > 0;
  expensesTable.hidden = !expenses.length;
  expensesCount.hidden = !expenses.length;
  expensesCount.textContent = `${expenses.length} ${expenses.length === 1 ? 'expense' : 'expenses'}`;
}

function rememberExpense({ id, category, status, submitted_at, amount_cents, currency }) {
  const records = [{ id, category, status, submitted_at, amount_cents, currency }, ...expenses, ...loadExpenses()];
  expenses = [...new Map(records.map((expense) => [expense.id, expense])).values()];

  try {
    localStorage.setItem(historyKey, JSON.stringify(expenses));
    expensesStorageNote.hidden = true;
  } catch {
    expensesStorageNote.textContent = 'This browser could not save your history. It will last until you reload.';
    expensesStorageNote.hidden = false;
  }
  renderExpenses();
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

function updateControls() {
  submitButton.disabled = isChecking || isSubmitting;
  chooseFile.disabled = isSubmitting;
  useSample.disabled = isChecking || isSubmitting;
  removeFile.disabled = isSubmitting;
  amountInput.disabled = isSubmitting;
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
    receipt = next;
    renderReceipt();

    if (sample && !form.querySelector('input[name="category"]:checked')) {
      form.querySelector('input[name="category"][value="gym"]').checked = true;
    }
    announce(`${receipt.file.name} ready to submit.`);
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

async function submitDemo(file, category, amountCents) {
  await new Promise((resolve) => setTimeout(resolve, 450));
  const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');

  return {
    id,
    category,
    status: 'submitted',
    submitted_at: new Date().toISOString(),
    amount_cents: amountCents,
    currency,
    receipt: { content_type: file.type, size_bytes: file.size },
  };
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

amountInput.addEventListener('input', () => {
  if (errorField === 'amount') setError();
});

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

  isSubmitting = true;
  updateControls();
  try {
    const result = await submitDemo(receipt.file, category, amountCents);
    rememberExpense(result);
    confirmationId.textContent = result.id;
    confirmationCategory.textContent = categoryLabels[result.category];
    confirmationAmount.textContent = formatAmount(result.amount_cents);
    form.hidden = true;
    confirmation.hidden = false;
    confirmation.tabIndex = -1;
    confirmation.focus();
  } catch {
    setError('The demo could not submit this expense. Try again.');
  } finally {
    isSubmitting = false;
    updateControls();
  }
});

newExpense.addEventListener('click', () => {
  form.reset();
  clearReceipt();
  setError();
  announce('');
  confirmation.hidden = true;
  form.hidden = false;
  chooseFile.focus();
});

renderExpenses();
