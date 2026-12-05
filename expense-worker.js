import { readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { Output, ToolLoopAgent, stepCountIs } from 'ai';
import { getAgentConfig } from './agent/config.js';
import { expenseReportSchema } from './agent/expense-schema.js';
import { expenseTools } from './agent/expense-tools.js';

async function main() {
  const [inputPath, resultPath, instructionsPath] = process.argv.slice(2);
  const directory = dirname(resolve(inputPath));
  const [input, policies, companyContext, instructions] = await Promise.all([
    readFile(inputPath, 'utf8'),
    readFile(resolve(directory, 'policies.json'), 'utf8'),
    readFile(resolve(directory, 'company.json'), 'utf8'),
    readFile(instructionsPath, 'utf8'),
  ]);
  const { expense, contextStatus } = JSON.parse(input);
  const published = JSON.parse(policies);
  const company = JSON.parse(companyContext);
  const { tools, webSources } = expenseTools({
    expense, published, company,
    searchKey: process.env.YOU_API_KEY,
    searchUrl: process.env.YOU_SEARCH_URL || 'https://ydc-index.io/v1/search',
  });
  const config = getAgentConfig();
  const maxSteps = Math.max(company.length ? 4 : 3, config.maxSteps);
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
      if (stepNumber === 0) return { toolChoice: { type: 'tool', toolName: 'read_published_policies' } };
      if (stepNumber === 1 && company.length) return { toolChoice: { type: 'tool', toolName: 'read_company_context' } };
      if (stepNumber === maxSteps - 1) return { toolChoice: 'none' };
    },
  });
  const result = await agent.generate({
    prompt: JSON.stringify({ expense, companyRecordCount: company.length, contextStatus }),
    abortSignal: AbortSignal.timeout(config.timeoutMs),
  });
  if (!result.steps[0]?.toolResults.some(({ toolName }) => toolName === 'read_published_policies')) {
    throw new Error('The reviewer did not read the published policies.');
  }
  if (company.length && !result.steps[1]?.toolResults.some(({ toolName }) => toolName === 'read_company_context')) {
    throw new Error('The reviewer did not read company context.');
  }
  const report = { ...result.output, webSources };
  await writeFile(resultPath, JSON.stringify(report));
  console.log(JSON.stringify(report));
}

main().catch((error) => {
  console.error('Expense agent failed:', error.name);
  process.exitCode = 1;
});
