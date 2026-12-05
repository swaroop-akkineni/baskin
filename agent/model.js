import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { defaultSettingsMiddleware, wrapLanguageModel } from 'ai';
import { OPENAI_API_BASE_URL } from './config.js';

export function makeAgentModel({ name, apiKey, baseURL, modelId }) {
  if (baseURL === OPENAI_API_BASE_URL && modelId === 'gpt-6.2-sol') {
    return wrapLanguageModel({
      model: createOpenAI({ apiKey, baseURL }).responses(modelId),
      middleware: defaultSettingsMiddleware({
        settings: {
          providerOptions: {
            openai: {
              reasoningEffort: 'low',
              store: false,
              include: ['reasoning.encrypted_content'],
            },
          },
        },
      }),
    });
  }

  return createOpenAICompatible({
    name, apiKey, baseURL, supportsStructuredOutputs: true,
    ...(baseURL === OPENAI_API_BASE_URL && /^gpt-6-luna(?:$|-)/.test(modelId) && {
      transformRequestBody({ max_tokens, ...body }) {
        return { ...body, reasoning_effort: 'none', max_completion_tokens: max_tokens };
      },
    }),
  }).chatModel(modelId);
}
