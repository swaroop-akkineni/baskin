import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { makeReviewMemory } from '../review-memory.js';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const demoLessons = [
  {
    lessonId: 'baskin-demo-workshop',
    topics: ['education', 'certification workshop'],
    appliesWhen: 'An education expense is described as a certification workshop or course package.',
    check: 'Check the itemized invoice for separate exam registration and training fees before applying the current policy.',
  },
  {
    lessonId: 'baskin-demo-fitness',
    topics: ['wellness', 'gym', 'fitness class pack', 'fitness class', 'gym membership'],
    appliesWhen: 'A wellness or gym expense is described as a fitness class pack.',
    check: 'Check whether the invoice covers a fixed number of classes, a recurring gym membership, or both.',
  },
  {
    lessonId: 'baskin-demo-airfare',
    topics: ['airfare'],
    appliesWhen: 'A business travel expense is for airfare booked through a travel agency.',
    check: 'Match the agency confirmation to the current finance booking and verify the travel dates against the assignment.',
  },
].map((lesson) => {
  const text = `Synthetic Baskin lesson ${lesson.lessonId}\nTopics: ${lesson.topics.join(', ')}\nWhen it applies: ${lesson.appliesWhen}\nWhat to check: ${lesson.check}`;
  return { lesson, text, contentHash: createHash('md5').update(text).digest('hex') };
});

class SeedError extends Error {}

async function seed() {
  const {
    COGNEE_BASE_URL: baseUrl, COGNEE_API_KEY: apiKey, COGNEE_TENANT_ID: tenantId,
    COGNEE_DATASET_ID: datasetId, COGNEE_LESSONS_FILE: manifestPath,
  } = process.env;
  const origin = URL.canParse(baseUrl ?? '') ? new URL(baseUrl) : null;
  if (origin?.protocol !== 'https:' || origin.href !== `${origin.origin}/` ||
      !apiKey?.trim() || !tenantId?.trim() || !uuid.test(datasetId ?? '') || !manifestPath?.trim()) {
    throw new SeedError('Set the Cognee HTTPS API origin, key, tenant ID, dataset UUID, and lesson manifest path.');
  }

  const existing = await readFile(manifestPath, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw new SeedError('Could not read the existing lesson manifest.');
  });
  let oldManifest;
  if (existing !== null) {
    try { oldManifest = JSON.parse(existing); } catch { /* Report the same message for an unrelated file. */ }
    if (oldManifest?.datasetId !== datasetId || !Array.isArray(oldManifest.lessons) ||
        oldManifest.lessons.length !== demoLessons.length || !demoLessons.every(({ lesson }) => oldManifest.lessons.some((row) =>
          row?.lessonId === lesson.lessonId && uuid.test(row.dataId ?? '') &&
          JSON.stringify(row.topics) === JSON.stringify(lesson.topics) &&
          row.appliesWhen === lesson.appliesWhen && row.check === lesson.check))) {
      throw new SeedError('The manifest path already contains a different file. Choose a new path.');
    }
  }

  const datasetPath = `/api/v1/datasets/${datasetId}`;
  const headers = { 'X-Api-Key': apiKey, 'X-Tenant-Id': tenantId };
  async function request(path, options = {}) {
    const response = await fetch(new URL(path, origin), {
      ...options, headers, redirect: 'error', signal: AbortSignal.timeout(options.body ? 120_000 : 10_000),
    });
    if (!response.ok) throw new SeedError(`Cognee ${options.method ?? 'GET'} returned HTTP ${response.status}.`);
    return response.json();
  }

  async function listDemoDocuments() {
    const rows = await request(`${datasetPath}/data?limit=${demoLessons.length + 1}`);
    if (!Array.isArray(rows)) throw new SeedError('Cognee returned an invalid dataset listing.');
    const documents = new Map();
    for (const row of rows) {
      const id = row?.externalMetadata?.lessonId;
      const known = demoLessons.find(({ lesson, contentHash }) => lesson.lessonId === id && contentHash === row.contentHash);
      if (!known || !uuid.test(row.id ?? '') || documents.has(id)) {
        throw new SeedError('Use a dedicated dataset containing only the built-in Baskin demo lessons.');
      }
      documents.set(id, row.id);
    }
    return documents;
  }

  let documents = await listDemoDocuments();
  async function completedDocuments() {
    const status = await request(`${datasetPath}/processing-status`);
    if (!Array.isArray(status?.items)) throw new SeedError('Cognee returned an invalid processing status.');
    return new Set(status.items.filter((item) => item?.completed === true).map(({ id }) => id));
  }

  let completed = await completedDocuments();
  const pending = demoLessons.filter(({ lesson }) => !completed.has(documents.get(lesson.lessonId)));
  if (pending.length) {
    const body = new FormData();
    body.append('datasetId', datasetId);
    body.append('run_in_background', 'false');
    body.append('external_metadata', JSON.stringify(pending.map(({ lesson }) => ({ lessonId: lesson.lessonId }))));
    for (const { text } of pending) body.append('raw_data', text);
    await request('/api/v1/remember', { method: 'POST', body });
    documents = await listDemoDocuments();
    completed = await completedDocuments();
  }

  const lessons = demoLessons.map(({ lesson }) => {
    const dataId = documents.get(lesson.lessonId);
    if (!dataId || !completed.has(dataId)) throw new SeedError('A demo lesson has not finished indexing. Run the seed again to retry.');
    return { dataId, ...lesson };
  });
  if (oldManifest) {
    if (!lessons.every(({ lessonId, dataId }) => oldManifest.lessons.some((row) => row.lessonId === lessonId && row.dataId === dataId))) {
      throw new SeedError('The existing lesson manifest points to different document IDs. Choose a new path.');
    }
  } else {
    await writeFile(manifestPath, `${JSON.stringify({ datasetId, lessons }, null, 2)}\n`, { flag: 'wx', mode: 0o600 }).catch(() => {
      throw new SeedError('Could not create the lesson manifest. Check that the parent directory exists and the path is unused.');
    });
  }
  const recall = await makeReviewMemory();
  const hints = await recall({ categoryHint: 'education', receiptText: 'Certification workshop' });
  if (!hints.some(({ lessonId }) => lessonId === 'baskin-demo-workshop')) {
    throw new SeedError('The manifest is ready, but the workshop lesson was not recalled. Rerun once the Cognee workspace is warm.');
  }
  console.log(`Verified ${lessons.length} synthetic review lessons, their local manifest, and workshop recall.`);
}

try {
  await seed();
} catch (error) {
  console.error(error instanceof SeedError ? error.message : 'Cognee lesson seeding failed. Check the workspace and try again.');
  process.exitCode = 1;
}
