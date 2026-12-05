export const OPENAI_API_BASE_URL = 'https://api.openai.com/v1';

export function getAgentConfig(env = process.env) {
  const maxSteps = Number(env.POLICY_AGENT_MAX_STEPS ?? 5);
  if (!Number.isInteger(maxSteps) || maxSteps < 2 || maxSteps > 12) {
    throw new Error('POLICY_AGENT_MAX_STEPS must be an integer from 2 to 12.');
  }

  return {
    modelId: env.MODEL_ID || 'gpt-4.1-mini',
    baseURL: (env.MODEL_BASE_URL || OPENAI_API_BASE_URL).replace(/\/$/, ''),
    maxOutputTokens: 3500,
    maxSteps,
    timeoutMs: 100_000,
  };
}
