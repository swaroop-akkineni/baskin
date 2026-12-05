import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { Output, ToolLoopAgent, stepCountIs } from 'ai';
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
  const { expense, contextStatus, researchHints } = JSON.parse(input);
  const prompt = { expense, contextStatus };
  if (Array.isArray(researchHints) && researchHints.length) {
    prompt.researchHints = researchHints.slice(0, 3).map(({ lessonId, appliesWhen, check }) =>
      ({ lessonId, appliesWhen, check }));
  }
  const catalog = JSON.parse(manifest);
  const { tools, webSources, disclosedSources, disclosedRules } = expenseTools({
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
  const provider = createOpenAICompatible({
    name: 'expense-review',
    apiKey: process.env.MODEL_API_KEY,
    baseURL: config.baseURL,
    supportsStructuredOutputs: true,
  });
  const agent = new ToolLoopAgent({
    model: provider.chatModel(config.modelId),
    instructions, tools,
    output: Output.object({ name: 'ExpenseReview', schema: expenseReportSchema }),
    stopWhen: stepCountIs(maxSteps),
    maxOutputTokens: config.maxOutputTokens,
    maxRetries: 1,
    prepareStep: ({ stepNumber }) => {
      if (stepNumber === 0) return { toolChoice: { type: 'tool', toolName: 'context_catalog' } };
      if (stepNumber === maxSteps - 1) return { toolChoice: 'none' };
    },
  });
  const result = await agent.generate({
    prompt: JSON.stringify(prompt),
    abortSignal: AbortSignal.timeout(config.timeoutMs),
  });
  if (!result.steps[0]?.toolResults.some(({ toolName }) => toolName === 'context_catalog')) {
    throw new Error('The reviewer did not open its context catalog.');
  }
  const output = result.output;
  if (output.policies.some(({ revisionId, ruleIndex }) => !disclosedRules.has(revisionId + ':' + ruleIndex)) ||
      output.citations.some(({ sourceId, quote }) => !quote.trim() ||
        !disclosedSources.get(sourceId)?.some((excerpt) => excerpt.includes(quote)))) {
    throw new Error('The review cited records that were not disclosed to the agent.');
  }
  const report = { ...output, webSources };
  await writeFile(resultPath, JSON.stringify(report));
}

main().catch((error) => {
  console.error('Expense agent failed:', error.name);
  process.exitCode = 1;
});
