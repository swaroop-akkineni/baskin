import { z } from 'zod';

export const expenseReportSchema = z.object({
  category: z.string(),
  tags: z.array(z.string()),
  reason: z.string(),
});
