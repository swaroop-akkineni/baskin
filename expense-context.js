import { bucketId } from './expense-decision.js';

export function normalizeCompany(raw, system = 'company') {
  if (raw == null) return [];
  if (!Array.isArray(raw) || raw.length > 100) throw new Error('Invalid company context.');
  const ids = new Set();
  return raw.map(({ id, title, text }) => {
    if (!bucketId(id) || ids.has(id) || (system === 'company' && /^(?:web|finance|hr|expense)-/i.test(id)) ||
        typeof title !== 'string' || typeof text !== 'string' || !title.trim() || !text.trim() ||
        title.length > 200 || text.length > 5000) throw new Error('Invalid company context record.');
    ids.add(id);
    return { id: system === 'company' ? id : system + '-' + id, title, text, system };
  });
}

export function makeContextConnectors(env = process.env) {
  const finance = connector(env.FINANCE_CONTEXT_URL, env.FINANCE_CONTEXT_TOKEN);
  const hr = connector(env.HR_CONTEXT_URL, env.HR_CONTEXT_TOKEN);
  return async (entry, expense) => {
    const source = {
      kind: entry.source.kind,
      resource: entry.source.resource,
      resourceId: entry.source.resourceId,
      businessId: entry.source.businessId,
    };
    const outcomes = await Promise.all([
      lookup('finance', finance, { source, merchant: expense.merchant,
        amountMinor: expense.amountMinor, currency: expense.currency }),
      lookup('hr', hr, expense.employeeReference ? { source, employeeReference: expense.employeeReference } : null),
    ]);
    return {
      records: outcomes.flatMap(({ records }) => records),
      status: Object.fromEntries(outcomes.map(({ system, status }) => [system, status])),
    };
  };
}

function connector(raw, token) {
  if (!raw) return null;
  const url = new URL(raw);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) ||
      url.username || url.password) throw new Error('Invalid context connector URL.');
  return async (request) => {
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6500),
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
      body: JSON.stringify(request),
    });
    if (!response.ok) throw new Error('Context connector request failed.');
    const body = await response.json();
    if (!Array.isArray(body?.records)) throw new Error('Invalid context response.');
    return body.records;
  };
}

async function lookup(system, connect, request) {
  if (!connect) return { system, status: 'not_configured', records: [] };
  if (!request) return { system, status: 'missing_reference', records: [] };
  try {
    const records = normalizeCompany(await connect(request), system);
    return { system, status: records.length ? 'available' : 'no_match', records };
  } catch {
    return { system, status: 'unavailable', records: [] };
  }
}
