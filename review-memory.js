import { createHash } from 'node:crypto';

const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const genericTopic = 'expense review';
const categories = new Set(['wellness', 'gym', 'education', 'food']);
const outcomes = new Set(['approved', 'partially approved', 'declined']);
const itemTopics = [
  [/\bcertification workshops?\b/i, 'certification workshop'],
  [/\b(?:fitness |yoga |pilates |spin )?class[ -]packs?\b/i, 'fitness class pack'],
  [/\b(?:fitness|yoga|pilates|spin) class(?:es)?\b(?![ -]packs?\b)/i, 'fitness class'],
  [/\bgym memberships?\b/i, 'gym membership'],
  [/\b(?:event|evening) pass(?:es)?\b/i, 'event pass'],
  [/\b(?:bagels?|sandwich(?:es)?|food|meals?|dinners?)\b/i, 'food'],
  [/\b(?:airfare|airline tickets?)\b/i, 'airfare'],
];
const allowedTopics = new Set([genericTopic, ...categories, ...itemTopics.map(([, topic]) => topic)]);

function topicsIn(text) {
  return itemTopics.filter(([pattern]) => pattern.test(text)).map(([, topic]) => topic);
}

export function reviewMemoryTopics(expense) {
  const topics = topicsIn(expense?.receiptText ?? '');
  const category = expense?.categoryHint?.toLowerCase();
  if (categories.has(category) && !topics.includes(category)) topics.unshift(category);
  return topics.length ? topics : [genericTopic];
}

function validDecision(decision) {
  return typeof decision?.memoryId === 'string' && uuid.test(decision.memoryId) &&
    outcomes.has(decision.outcome) && Array.isArray(decision.topics) && decision.topics.length > 0 &&
    decision.topics.every((topic) => allowedTopics.has(topic)) && new Set(decision.topics).size === decision.topics.length;
}

export function makeReviewMemory(env = process.env, fetchImpl = fetch) {
  const base = env.COGNEE_BASE_URL?.trim();
  const key = env.COGNEE_API_KEY?.trim();
  const tenant = env.COGNEE_TENANT_ID?.trim();
  const datasetId = env.COGNEE_DATASET_ID?.trim().toLowerCase();
  if (!URL.canParse(base) || !key || !uuid.test(datasetId ?? '')) return null;
  const url = new URL(base);
  if (url.protocol !== 'https:' || ![url.origin, url.origin + '/'].includes(base)) return null;

  async function request(path, options = {}, timeout = 10_000) {
    const response = await fetchImpl(url.origin + '/api/v1/' + path, {
      ...options, redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { ...options.headers, 'X-Api-Key': key, ...(tenant && { 'X-Tenant-Id': tenant }) },
    });
    if (!response.ok) throw new Error('Cognee request failed.');
    return response.json();
  }

  const datasetPath = 'datasets/' + datasetId;
  return {
    datasetId,
    async remember(decision) {
      try {
        if (!validDecision(decision) || (decision.datasetId != null && decision.datasetId !== datasetId)) {
          throw new Error('Invalid review decision.');
        }
        const { memoryId, outcome, topics } = decision;
        const text = `Baskin human expense review\nOutcome: ${outcome}\nTopics: ${[...topics].sort().join(', ')}\nReference: ${memoryId}`;
        // Cognee indexes the MD5 of the uploaded bytes as its content lookup key.
        const hash = createHash('md5').update(text).digest('hex');
        async function findIndexed() {
          const rows = await request(`${datasetPath}/data?content_hash=${hash}&limit=2`);
          if (!Array.isArray(rows)) throw new Error('Invalid Cognee document lookup.');
          if (!rows.length) return null;
          const [row] = rows;
          if (rows.length !== 1 || row?.contentHash !== hash || row.externalMetadata?.memoryId !== memoryId ||
              typeof row.id !== 'string' || !uuid.test(row.id)) throw new Error('Conflicting Cognee document identity.');
          const status = await request(datasetPath + '/processing-status');
          if (!Array.isArray(status?.items)) throw new Error('Invalid Cognee document status.');
          return status.items.some((item) => item?.id === row.id && item.completed === true) ? row.id : null;
        }

        const existing = await findIndexed();
        if (existing) return existing;
        const body = new FormData();
        body.set('datasetId', datasetId);
        body.set('run_in_background', 'false');
        body.set('external_metadata', JSON.stringify([{ memoryId }]));
        body.set('data', new Blob([text], { type: 'text/plain' }), memoryId + '.txt');
        await request('remember', { method: 'POST', body }, 120_000);
        const indexed = await findIndexed();
        if (!indexed) throw new Error('Cognee document is pending.');
        return indexed;
      } catch {
        throw new Error('Review memory publication could not be verified.');
      }
    },
    async recall({ question, expense, documents }) {
      const words = question.toLowerCase().split(/\W+/);
      const questionTopics = [...new Set([
        ...[...categories].filter((category) => words.includes(category)),
        ...topicsIn(question),
      ])];
      const terms = questionTopics.length ? questionTopics : reviewMemoryTopics(expense);
      try {
        const hits = await request('recall', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ search_type: 'CHUNKS', scope: ['graph'], dataset_ids: [datasetId], top_k: 12,
            query: 'Human expense review outcomes for ' + terms.join(', ') }),
        }, 2000);
        if (!Array.isArray(hits)) throw new Error('Invalid Cognee recall response.');
        const byDataId = new Map(documents.filter((decision) => decision?.datasetId === datasetId &&
          typeof decision.dataId === 'string' && uuid.test(decision.dataId) && validDecision(decision))
          .map((decision) => [decision.dataId.toLowerCase(), decision]));
        const matches = new Map();
        for (const hit of hits) {
          if (hit?.source !== 'graph' || typeof hit.metadata?.data_id !== 'string') continue;
          const resultDatasets = [hit.dataset_id, hit.datasetId, hit.metadata.dataset_id, hit.metadata.datasetId];
          if (resultDatasets.some((id) => id != null && id !== datasetId)) continue;
          const decision = byDataId.get(hit.metadata.data_id.toLowerCase());
          if (!decision || (!terms.includes(genericTopic) && !decision.topics.some((topic) => terms.includes(topic)))) continue;
          matches.set(decision.memoryId, { outcome: decision.outcome, topics: decision.topics });
          if (matches.size === 3) break;
        }
        return [...matches.values()];
      } catch {
        throw new Error('Review memory search is unavailable.');
      }
    },
  };
}
