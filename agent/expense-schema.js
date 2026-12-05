import { z } from 'zod';

export const expenseReportSchema = z.object({
  category: z.string(),
  tags: z.array(z.string()),
  decision: z.enum(['approve', 'decline', 'escalate']),
  eligibleMinor: z.number().int().nonnegative().nullable(),
  reason: z.string(),
  policies: z.array(z.object({
    revisionId: z.string(),
    ruleIndex: z.number().int().nonnegative(),
  })),
  citations: z.array(z.object({
    sourceId: z.string(),
    quote: z.string(),
  })),
});
