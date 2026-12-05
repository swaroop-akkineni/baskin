import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { assessExpense, resolveBudget } from '../expense-decision.js';
import { withExpenseWorkspace } from '../expense-workspace.js';
import { cases } from './expense-cases.js';

const live = process.env.EXPENSE_EVAL_LIVE === '1';
const apiKey = process.env.MODEL_API_KEY || process.env.OPENAI_API_KEY;
const modelId = process.env.MODEL_ID || 'gpt-4.1-mini';
const worker = fileURLToPath(new URL('../expense-worker.js', import.meta.url));
const instructions = fileURLToPath(new URL('../agent/expense-instructions.md', import.meta.url));

function completion(request, fixture, step, citeHint) {
  const tool = (id, name, args) => ({
    id, type: 'function', function: { name, arguments: JSON.stringify(args) },
  });
  let toolCalls = [];
  if (step === 0) {
    toolCalls = [tool('catalog', 'context_catalog', { system: null, query: '', offset: 0 })];
  } else if (step === 1) {
    toolCalls = [fixture.policy, ...fixture.records].map((_, index) =>
      tool('record-' + index, 'read_context_record', { handle: String(index), textOffset: 0, ruleOffset: 0 }));
    if (fixture.web) toolCalls.push(tool('web', 'research_merchant', {}));
  }
  const proposal = {
    decision: fixture.decision, category: fixture.category, tags: [fixture.category],
    reason: 'Scripted proposal for the deterministic tool and decision check.',
    eligibleMinor: fixture.decision === 'approve' ? fixture.expense.amountMinor :
      fixture.decision === 'decline' ? 0 : null,
    policies: fixture.ruleIndex === undefined ? [] : [{ revisionId: fixture.policy.id, ruleIndex: fixture.ruleIndex }],
    citations: fixture.required.map((sourceId) => ({
      sourceId, quote: fixture.records.find(({ id }) => id === sourceId)?.text || fixture.web.description,
    })),
  };
  if (citeHint) {
    const { lessonId, check } = fixture.researchHints[0];
    proposal.citations.push({ sourceId: lessonId, quote: check });
  }
  return {
    id: 'fixture-' + step, created: 0, model: request.model,
    choices: [{ index: 0, finish_reason: toolCalls.length ? 'tool_calls' : 'stop',
      message: { role: 'assistant', content: toolCalls.length ? null : JSON.stringify(proposal),
        ...(toolCalls.length && { tool_calls: toolCalls }) } }],
  };
}

const travelWithHint = {
  ...cases.find(({ name }) => name === 'SOR · business travel'),
  name: 'Airfare lesson guides research but cannot be cited',
  researchHints: [{ lessonId: 'airfare-check', appliesWhen: 'Airfare for a client visit',
    check: 'Match the booking to Finance and verify the trip dates against the HR assignment.' }],
};
for (const fixture of [...cases, travelWithHint]) {
  test((live ? 'Model eval ' : 'Deterministic replay ') + fixture.name, { timeout: 110_000 }, async (t) => {
    if (live) assert.ok(apiKey, 'Set MODEL_API_KEY or OPENAI_API_KEY for live model evals.');
    const dir = await mkdtemp(join(tmpdir(), 'baskin-eval-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    let modelCalls = 0;
    let firstPrompt;
    let citeHint = false;
    let searchCalls = 0;
    const requests = [];
    const mocks = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/search') {
        searchCalls++;
        requests.push(body);
        res.end(JSON.stringify({ results: { web: fixture.web ? [fixture.web] : [] } }));
      } else if (!live && req.url === '/v1/chat/completions') {
        if (!modelCalls) firstPrompt = JSON.parse(body.messages.find(({ role }) => role === 'user').content);
        res.end(JSON.stringify(completion(body, fixture, modelCalls++, citeHint)));
      } else {
        res.writeHead(404).end();
      }
    });
    await new Promise((ok, reject) => mocks.once('error', reject).listen(0, '127.0.0.1', ok));
    t.after(() => mocks.close());
    const origin = 'http://127.0.0.1:' + mocks.address().port;
    const storage = {
      diskId: 'fixture-disk',
      async write(path, data) {
        const file = join(dir, path);
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, JSON.stringify(data));
      },
      async removeMany(paths) {
        await Promise.all(paths.map((path) => rm(join(dir, path), { force: true })));
      },
    };
    await withExpenseWorkspace({
      storage, root: 'orgs/fixture/', published: [fixture.policy], evidence: fixture.records,
    }, async ([mount]) => {
      assert.equal(mount.readOnly, true);
      const input = join(dir, 'input.json');
      const output = join(dir, 'output.json');
      const workerInput = { expense: fixture.expense };
      if (fixture.researchHints) workerInput.researchHints = fixture.researchHints;
      await writeFile(input, JSON.stringify(workerInput));
      const runWorker = () => promisify(execFile)(process.execPath, [worker, input, output, instructions], {
        env: {
          ...process.env,
          MODEL_BASE_URL: live ? process.env.MODEL_BASE_URL || 'https://api.openai.com/v1' : origin + '/v1',
          MODEL_API_KEY: live ? apiKey : 'fixture-key',
          MODEL_ID: live ? modelId : 'fixture-model',
          YOU_API_KEY: fixture.web ? 'fixture-search-key' : '',
          YOU_SEARCH_URL: origin + '/search',
          EXPENSE_CONTEXT_ROOT: join(dir, mount.subdirectory),
        },
      });
      await runWorker();
      if (!live) assert.deepEqual(firstPrompt, workerInput);
      const report = JSON.parse(await readFile(output, 'utf8'));
      const decision = assessExpense(report, fixture.expense, [fixture.policy], fixture.records);
      assert.equal(decision.decision, fixture.decision, decision.reason);
      if (fixture.ruleIndex !== undefined) {
        assert.ok(report.policies.some(({ revisionId, ruleIndex }) =>
          revisionId === fixture.policy.id && ruleIndex === fixture.ruleIndex), 'Expected a citation to the controlling rule.');
      }
      for (const id of fixture.required) {
        assert.ok(report.citations.some(({ sourceId }) => sourceId === id), 'Missing citation for ' + id);
      }
      if (fixture.web) {
        assert.equal(searchCalls, 1);
        assert.deepEqual(requests[0], { query: 'Business profile and products for merchant: Northstar House', count: 4 });
      }
      if (decision.decision === 'approve') {
        const allocation = resolveBudget({}, { default: { currency: 'USD', limitMinor: 100000 } },
          'USD', decision.eligibleMinor, decision.budgetBucket);
        assert.equal(allocation.approvedMinor, fixture.expense.amountMinor);
      }
      if (fixture.researchHints && !live) {
        citeHint = true;
        modelCalls = 0;
        await assert.rejects(runWorker(), { code: 1 });
        assert.equal(modelCalls, 3, 'The scripted model delivered its report with a forged citation.');
      }
    });
  });
}
