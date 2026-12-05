import { createHash } from 'node:crypto';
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
  [/\b(?:bagels?|sandwich(?:es)?|food|meals?)\b/i, 'food'],
  [/\b(?:airfare|airline tickets?)\b/i, 'airfare'],
];

const allowedTopics = new Set([...categories, ...items.map(([, label]) => label)]);

export const isReviewLessonTopic = (topic) => allowedTopics.has(topic);

function lookupTerms(expense) {
  const category = expense?.categoryHint?.toLowerCase();
  const labels = categories.has(category) ? [category] : [];
  // Only vocabulary chosen here can leave Baskin. Never send the text that matched.
  for (const [pattern, label] of items) {
    if (pattern.test(expense?.receiptText ?? '')) labels.push(label);
  }
  return labels;
}

function validLesson(row) {
  return row && typeof row.lessonId === 'string' && /^[a-z\d_-]{1,80}$/i.test(row.lessonId) &&
    typeof row.appliesWhen === 'string' && row.appliesWhen.trim() && row.appliesWhen.length <= 200 &&
    typeof row.check === 'string' && row.check.trim() && row.check.length <= 500 &&
    Array.isArray(row.topics) && row.topics.length > 0 && row.topics.every(isReviewLessonTopic) &&
    new Set(row.topics).size === row.topics.length;
}

function approvedLessons(rows) {
  if (!Array.isArray(rows)) throw new Error('Invalid lesson registry.');
  const documents = new Map();
  const lessonIds = new Set();
  for (const row of rows) {
    if (row?.retiredAt) continue;
    if (!validLesson(row) || typeof row.dataId !== 'string' || !uuid.test(row.dataId) || documents.has(row.dataId.toLowerCase()) ||
        lessonIds.has(row.lessonId)) throw new Error('Invalid lesson registry.');
    const { lessonId, topics, appliesWhen, check } = row;
    documents.set(row.dataId.toLowerCase(), {
      topics, hint: { lessonId, appliesWhen: appliesWhen.trim(), check: check.trim() },
    });
    lessonIds.add(lessonId);
  }
  return documents;
}

const connectionFields = ['COGNEE_BASE_URL', 'COGNEE_API_KEY', 'COGNEE_TENANT_ID', 'COGNEE_DATASET_ID'];

function connection(env, fetchImpl) {
  const [base, key, tenant, dataset] = connectionFields.map((name) => env[name]?.trim() || '');
  if (!URL.canParse(base) || !key || !tenant || !uuid.test(dataset)) return null;
  const url = new URL(base);
  if (url.protocol !== 'https:' || ![url.origin, url.origin + '/'].includes(base)) return null;
  return {
    datasetId: dataset.toLowerCase(),
    async request(path, options = {}, timeout = 10_000) {
      const response = await fetchImpl(url.origin + '/api/v1/' + path, {
        ...options, redirect: 'error', signal: AbortSignal.timeout(timeout),
        headers: { ...options.headers, 'X-Api-Key': key, 'X-Tenant-Id': tenant },
      });
      if (!response.ok) throw new Error('Cognee request failed.');
      return response.json();
    },
  };
}

export async function makeReviewMemory(env = process.env, fetchImpl = fetch, getHumanLessons = () => []) {
  const cloud = connection(env, fetchImpl);
  const file = env.COGNEE_LESSONS_FILE?.trim();
  if (!cloud) {
    if (file || connectionFields.some((key) => env[key]?.trim())) {
      console.warn('Review memory disabled. Check Cognee connection settings.');
    }
    return noHints;
  }
  const { datasetId, request } = cloud;
  let seeds = new Map();
  if (file) {
    try {
      const manifest = JSON.parse(await readFile(file, 'utf8'));
      if (manifest?.datasetId?.toLowerCase() !== datasetId) throw new Error('Wrong lesson manifest.');
      seeds = approvedLessons(manifest.lessons);
    } catch {
      console.warn('Seed lessons unavailable. Check the configured lesson manifest.');
    }
  }
  return async (expense) => {
    try {
      const terms = lookupTerms(expense);
      if (!terms.length) return [];
      let humans = new Map();
      try {
        const rows = await getHumanLessons(datasetId);
        humans = approvedLessons(rows.filter((row) => row?.datasetId?.toLowerCase() === datasetId &&
          (!row.indexStatus || row.indexStatus === 'indexed')));
      } catch { /* Seed lessons remain usable if the ledger cannot be read. */ }
      if (!humans.size && !seeds.size) return [];
      const hits = await request('recall', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ searchType: 'CHUNKS', datasetIds: [datasetId], topK: 6,
          query: 'Expense review checks for ' + terms.join(', ') }),
      }, 2000);
      if (!Array.isArray(hits)) return [];
      const hints = new Map();
      for (const hit of hits) {
        if (hit?.source !== 'graph' || typeof hit.metadata?.data_id !== 'string') continue;
        if ([hit.dataset_id, hit.metadata.dataset_id].some((id) => id != null && id !== datasetId)) continue;
        const id = hit.metadata.data_id.toLowerCase();
        const lesson = humans.get(id) ?? seeds.get(id);
        if (lesson?.topics.some((topic) => terms.includes(topic)) && !hints.has(lesson.hint.lessonId)) {
          hints.set(lesson.hint.lessonId, lesson.hint);
        }
        if (hints.size === 3) break;
      }
      return [...hints.values()];
    } catch {
      return [];
    }
  };
}

export function makeReviewLessonPublisher(env = process.env, fetchImpl = fetch) {
  const cloud = connection(env, fetchImpl);
  if (!cloud) return null;
  const { datasetId, request } = cloud;
  const datasetPath = 'datasets/' + datasetId;
  return {
    datasetId,
    async remember(lesson) {
      try {
        if (!validLesson(lesson) || lesson.retiredAt || (lesson.datasetId && lesson.datasetId !== datasetId)) {
          throw new Error('Invalid lesson.');
        }
        const { lessonId, appliesWhen, check, topics } = lesson;
        const text = `Baskin lesson ${lessonId}\nTopics: ${[...topics].sort().join(', ')}\nWhen it applies: ${appliesWhen.trim()}\nWhat to check: ${check.trim()}`;
        // This is Cognee's content lookup key. The dataset, opaque ID and completion stamp must also match.
        const hash = createHash('md5').update(text).digest('hex');
        async function findIndexed() {
          const rows = await request(`${datasetPath}/data?content_hash=${hash}&limit=2`);
          if (!Array.isArray(rows)) throw new Error('Invalid lookup.');
          if (rows.length === 0) return null;
          const [row] = rows;
          if (rows.length !== 1 || row?.contentHash !== hash || row.externalMetadata?.lessonId !== lessonId ||
              typeof row.id !== 'string' || !uuid.test(row.id)) throw new Error('Conflicting document identity.');
          const status = await request(datasetPath + '/processing-status');
          if (!Array.isArray(status?.items)) throw new Error('Invalid document status.');
          return status.items.some((item) => item?.id === row.id && item.completed === true) ? row.id : null;
        }
        const existing = await findIndexed();
        if (existing) return existing;
        const body = new FormData();
        body.set('datasetId', datasetId);
        body.set('run_in_background', 'false');
        body.set('external_metadata', JSON.stringify([{ lessonId }]));
        body.set('data', new Blob([text], { type: 'text/plain' }), lessonId + '.txt');
        await request('remember', { method: 'POST', body }, 120_000);
        const indexed = await findIndexed();
        if (!indexed) throw new Error('Document not indexed.');
        return indexed;
      } catch {
        throw new Error('Review lesson publication could not be verified.');
      }
    },
  };
}
