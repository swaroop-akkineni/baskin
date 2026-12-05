import assert from 'node:assert/strict';
import { companyWorkspace } from '../company-workspace.js';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { promisify } from 'node:util';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { assessExpense, resolveBudget } from '../expense-decision.js';
import { expenseWorkspaceFiles, withExpenseWorkspace } from '../expense-workspace.js';
import { makeSandboxWorker } from '../sandbox.js';
import { makeStorage } from '../storage.js';
import { cases } from './expense-cases.js';
import { companyExpenseCases } from './company-expenses.js';

const archil = process.env.EXPENSE_EVAL_ARCHIL === '1';
const live = archil || process.env.EXPENSE_EVAL_LIVE === '1';
const apiKey = process.env.MODEL_API_KEY || process.env.OPENAI_API_KEY;
const modelId = process.env.MODEL_ID || 'gpt-4.1-mini';
const worker = fileURLToPath(new URL('../expense-worker.js', import.meta.url));
const instructions = fileURLToPath(new URL('../agent/expense-instructions.md', import.meta.url));
const runId = randomUUID();
let archilStorage;
let temporaryDisk;
if (archil) {
  before(async () => {
    assert.ok(apiKey, 'Set MODEL_API_KEY or OPENAI_API_KEY for Archil evals.');
    assert.ok(process.env.ARCHIL_API_KEY && process.env.ARCHIL_REGION,
      'Set ARCHIL_API_KEY and ARCHIL_REGION for Archil evals.');
    if (!process.env.ARCHIL_DISK_ID) {
      const { createDisk } = await import('disk');
      ({ disk: temporaryDisk } = await createDisk({ name: 'baskin-eval-' + randomUUID() }));
      process.env.ARCHIL_DISK_ID = temporaryDisk.id;
      console.log('[archil] created disposable eval disk', { diskId: temporaryDisk.id });
    }
    archilStorage = await makeStorage();
    assert.equal(archilStorage.mode, 'archil');
  });
  after(async () => {
    if (!temporaryDisk) return;
    await temporaryDisk.delete();
    console.log('[archil] removed disposable eval disk', { diskId: temporaryDisk.id });
  });
}

function completion(request, fixture, step) {
  const tool = (id, name, args) => ({
    id, type: 'function', function: { name, arguments: JSON.stringify(args) },
  });
  let toolCalls = [];
  if (step === 0) {
    assert.ok(request.tools.some(({ function: fn }) => fn.name === 'context_catalog'));
    assert.ok(request.messages.some(({ content }) => typeof content === 'string' && content.includes('"catalog"')));
    assert.equal(request.response_format, undefined);
    assert.equal(request.tool_choice, 'required');
    toolCalls = fixture.replayCatalogOnly
      ? [tool('catalog', 'context_catalog', { system: null, query: '', offset: 0 })]
      : [fixture.policy, ...fixture.records].map((_, index) =>
        tool('record-' + index, 'read_context_record', { handle: String(index), textOffset: 0, ruleOffset: 0 }));
    if (fixture.web) toolCalls.push(tool('web', 'research_merchant', {}));
  } else if (step >= 2) {
    assert.equal(request.tools, undefined);
    assert.equal(request.response_format.type, 'json_schema');
    assert.ok(request.messages.some(({ content }) => typeof content === 'string' && content.includes('"policyRules"')));
    const properties = request.response_format.json_schema.schema.properties;
    const policyVariants = properties.determination.anyOf.slice(0, 2);
    assert.deepEqual(policyVariants.flatMap(({ properties: fields }) =>
      fields.controllingPolicyReference.enum || [fields.controllingPolicyReference.const]),
    [fixture.policy.id + ':0', fixture.policy.id + ':1']);
    for (const sourceId of fixture.required) {
      assert.ok(properties.evidenceReferences.items.enum.includes(sourceId + '/0'));
    }
  }
  const proposal = {
    category: fixture.category, tags: [fixture.category],
    reason: 'Scripted proposal for the deterministic tool and decision check.',
    determination: {
      decision: fixture.decision,
      eligibleMinor: fixture.decision === 'approve' ? fixture.expense.amountMinor :
        fixture.decision === 'decline' ? 0 : null,
      ...(fixture.decision !== 'escalate' && {
        controllingPolicyReference: step === 2 && fixture.web && fixture.decision === 'decline' ?
          undefined : fixture.policy.id + ':' + fixture.ruleIndex,
        additionalPolicyReferences: [],
      }),
    },
    evidenceReferences: fixture.required.map((sourceId) => sourceId + '/0'),
  };
  const missingOutput = step === 2 && fixture.web && fixture.decision === 'approve';
  return {
    id: 'fixture-' + step, created: 0, model: request.model,
    choices: [{ index: 0, finish_reason: toolCalls.length ? 'tool_calls' : 'stop',
      message: { role: 'assistant', content: toolCalls.length || missingOutput ? null :
        step === 1 ? 'Investigation complete.' : JSON.stringify(proposal),
        ...(toolCalls.length && { tool_calls: toolCalls }) } }],
  };
}

for (const fixture of [...cases, ...companyExpenseCases]) {
  test((archil ? 'Archil eval ' : live ? 'Model eval ' : 'Deterministic replay ') + fixture.name,
    { timeout: archil ? 200_000 : 110_000 }, async (t) => {
    if (live) assert.ok(apiKey, 'Set MODEL_API_KEY or OPENAI_API_KEY for live model evals.');
    const dir = await mkdtemp(join(tmpdir(), 'baskin-eval-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    let modelCalls = 0;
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
        res.end(JSON.stringify(completion(body, fixture, modelCalls++)));
      } else {
        res.writeHead(404).end();
      }
    });
    let origin;
    if (!archil) {
      await new Promise((ok, reject) => mocks.once('error', reject).listen(0, '127.0.0.1', ok));
      t.after(() => mocks.close());
      origin = 'http://127.0.0.1:' + mocks.address().port;
    }
    const storage = archilStorage || {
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
    const workspace = companyWorkspace(storage, 'eval-' + (fixture.company ?? 'demo') + '-' + runId);
    async function runReview(mount) {
      if (mount) {
        assert.equal(mount.readOnly, true);
        assert.ok(mount.subdirectory.startsWith('orgs/' + workspace.id + '/expense-workspaces/'));
      }
      const input = join(dir, 'input.json');
      const output = join(dir, 'output.json');
      const payload = { expense: fixture.expense, reviewId: randomUUID() };
      let report;
      if (archil) {
        const run = await makeSandboxWorker({
          kind: 'expense-eval',
          entry: new URL('../expense-worker.js', import.meta.url),
          instructionsPath: new URL('../agent/expense-instructions.md', import.meta.url),
          extraEnv: fixture.web ? { BASKIN_EVAL_SEARCH_FIXTURE: JSON.stringify({ results: { web: [fixture.web] } }) } : {},
        });
        report = await run(payload, [], expenseWorkspaceFiles({ published: [fixture.policy], evidence: fixture.records }));
      } else {
        await writeFile(input, JSON.stringify(payload));
        await promisify(execFile)(process.execPath, [worker, input, output, instructions], {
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
        report = JSON.parse(await readFile(output, 'utf8'));
      }
      if (!live && fixture.web && fixture.decision !== 'escalate') assert.equal(modelCalls, 4);
      const expense = { ...fixture.expense, receiptText: fixture.receiptText ?? '' };
      const decision = assessExpense(report, expense, [fixture.policy], fixture.records);
      assert.equal(decision.decision, fixture.decision, JSON.stringify({
        reason: decision.reason, proposal: report.decision, modelReason: report.reason,
        policies: report.policies, citations: report.citations,
      }));
      if (fixture.ruleIndex !== undefined) {
        assert.ok(report.policies.some(({ revisionId, ruleIndex }) =>
          revisionId === fixture.policy.id && ruleIndex === fixture.ruleIndex), 'Expected a citation to the controlling rule.');
      }
      for (const id of fixture.required) {
        assert.ok(report.citations.some(({ sourceId }) => sourceId === id), 'Missing citation for ' + id);
      }
      if (fixture.web && archil) {
        assert.ok(report.webSources.some(({ url }) => url === fixture.web.url), 'Expected an actual search tool invocation on the fixture.');
      } else if (fixture.web) {
        assert.equal(searchCalls, 1);
        assert.deepEqual(requests[0], { query: 'Business profile and products for merchant: Northstar House', count: 4 });
      }
      if (decision.decision === 'approve') {
        assert.equal(decision.eligibleMinor, fixture.eligibleMinor ?? fixture.expense.amountMinor);
        const allocation = resolveBudget(fixture.priorApprovals ?? {}, { default: { currency: 'USD', limitMinor: 100000 } },
          'USD', decision.eligibleMinor, decision.budgetBucket);
        assert.equal(allocation.approvedMinor, fixture.approvedMinor ?? fixture.expense.amountMinor);
      }
    }
    if (archil) await runReview();
    else await withExpenseWorkspace({
      storage: workspace, published: [fixture.policy], evidence: fixture.records,
    }, ([mount]) => runReview(mount));
  });
}

test('Archil eval company workspace isolation on a shared disk', { skip: !archil, timeout: 90_000 }, async () => {
  const { createSandbox } = await import('disk');
  const first = companyExpenseCases[0];
  const second = companyExpenseCases.find(({ company }) => company !== first.company);
  const stage = (fixture, run) => withExpenseWorkspace({
    storage: companyWorkspace(archilStorage, 'eval-' + fixture.company + '-' + runId),
    published: [fixture.policy], evidence: fixture.records,
  }, run);

  await stage(first, (firstMounts) => stage(second, async (secondMounts) => {
    for (const [fixture, mounts] of [[first, firstMounts], [second, secondMounts]]) {
      const sandbox = await createSandbox({
        name: 'baskin-eval-isolation-' + randomUUID(), baseImage: 'node:22-bookworm-slim',
        memSizeMiB: 1024, maxTtlSeconds: 180, onTimeout: 'delete', mounts,
      });
      try {
        const probe = await sandbox.exec(`node -e '
          const fs = require("node:fs");
          const files = fs.readdirSync("/context", { recursive: true }).sort();
          const read = (path) => JSON.parse(fs.readFileSync("/context/" + path));
          console.log(JSON.stringify({
            files, catalog: read("catalog.json"), policy: read("records/0.json"),
            evidence: read("records/1.json")
          }));
        '`, { timeoutSeconds: 20 });
        assert.equal(probe.exitCode, 0);
        const { files, catalog, policy, evidence } = JSON.parse(probe.stdout);
        assert.deepEqual(files, ['catalog.json', 'records', 'records/0.json', 'records/1.json']);
        assert.deepEqual(catalog.map(({ id }) => id), [fixture.policy.id, fixture.records[0].id]);
        assert.equal(policy.text, fixture.policy.text);
        assert.deepEqual(evidence, fixture.records[0]);
      } finally {
        await sandbox.stop();
        await sandbox.delete();
      }
    }
  }));
});
