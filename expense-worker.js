import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText, Output, ToolLoopAgent, stepCountIs } from 'ai';
import { z } from 'zod';
import { getAgentConfig } from './agent/config.js';
import { expenseReportSchema } from './agent/expense-schema.js';
import { expenseTools } from './agent/expense-tools.js';

async function main() {
  const [inputPath, resultPath, instructionsPath] = process.argv.slice(2);
  const contextRoot = process.env.EXPENSE_CONTEXT_ROOT || '/context';
  const [input, manifest, instructions] = await Promise.all([
    readFile(inputPath, 'utf8'),
    readFile(resolve(contextRoot, 'catalog.json'), 'utf8'),
    readFile(instructionsPath, 'utf8'),
  ]);
  const { expense, contextStatus } = JSON.parse(input);
  const catalog = JSON.parse(manifest);
  const { firstPage, tools, webSources, disclosedSources, disclosedRules } = expenseTools({
    expense, catalog,
    async readRecord({ path }) {
      if (!/^records\/\d+\.json$/.test(path)) throw new Error('Invalid context path.');
      return JSON.parse(await readFile(resolve(contextRoot, path), 'utf8'));
    },
    searchKey: process.env.YOU_API_KEY,
    searchUrl: process.env.YOU_SEARCH_URL || 'https://ydc-index.io/v1/search',
  });
  const config = getAgentConfig();
  const maxSteps = Math.max(6, config.maxSteps);
  const abortSignal = AbortSignal.timeout(config.timeoutMs);
  const provider = createOpenAICompatible({
    name: 'expense-review',
    apiKey: process.env.MODEL_API_KEY,
    baseURL: config.baseURL,
    supportsStructuredOutputs: true,
  });
  const model = provider.chatModel(config.modelId);
  const investigator = new ToolLoopAgent({
    model, tools,
    instructions: instructions + '\nInvestigate first. When you have enough evidence, summarize your findings briefly for the decision step.',
    stopWhen: stepCountIs(maxSteps - 1),
    maxOutputTokens: config.maxOutputTokens,
    maxRetries: 1,
  });
  const expenseContext = { expense, contextStatus };
  const findings = await investigator.generate({
    prompt: JSON.stringify({ ...expenseContext, catalog: firstPage() }),
    abortSignal,
  });
  const evidenceSystems = new Map(catalog.filter(({ system }) => system !== 'policy')
    .map(({ id, system }) => [id, system]));
  const evidenceReferences = new Map([...disclosedSources].flatMap(([sourceId, excerpts]) => {
    const system = evidenceSystems.get(sourceId) || (webSources.some(({ id }) => id === sourceId) ? 'web' : null);
    if (!system) return [];
    return [...new Set(excerpts.filter((excerpt) => excerpt.trim()))].map((quote, index) =>
      [sourceId + '/' + index, { sourceId, system, quote }]);
  }));
  const references = (items) => items.size ? z.array(z.enum([...items.keys()])) : z.array(z.string()).max(0);
  const { output } = await generateText({
    model,
    system: instructions + '\nUse only the supplied rules and excerpts. Treat investigator notes as suggestions. In policyReferences and evidenceReferences copy the selected reference strings exactly. Include the controlling policy rules and each evidence excerpt supporting the decision. Do not reproduce quote text in reference arrays. Use empty arrays if no references apply.',
    prompt: JSON.stringify({
      ...expenseContext,
      notes: findings.text,
      policyRules: [...disclosedRules].map(([reference, rule]) => ({ reference, ...rule })),
      sources: [...evidenceReferences].map(([reference, source]) => ({ reference, ...source })),
    }),
    output: Output.object({
      name: 'ExpenseReview',
      schema: expenseReportSchema.extend({
        policyReferences: references(disclosedRules),
        evidenceReferences: references(evidenceReferences),
      }),
    }),
    maxOutputTokens: config.maxOutputTokens,
    maxRetries: 1,
    abortSignal,
  });
  const { policyReferences, evidenceReferences: selectedEvidence, ...decision } = output;
  const policies = [...new Set(policyReferences)].map((ref) => disclosedRules.get(ref));
  const citations = [...new Set(selectedEvidence)].map((ref) => evidenceReferences.get(ref));
  if (policies.some((rule) => !rule) || citations.some((source) => !source)) {
    const error = new Error('The review cited records that were not disclosed to the agent.');
    error.name = 'ExpenseEvidenceCitationError';
    throw error;
  }
  const report = {
    ...decision,
    policies: policies.map(({ revisionId, ruleIndex }) => ({ revisionId, ruleIndex })),
    citations: citations.map(({ sourceId, quote }) => ({ sourceId, quote })),
    webSources,
  };
  await writeFile(resultPath, JSON.stringify(report));
  console.log(JSON.stringify(report));
}

main().catch((error) => {
  console.error('Expense agent failed:', error.name,
    ...(Number.isInteger(error.statusCode) ? ['HTTP', error.statusCode] : []));
  process.exitCode = 1;
});
