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
  quote: z.string(),
});

const findingSchema = z.object({
  question: z.string(),
  example: z.string(),
  draftQuote: z.string(),
  related: z.object({
    revisionId: z.string(),
    quote: z.string(),
  }).nullable(),
});

export const reviewSchema = z.object({
  rules: z.array(ruleSchema),
  findings: z.array(findingSchema),
});
