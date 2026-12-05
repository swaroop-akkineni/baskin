import { tool } from 'ai';
import { z } from 'zod';

export function expenseTools({ expense, published, company, searchKey, searchUrl }) {
  let merchantSearch;
  const webSources = [];
  const tools = {
    read_published_policies: tool({
      description: 'Read the published expense policies and their indexed rules.',
      inputSchema: z.object({}),
      execute: () => published,
    }),
    read_company_context: tool({
      description: 'Read company-provided records such as vendor mappings and spending guidance.',
      inputSchema: z.object({}),
      execute: () => company,
    }),
  };
  if (searchKey && expense.merchant) {
    tools.research_merchant = tool({
      description: 'Look up the expense merchant publicly on You.com. Returns evidence IDs and excerpts.',
      inputSchema: z.object({}),
      execute: () => {
        merchantSearch ??= fetch(searchUrl, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
          headers: { 'X-API-Key': searchKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query: 'Business profile and products for merchant: ' + expense.merchant,
            count: 4,
          }),
        }).then(async (response) => {
          if (!response.ok) return { error: 'Merchant search unavailable.' };
          const result = await response.json();
          const hits = Array.isArray(result.results?.web) ? result.results.web.slice(0, 4) : [];
          for (const hit of hits) {
            if (typeof hit.url !== 'string' || !/^https?:\/\//.test(hit.url)) continue;
            const highlights = Array.isArray(hit.contents?.highlights) ? hit.contents.highlights : [];
            const text = [hit.description, ...highlights]
              .filter((part) => typeof part === 'string').join('\n').slice(0, 1800);
            if (!text) continue;
            webSources.push({
              id: 'web-' + (webSources.length + 1),
              title: String(hit.title || 'Merchant search result').slice(0, 200),
              url: hit.url.slice(0, 2000),
              text,
            });
          }
          return { sources: webSources };
        }).catch(() => ({ error: 'Merchant search unavailable.' }));
        return merchantSearch;
      },
    });
  }
  return { tools, webSources };
}
