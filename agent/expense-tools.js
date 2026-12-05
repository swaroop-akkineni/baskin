import { tool } from 'ai';
import { z } from 'zod';

const systems = z.enum(['policy', 'company', 'finance', 'hr', 'expense']);
const pageSchema = z.object({
  system: systems.nullable(),
  query: z.string().max(160),
  offset: z.number().int().nonnegative(),
});
const textPageSize = 1600;
const rulePageSize = 4;
const termsOf = (query) => query.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0, 12) || [];

export function expenseTools({ expense, catalog, readRecord, searchKey, searchUrl, searchFixture }) {
  let merchantSearch;
  const webSources = [];
  const disclosedSources = new Map();
  const disclosedRules = new Map();
  function disclose(id, text) {
    disclosedSources.set(id, [...(disclosedSources.get(id) || []), text]);
  }
  const tools = {
    context_catalog: tool({
      description: 'Browse the scoped workspace index by system or search title and category. Use null system, empty query, and offset zero for the first page.',
      inputSchema: pageSchema,
      execute: ({ system, query, offset }) => {
        const terms = termsOf(query);
        const matches = catalog.filter((item) => {
          if (system && item.system !== system) return false;
          const metadata = [item.title, ...(item.categories || [])].join(' ').toLowerCase();
          return !terms.length || terms.some((term) => metadata.includes(term));
        }).sort((a, b) => Number(b.system === 'policy') - Number(a.system === 'policy'));
        return {
          totals: Object.fromEntries(systems.options.map((name) =>
            [name, catalog.filter((item) => item.system === name).length])),
          records: matches.slice(offset, offset + 12).map(({ path, ...item }) => item),
          nextOffset: offset + 12 < matches.length ? offset + 12 : null,
        };
      },
    }),
    search_context: tool({
      description: 'Search one system locally and return short matching excerpts with record handles. Returns no full documents.',
      inputSchema: z.object({ system: systems, query: z.string().min(1).max(160) }),
      execute: async ({ system, query }) => {
        const terms = termsOf(query);
        if (!terms.length) return [];
        const hits = [];
        for (const item of catalog) {
          if (item.system !== system || hits.length >= 6) continue;
          const { text } = await readRecord(item);
          const body = text.toLowerCase();
          const matches = terms.map((term) => body.indexOf(term)).filter((position) => position !== -1);
          if (!matches.length) continue;
          const position = Math.min(...matches);
          const excerpt = text.slice(Math.max(0, position - 180), position + 420);
          disclose(item.id, excerpt);
          hits.push({ handle: item.handle, id: item.id, title: item.title, excerpt });
        }
        return hits;
      },
    }),
    read_context_record: tool({
      description: 'Open a known handle. Returns a short text page and, for policy records, a page of numbered rules. Use offsets of zero to start.',
      inputSchema: z.object({
        handle: z.string(),
        textOffset: z.number().int().nonnegative(),
        ruleOffset: z.number().int().nonnegative(),
      }),
      execute: async ({ handle, textOffset, ruleOffset }) => {
        const item = catalog.find((entry) => entry.handle === handle);
        if (!item) return { error: 'Unknown context record handle.' };
        const { text, rules } = await readRecord(item);
        const rulePage = (rules || []).slice(ruleOffset, ruleOffset + rulePageSize).map((rule, index) => {
          const ruleIndex = ruleOffset + index;
          const disclosed = { ...rule, quote: rule.quote.slice(0, 300), ruleIndex };
          disclosedRules.set(item.id + ':' + ruleIndex, { ...disclosed, revisionId: item.id });
          return disclosed;
        });
        const excerpt = text.slice(textOffset, textOffset + textPageSize);
        disclose(item.id, excerpt);
        return {
          id: item.id,
          title: item.title,
          system: item.system,
          text: excerpt,
          nextTextOffset: textOffset + textPageSize < text.length ? textOffset + textPageSize : null,
          rules: rulePage,
          nextRuleOffset: ruleOffset + rulePageSize < (rules?.length || 0) ? ruleOffset + rulePageSize : null,
        };
      },
    }),
  };
  if ((searchKey || searchFixture) && expense.merchant) {
    tools.research_merchant = tool({
      description: 'Look up the expense merchant publicly on You.com. Returns evidence IDs and excerpts.',
      inputSchema: z.object({}),
      execute: () => {
        const lookup = () => searchFixture ? Promise.resolve(searchFixture) : fetch(searchUrl, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
          headers: { 'X-API-Key': searchKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query: 'Business profile and products for merchant: ' + expense.merchant,
            count: 4,
          }),
        }).then((response) => {
          if (!response.ok) throw new Error('Merchant search unavailable.');
          return response.json();
        });
        merchantSearch ??= lookup().then((result) => {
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
          for (const source of webSources) disclose(source.id, source.text);
          return { sources: webSources };
        }).catch(() => ({ error: 'Merchant search unavailable.' }));
        return merchantSearch;
      },
    });
  }
  const firstPage = () => tools.context_catalog.execute({ system: null, query: '', offset: 0 });
  return { firstPage, tools, webSources, disclosedSources, disclosedRules };
}
