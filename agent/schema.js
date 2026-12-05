import { z } from 'zod';

export const scopeSchema = z.object({
  category: z.string(),
  audience: z.string(),
  effect: z.enum(['allow', 'deny']),
});

const ruleSchema = scopeSchema.extend({
  evidence: z.string(),
  requiresReceipt: z.boolean().nullable(),
  capCents: z.number().int().nonnegative().nullable(),
  currency: z.string().nullable(),
  budgetBucket: z.string().nullable(),
  quote: z.string().describe("Exact text copied from the draft or a clarification answer, including punctuation."),
});

const findingSchema = z.object({
  kind: z.enum(['conflict', 'clarification']).describe('Conflict only for incompatible rules. Use clarification for other questions.'),
  question: z.string(),
  example: z.string(),
  draftQuote: z.string().describe("Exact text copied from the draft or a clarification answer."),
  related: z.object({
    revisionId: z.string(),
    quote: z.string().describe("Exact text copied from the draft or a clarification answer, including punctuation."),
  }).nullable(),
});

export const reviewSchema = z.object({
  rules: z.array(ruleSchema),
  findings: z.array(findingSchema),
});
