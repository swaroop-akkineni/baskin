import { createHmac, timingSafeEqual } from 'node:crypto';

const resources = new Map([
  ['transactions.cleared', 'transactions'],
  ['reimbursements.ready_for_review', 'reimbursements'],
]);
const resourceId = (value) => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

export function rampEvent(raw, signature, secret, businessId) {
  if (typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature) ||
      !timingSafeEqual(Buffer.from(signature, 'hex'), createHmac('sha256', secret).update(raw).digest())) {
    throw Object.assign(new Error('Invalid Ramp signature.'), { status: 401 });
  }
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('Invalid Ramp payload.'), { status: 400 });
  }
  if (!event || typeof event.type !== 'string') {
    throw Object.assign(new Error('Invalid Ramp event.'), { status: 400 });
  }
  if (event.type === 'webhooks.verification') {
    if (typeof event.challenge !== 'string' || !event.challenge.trim() || event.challenge.length > 1024) {
      throw Object.assign(new Error('Invalid Ramp challenge.'), { status: 400 });
    }
    return { challenge: event.challenge };
  }
  const resource = resources.get(event.type);
  if (!resource) return null;
  if (businessId && event.business_id !== businessId) {
    throw Object.assign(new Error('Unexpected Ramp business.'), { status: 403 });
  }
  if (![event.object?.id, event.business_id, event.id].every(resourceId)) {
    throw Object.assign(new Error('Ramp event is missing a valid resource, business, or event ID.'), { status: 400 });
  }
  return { resource, resourceId: event.object.id, businessId: event.business_id, eventId: event.id };
}

export function makeRampClient(env = process.env) {
  const base = (env.RAMP_API_BASE_URL || 'https://api.ramp.com').replace(/\/$/, '');
  const clientId = env.RAMP_CLIENT_ID;
  const clientSecret = env.RAMP_CLIENT_SECRET;
  const staticToken = env.RAMP_ACCESS_TOKEN;
  const tokens = new Map();
  async function receiptText(source) {
    if (env.RAMP_FETCH_RECEIPTS !== 'true') return '';
    const filter = source.resource === 'transactions' ? 'transaction_id' : 'reimbursement_id';
    const query = new URLSearchParams({ [filter]: source.resourceId, include_ocr_data: 'true', page_size: '5' });
    const response = await fetch(base + '/developer/v1/receipts?' + query, {
      signal: AbortSignal.timeout(8_000), redirect: 'error',
      headers: { Authorization: 'Bearer ' + await token('receipts:read') },
    });
    if (!response.ok) throw new Error('Ramp receipt lookup failed');
    const result = await response.json();
    if (!Array.isArray(result.data)) throw new Error('Invalid Ramp receipt result');
    return result.data.flatMap(({ ocr }) => Array.isArray(ocr?.line_items) ?
      ocr.line_items.slice(0, 30).filter((line) => typeof line?.name === 'string').map((line) =>
        JSON.stringify({ name: line.name, quantity: line.quantity, total: line.total_price, currency: ocr.currency_code })) : [])
      .join('\n').slice(0, 8000);
  }
  async function token(scope) {
    if (staticToken) return staticToken;
    const saved = tokens.get(scope);
    if (saved?.expires > Date.now()) return saved.value;
    if (!clientId || !clientSecret) throw new Error('Ramp read credentials are missing');
    const response = await fetch(base + '/developer/v1/token', {
      method: 'POST', signal: AbortSignal.timeout(8_000), redirect: 'error',
      headers: {
        Authorization: 'Basic ' + Buffer.from(clientId + ':' + clientSecret).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ grant_type: 'client_credentials', scope }),
    });
    if (!response.ok) throw new Error('Ramp token request failed');
    const result = await response.json();
    if (!result.access_token) throw new Error('Ramp returned no access token');
    tokens.set(scope, { value: result.access_token, expires: Date.now() + (Number(result.expires_in) - 60) * 1000 });
    return result.access_token;
  }
  return {
    async fetchExpense(source) {
      const response = await fetch(base + '/developer/v1/' + source.resource + '/' + source.resourceId, {
        signal: AbortSignal.timeout(12_000), redirect: 'error',
        headers: { Authorization: 'Bearer ' + await token(source.resource + ':read') },
      });
      if (!response.ok) throw new Error('Ramp expense lookup failed');
      const item = await response.json();
      if (item.id !== source.resourceId) throw new Error('Ramp returned an unexpected resource');
      const amount = item.entity_amount;
      const employeeId = item.card_holder?.user_id || item.card_holder?.id || item.user_id || item.user?.id;
      return {
        merchant: clean(item.merchant_name || item.merchant || item.merchant_descriptor, 160),
        amountMinor: Number.isSafeInteger(amount?.value) ? amount.value : null,
        currency: typeof amount?.currency === 'string' && /^[A-Z]{3}$/.test(amount.currency) ? amount.currency : null,
        memo: clean(item.memo, 2000),
        receiptText: amount?.value > 0 && item.direction !== 'USER_TO_BUSINESS' ? await receiptText(source) : '',
        department: clean(item.card_holder?.department_name || item.user?.department_name, 120),
        rampUserId: resourceId(employeeId) ? employeeId : null,
        employeeReference: clean(employeeId || item.card_holder?.email || item.user?.email, 160),
        categoryHint: clean(item.merchant_category_code_description, 160),
        nonExpense: item.direction === 'USER_TO_BUSINESS',
      };
    },
  };
}

const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
