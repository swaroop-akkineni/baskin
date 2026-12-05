import { z } from 'zod';

export const expenseReportSchema = z.object({
  category: z.string(),
  tags: z.array(z.string()),
  decision: z.enum(['approve', 'decline', 'escalate']),
  eligibleMinor: z.number().int().nonnegative().nullable(),
  reason: z.string(),
  policyReferences: z.array(z.string()),
  evidenceReferences: z.array(z.string()),
});
