import { readFile } from 'node:fs/promises';

const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const noHints = async () => [];
const categories = new Set(['wellness', 'gym', 'education']);
const items = [
  [/\bcertification workshops?\b/i, 'certification workshop'],
  [/\b(?:fitness |yoga |pilates |spin )?class[ -]packs?\b/i, 'fitness class pack'],
  [/\b(?:fitness|yoga|pilates|spin) class(?:es)?\b(?![ -]packs?\b)/i, 'fitness class'],
  [/\bgym memberships?\b/i, 'gym membership'],
  [/\b(?:event|evening) pass(?:es)?\b/i, 'event pass'],
  [/\b(?:airfare|airline tickets?)\b/i, 'airfare'],
];

const allowedTopics = new Set([...categories, ...items.map(([, label]) => label)]);

function lookupTerms(expense) {
  const category = expense?.categoryHint?.toLowerCase();
  const labels = categories.has(category) ? [category] : [];
  // Only vocabulary chosen here can leave Baskin. Never send the text that matched.
  for (const [pattern, label] of items) {
    if (pattern.test(expense?.receiptText ?? '')) labels.push(label);
  }
  return labels;
}

function approvedLessons(manifest, datasetId) {
  if (manifest?.datasetId?.toLowerCase() !== datasetId || !Array.isArray(manifest.lessons)) {
    throw new Error('Invalid lesson manifest.');
  }
  const byDocument = new Map();
  const lessonIds = new Set();
  for (const { dataId, lessonId, appliesWhen, check, topics, retiredAt } of manifest.lessons) {
    if (retiredAt) continue;
    if (typeof dataId !== 'string' || !uuid.test(dataId) ||
        typeof lessonId !== 'string' || !/^[a-z\d_-]{1,80}$/i.test(lessonId) ||
        typeof appliesWhen !== 'string' || !appliesWhen.trim() || appliesWhen.length > 200 ||
        typeof check !== 'string' || !check.trim() || check.length > 500 ||
        !Array.isArray(topics) || !topics.length || !topics.every((topic) => allowedTopics.has(topic)) ||
        new Set(topics).size !== topics.length || byDocument.has(dataId.toLowerCase()) || lessonIds.has(lessonId)) {
      throw new Error('Invalid lesson manifest.');
    }
    byDocument.set(dataId.toLowerCase(), {
      topics, hint: { lessonId, appliesWhen: appliesWhen.trim(), check: check.trim() },
    });
    lessonIds.add(lessonId);
  }
  return byDocument;
}

export async function makeReviewMemory(env = process.env, fetchImpl = fetch) {
  const [base, key, tenant, dataset, file] = [
    'COGNEE_BASE_URL', 'COGNEE_API_KEY', 'COGNEE_TENANT_ID', 'COGNEE_DATASET_ID', 'COGNEE_LESSONS_FILE',
  ].map((name) => env[name]?.trim() || '');
  if (![base, key, tenant, dataset, file].some(Boolean)) return noHints;
  try {
    const url = new URL(base);
    if (url.protocol !== 'https:' || ![url.origin, url.origin + '/'].includes(base) ||
        !key || !tenant || !uuid.test(dataset) || !file) throw new Error('Invalid Cognee configuration.');
    const datasetId = dataset.toLowerCase();
    const lessons = approvedLessons(JSON.parse(await readFile(file, 'utf8')), datasetId);
    return async (expense) => {
      try {
        const terms = lookupTerms(expense);
        if (!terms.length || !lessons.size) return [];
        const response = await fetchImpl(url.origin + '/api/v1/recall', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2000),
          headers: { 'Content-Type': 'application/json', 'X-Api-Key': key, 'X-Tenant-Id': tenant },
          body: JSON.stringify({ searchType: 'CHUNKS', datasetIds: [datasetId], topK: 6,
            query: 'Expense review checks for ' + terms.join(', ') }),
        });
        if (!response.ok) return [];
        const hits = await response.json();
        if (!Array.isArray(hits)) return [];
        const hints = new Set();
        for (const hit of hits) {
          if (hit?.source !== 'graph' || typeof hit.metadata?.data_id !== 'string') continue;
          if ([hit.dataset_id, hit.metadata.dataset_id].some((id) => id != null && id !== datasetId)) continue;
          const lesson = lessons.get(hit.metadata.data_id.toLowerCase());
          if (lesson?.topics.some((topic) => terms.includes(topic))) hints.add(lesson.hint);
          if (hints.size === 3) break;
        }
        return [...hints];
      } catch {
        return [];
      }
    };
  } catch {
    console.warn('Review memory disabled. Check Cognee configuration and lesson manifest.');
    return noHints;
  }
}
