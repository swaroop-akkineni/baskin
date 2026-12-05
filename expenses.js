import { createHash } from 'node:crypto';
import { ObjectId } from 'mongodb';
import sharp from 'sharp';

const base = '/api/expenses';
const categories = new Set(['wellness', 'gym', 'education']);
const imageTypes = { png: 'image/png', jpeg: 'image/jpeg' };
const maxReceiptBytes = 5 * 1024 * 1024;
const maxPixels = 24_000_000;
const maxBodyBytes = maxReceiptBytes + 64 * 1024;
const metadataFields = { 'receipt.data': 0 };
const reviewedFields = {
  merchant: { label: 'Merchant', maxLength: 160 },
  purchaser: { label: 'Purchaser', maxLength: 160 },
  merchant_address: { label: 'Merchant address', maxLength: 320 },
  purchase_date: { label: 'Purchase date' },
  posted_date: { label: 'Posted date' },
  receipt_text: { label: 'Receipt line items', maxLength: 4000 },
};

class ExpenseError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) {
  throw new ExpenseError(status, code, message);
}

function tooLarge() {
  fail(413, 'receipt_too_large', 'Upload one receipt image up to 5 MiB.');
}

function unsupportedImage() {
  fail(415, 'unsupported_media_type', 'Upload a PNG or JPEG receipt with a matching media type.');
}

export async function readForm(req) {
  const contentType = req.headers['content-type'] ?? '';
  if (!/^multipart\/form-data(?:\s*;|$)/i.test(contentType)) {
    fail(415, 'unsupported_media_type', 'Send a multipart form with a receipt.');
  }
  if (Number(req.headers['content-length']) > maxBodyBytes) tooLarge();
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBodyBytes) tooLarge();
    chunks.push(chunk);
  }
  try {
    return await new Request('http://localhost/api/expenses', {
      method: 'POST',
      headers: { 'Content-Type': contentType },
      body: Buffer.concat(chunks, size),
    }).formData();
  } catch {
    fail(400, 'invalid_request', 'The multipart form could not be read.');
  }
}

function expenseAmount(form) {
  const amounts = form.getAll('amount_cents');
  const currencies = form.getAll('currency');
  if (currencies.length > 1 || (currencies.length && (currencies[0] !== 'USD' || !amounts.length))) {
    fail(400, 'invalid_currency', 'Use USD with a valid expense amount.');
  }
  if (!amounts.length) return {};
  const [amount] = amounts;
  if (amounts.length !== 1 || typeof amount !== 'string' || !/^[1-9]\d{0,15}$/.test(amount) ||
      !Number.isSafeInteger(Number(amount))) {
    fail(400, 'invalid_amount', 'Enter the amount as a positive integer number of cents.');
  }
  return { amount_cents: Number(amount), currency: 'USD' };
}

function isCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function readReviewedDetails(form) {
  const reviewed = {};
  for (const [field, { label, maxLength }] of Object.entries(reviewedFields)) {
    const values = form.getAll(field);
    if (!values.length) continue;
    const [raw] = values;
    if (values.length !== 1 || typeof raw !== 'string') {
      fail(400, 'invalid_' + field, label + ' must be a single text value.');
    }
    const value = raw.trim();
    if (!value) continue;
    if (maxLength && value.length > maxLength) {
      fail(400, 'invalid_' + field, label + ' must be ' + maxLength + ' characters or fewer.');
    }
    if (!maxLength && !isCalendarDate(value)) {
      fail(400, 'invalid_' + field, label + ' must be a valid date in YYYY-MM-DD format.');
    }
    reviewed[field] = value;
  }
  return reviewed;
}

export async function readReceipt(form) {
  const files = form.getAll('receipt');
  const [file] = files;
  if (files.length !== 1 || !(file instanceof File) || !file.size) {
    fail(400, 'invalid_receipt', 'Attach one receipt image.');
  }
  if (file.size > maxReceiptBytes) tooLarge();
  const declaredType = file.type.toLowerCase();
  const genericType = !declaredType || declaredType === 'application/octet-stream';
  if (!genericType && !Object.values(imageTypes).includes(declaredType)) unsupportedImage();

  const data = Buffer.from(await file.arrayBuffer());
  const png = data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg = data[0] === 255 && data[1] === 216 && data[2] === 255;
  const format = png ? 'png' : jpeg ? 'jpeg' : null;
  if (!format) fail(400, 'invalid_receipt', 'The receipt could not be read as PNG or JPEG.');
  const contentType = imageTypes[format];
  if (!genericType && declaredType !== contentType) unsupportedImage();

  try {
    const image = sharp(data, { failOn: 'warning', limitInputPixels: maxPixels });
    const info = await image.metadata();
    if (info.width * (info.pageHeight ?? info.height) > maxPixels) {
      fail(413, 'receipt_too_large', 'Use a receipt image with up to 24 megapixels.');
    }
    if (info.format !== format) unsupportedImage();
    await image.raw().toBuffer();
  } catch (error) {
    if (error instanceof ExpenseError) throw error;
    if (error.message === 'Input image exceeds pixel limit') {
      fail(413, 'receipt_too_large', 'Use a receipt image with up to 24 megapixels.');
    }
    fail(400, 'invalid_receipt', 'The receipt could not be read as PNG or JPEG.');
  }
  return { content_type: contentType, size_bytes: data.length, data };
}

async function extractDetails(extractReceipt, receipt) {
  try {
    return await extractReceipt(receipt);
  } catch (error) {
    if (error?.status === 429) {
      fail(429, 'extraction_rate_limited', 'Receipt reading is busy. Try again or enter details manually.');
    }
    if (error?.status === 504) {
      fail(504, 'extraction_timeout', 'Receipt reading timed out. Try again or enter details manually.');
    }
    fail(502, 'extraction_failed', 'Could not read the receipt. Try again or enter details manually.');
  }
}

function metadata(expense, reviews) {
  const { _id, category, status, submitted_at, amount_cents, currency, receipt } = expense;
  const reviewed = {};
  for (const field of Object.keys(reviewedFields)) {
    if (expense[field] !== undefined) reviewed[field] = expense[field];
  }
  return {
    id: _id.toHexString(),
    category,
    status,
    submitted_at: submitted_at.toISOString(),
    ...(amount_cents === undefined ? {} : { amount_cents, currency }),
    ...reviewed,
    review: reviews?.summary(expense),
    receipt: { content_type: receipt.content_type, size_bytes: receipt.size_bytes },
  };
}

async function database(operation) {
  try {
    return await operation();
  } catch (error) {
    console.error('Expense database operation failed', error.name);
    fail(503, 'database_unavailable', 'The expense database could not complete the request.');
  }
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

export function makeExpenseRoutes(collection, ping, extractReceipt = null, reviews = null) {
  let submissionIndex;
  let resetting;
  const activeSubmissions = new Set();
  function ensureSubmissionIndex() {
    // Legacy submissions omit the key, so only keyed submissions must be unique.
    return submissionIndex ??= collection.createIndex({ submission_key: 1 }, { unique: true, sparse: true })
      .catch((error) => { submissionIndex = undefined; throw error; });
  }

  async function withSubmission(work) {
    if (resetting) fail(503, 'database_resetting', 'The database is being reset. Retry your submission shortly.');
    const pending = work();
    activeSubmissions.add(pending);
    try { return await pending; } finally { activeSubmissions.delete(pending); }
  }

  function resetDatabase(drop) {
    return resetting ??= (async () => {
      await Promise.allSettled(activeSubmissions);
      submissionIndex = undefined;
      await drop();
      await ensureSubmissionIndex();
      await reviews?.rebuildIndexes();
    })().finally(() => { resetting = undefined; });
  }

  async function insertExpense(expense, key) {
    return database(async () => {
      if (key) await ensureSubmissionIndex();
      try {
        await collection.insertOne(expense);
        return expense;
      } catch (error) {
        if (!key || error.code !== 11000) throw error;
        const saved = await collection.findOne({ submission_key: key }, { projection: metadataFields });
        if (!saved) throw error;
        return saved;
      }
    });
  }

  async function handleExpense(req, res, path) {
    const match = /^\/api\/expenses\/([^/]+)$/.exec(path);
    const health = req.method === 'GET' && path === '/healthz';
    const extraction = path === base + '/extract' && ['GET', 'POST'].includes(req.method);
    const create = req.method === 'POST' && path === base;
    const list = req.method === 'GET' && path === base;
    const lookup = req.method === 'GET' && match;
    if (!health && !extraction && !create && !list && !lookup) return false;

    try {
      if (health) {
        await database(ping);
        json(res, 200, { status: 'ok' });
      } else if (extraction) {
        if (req.method === 'GET') {
          json(res, 200, { enabled: Boolean(extractReceipt) });
        } else {
          if (!extractReceipt) {
            fail(503, 'extraction_unavailable', 'Receipt reading is unavailable. You can enter details manually.');
          }
          const form = await readForm(req);
          if ([...form.keys()].some((key) => key !== 'receipt')) {
            fail(400, 'invalid_request', 'Send only the receipt image for extraction.');
          }
          const receipt = await readReceipt(form);
          json(res, 200, { details: await extractDetails(extractReceipt, receipt) });
        }
      } else if (create) {
        const key = req.headers['idempotency-key'];
        if (key !== undefined && (typeof key !== 'string' || !/^[\w-]{1,128}$/.test(key))) {
          fail(400, 'invalid_idempotency_key', 'Use an idempotency key of 1 to 128 letters, digits, hyphens, or underscores.');
        }
        const form = await readForm(req);
        const category = form.getAll('category');
        if (category.length !== 1 || !categories.has(category[0])) {
          fail(400, 'invalid_category', 'Choose wellness, gym, or education.');
        }
        const amount = expenseAmount(form);
        const reviewed = readReviewedDetails(form);
        const receipt = await readReceipt(form);
        const fields = { category: category[0], ...amount, ...reviewed };
        const expense = {
          _id: new ObjectId(),
          ...fields,
          status: 'submitted',
          submitted_at: new Date(),
          ...(key && {
            submission_key: key,
            submission_digest: createHash('sha256').update(JSON.stringify(fields)).update(receipt.data).digest('hex'),
          }),
          ...(reviews && { review_pending: true }),
          receipt,
        };
        const saved = await withSubmission(async () => {
          const saved = await insertExpense(expense, key);
          if (key && saved.submission_digest !== expense.submission_digest) {
            fail(409, 'idempotency_conflict', 'This submission was already saved with different details. Check your expense history.');
          }
          if (saved === expense && reviews) await reviews.deliver(expense);
          return saved;
        });
        const created = saved === expense;
        res.setHeader('Location', base + '/' + saved._id.toHexString());
        json(res, created ? 201 : 200, metadata(saved, reviews));
      } else if (list) {
        const expenses = await database(() => collection.find({}, {
          projection: metadataFields,
          sort: { submitted_at: -1, _id: -1 },
          limit: 50,
        }).toArray());
        json(res, 200, { expenses: expenses.map((expense) => metadata(expense, reviews)) });
      } else {
        const id = match[1];
        if (!/^[a-f0-9]{24}$/i.test(id)) {
          fail(400, 'invalid_expense_id', 'Use the ID returned when submitting the expense.');
        }
        const expense = await database(() => collection.findOne(
          { _id: new ObjectId(id) }, { projection: metadataFields },
        ));
        if (!expense) fail(404, 'expense_not_found', 'No expense was found with that ID.');
        json(res, 200, metadata(expense, reviews));
      }
    } catch (error) {
      if (!(error instanceof ExpenseError)) throw error;
      if (!req.complete) req.resume();
      json(res, error.status, { error: { code: error.code, message: error.message } });
    }
    return true;
  }
  return Object.assign(handleExpense, { resetDatabase });
}
