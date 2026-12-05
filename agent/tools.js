import { tool } from 'ai';
import { z } from 'zod';
import { exactConflict } from './conflicts.js';
import { scopeSchema } from './schema.js';

export function policyTools(published) {
  return {
    read_published_policies: tool({
      description: 'Read the immutable snapshot of published policies, with rules, text, clarification answers, and revision IDs.',
      inputSchema: z.object({}),
      execute: () => published,
    }),
    check_exact_conflicts: tool({
      description: 'Check draft rules for opposite outcomes with exactly the same published category and audience.',
      inputSchema: z.object({ rules: z.array(scopeSchema).max(30) }),
      execute: ({ rules }) => rules.flatMap((rule) => published.flatMap((revision) => {
        const conflict = exactConflict(rule, revision);
        return conflict ? [{
          draftScope: rule,
          publishedEffect: conflict.effect,
          revisionId: revision.id,
          quote: conflict.quote,
        }] : [];
      })),
    }),
  };
}
