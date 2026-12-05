import { readFile, writeFile } from 'node:fs/promises';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { Output, ToolLoopAgent, stepCountIs } from 'ai';
import { getAgentConfig } from './agent/config.js';
import { reviewSchema } from './agent/schema.js';
import { policyTools } from './agent/tools.js';

async function main() {
  const [inputPath, resultPath, instructionsPath] = process.argv.slice(2);
  const [inputJson, instructions] = await Promise.all([
    readFile(inputPath, 'utf8'),
    readFile(instructionsPath, 'utf8'),
  ]);
  const { draft, published, feedback } = JSON.parse(inputJson);
  const config = getAgentConfig();
  const provider = createOpenAICompatible({
    name: 'policy-review',
    apiKey: process.env.MODEL_API_KEY,
    baseURL: config.baseURL,
    supportsStructuredOutputs: true,
  });

  const agent = new ToolLoopAgent({
    model: provider.chatModel(config.modelId),
    instructions: feedback ? instructions + '\nThe previous result failed verification. ' + feedback : instructions,
    tools: policyTools(published),
    output: Output.object({ name: 'PolicyReview', schema: reviewSchema }),
    stopWhen: stepCountIs(config.maxSteps),
    maxOutputTokens: config.maxOutputTokens,
    maxRetries: 1,
    prepareStep: ({ stepNumber }) => {
      if (stepNumber === 0 && published.length) {
        return { toolChoice: { type: 'tool', toolName: 'read_published_policies' } };
      }
      if (stepNumber === config.maxSteps - 1) return { toolChoice: 'none' };
    },
  });

  const result = await agent.generate({
    prompt: JSON.stringify({ draft, publishedPolicyCount: published.length }),
    abortSignal: AbortSignal.timeout(config.timeoutMs),
  });
  if (published.length && !result.steps[0]?.toolResults.some(
    ({ toolName }) => toolName === 'read_published_policies',
  )) throw new Error('The agent did not read the published policy snapshot.');

  await writeFile(resultPath, JSON.stringify(result.output));
}

main().catch((error) => {
  console.error('Policy agent failed:', error.name);
  process.exitCode = 1;
});
