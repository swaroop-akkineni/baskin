import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { getAgentConfig } from './agent/config.js';
import { exactConflict } from './agent/conflicts.js';

const usable = (value) => typeof value === 'string' && value.trim().length > 0;
const excerpts = (revision) => [revision.text, ...revision.answers.map(({ answer }) => answer)];
const cited = (revision, quote) => usable(quote) && excerpts(revision).some((text) => text.includes(quote));

function validateReview(review, { draft, published }) {
  if (!Array.isArray(review?.rules) || !Array.isArray(review.findings) ||
      (!review.rules.length && !review.findings.length)) throw new Error('Invalid review');
  for (const rule of review.rules) {
    if (![rule.category, rule.audience].every(usable) || typeof rule.evidence !== 'string' ||
        !['allow', 'deny'].includes(rule.effect) || !cited(draft, rule.quote) ||
        (rule.capCents !== null && (!Number.isSafeInteger(rule.capCents) || rule.capCents < 0 ||
          !/^[A-Z]{3}$/.test(rule.currency ?? ''))) ||
        (rule.budgetBucket !== null && !usable(rule.budgetBucket))) throw new Error('Invalid extracted rule');
  }
  for (const finding of review.findings) {
    if (![finding.question, finding.example].every(usable) || !cited(draft, finding.draftQuote)) {
      throw new Error('Invalid review finding');
    }
    if (finding.related !== null) {
      const policy = published.find(({ id }) => id === finding.related?.revisionId);
      if (!policy || !cited(policy, finding.related.quote)) throw new Error('Invalid related citation');
    }
  }
  for (const rule of review.rules) {
    for (const revision of published) {
      const conflict = exactConflict(rule, revision);
      if (conflict && !review.findings.some((finding) => finding.related?.revisionId === revision.id &&
        finding.draftQuote === rule.quote && finding.related.quote === conflict.quote)) {
        review.findings.push({
          question: 'Should this expense category be allowed or denied for ' + rule.audience + '?',
          example: 'An expense in ' + rule.category + ' submitted by someone in ' + rule.audience + '.',
          draftQuote: rule.quote,
          related: { revisionId: revision.id, quote: conflict.quote },
        });
      }
    }
  }
  return review;
}

function demoReview({ draft, published }) {
  const input = excerpts(draft);
  const excludesAlcohol = (text) =>
    /(?:food[- ]only|only\s+(?:the\s+)?food|excluding\s+(?:alcohol|wine)|no\s+alcohol|alcohol[^.]{0,45}(?:never|not|excluded|ineligible))/i.test(text);
  const dinner = input.find((text) => /(?:client|business) dinners?/i.test(text));
  const exclusion = input.find(excludesAlcohol);
  const alcoholPolicy = published.find((item) => excerpts(item).some((text) => /alcohol/i.test(text) && excludesAlcohol(text)));
  const amount = dinner?.match(/\$(\d{1,7})(?:\.(\d{1,2}))?\b/);
  const rules = [];
  const findings = [];
  const rule = (category, effect, quote, capCents = null) => ({
    category, audience: 'All employees', effect, evidence: '', capCents,
    currency: capCents === null ? null : 'USD', budgetBucket: null, quote,
  });
  if (exclusion && /alcohol/i.test(exclusion)) rules.push(rule('Alcohol', 'deny', exclusion));
  if (dinner && /reimburs|allow|qualif|eligible/i.test(dinner) &&
      !/\b(?:not|never)\s+(?:reimbursable|allowed|eligible)\b/i.test(dinner)) {
    const cap = amount ? Number(amount[1]) * 100 + Number((amount[2] || '').padEnd(2, '0')) : null;
    rules.push(rule(exclusion ? 'Client dinner food' : 'Client dinners', 'allow', dinner, cap));
    if (alcoholPolicy && !exclusion) {
      findings.push({
        question: 'Should the client dinner policy cover food only, excluding alcohol?',
        example: 'A client dinner costs $80, including $15 of wine. Which charges qualify?',
        draftQuote: dinner,
        related: { revisionId: alcoholPolicy.id, quote: excerpts(alcoholPolicy).find(excludesAlcohol) },
      });
    }
  }
  if (!rules.length) {
    findings.push({
      question: 'Can you restate this as a client dinner allowance or an alcohol exclusion for the demo?',
      example: 'Client dinners are reimbursable up to $100, excluding alcohol.',
      draftQuote: draft.text,
      related: null,
    });
  }
  return { rules, findings };
}

export async function makeReviewer(mode) {
  if (mode === 'local') return async (input) => validateReview(demoReview(input), input);
  const key = process.env.MODEL_API_KEY || process.env.OPENAI_API_KEY;
  if (!key) throw new Error('Set MODEL_API_KEY for Archil validation.');
  const config = getAgentConfig();
  const modelEnv = {
    MODEL_API_KEY: key,
    MODEL_BASE_URL: config.baseURL,
    MODEL_ID: config.modelId,
    POLICY_AGENT_MAX_STEPS: String(config.maxSteps),
  };
  const [{ createSandbox }, { build }, instructions] = await Promise.all([
    import('disk'),
    import('esbuild'),
    readFile(new URL('./agent/instructions.md', import.meta.url)),
  ]);
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./validator.js', import.meta.url))],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    write: false,
  });
  const script = bundle.outputFiles[0].contents;
  return async (input) => {
    const sandbox = await createSandbox({
      name: 'baskin-review-' + input.reviewId,
      baseImage: 'node:22-bookworm-slim',
      memSizeMiB: 1024,
      maxTtlSeconds: 600,
      onTimeout: 'delete',
    });
    try {
      const setup = await sandbox.exec('mkdir -p /workspace', { timeoutSeconds: 15 });
      if (setup.exitCode !== 0) throw new Error('Could not prepare the Archil workspace');
      await Promise.all([
        sandbox.files.uploadFile(script, '/workspace/validator.cjs', { mode: 0o400 }),
        sandbox.files.uploadFile(Buffer.from(JSON.stringify(input)), '/workspace/input.json', { mode: 0o400 }),
        sandbox.files.uploadFile(instructions, '/workspace/instructions.md', { mode: 0o400 }),
      ]);
      const result = await sandbox.exec(
        'umask 077 && node validator.cjs input.json result.json instructions.md',
        { cwd: '/workspace', env: modelEnv, timeoutSeconds: Math.ceil(config.timeoutMs / 1000) + 15 },
      );
      if (result.exitCode !== 0) throw new Error('Archil worker failed');
      return validateReview(JSON.parse(result.stdout), input);
    } finally {
      try {
        await sandbox.delete();
      } catch {
        await sandbox.stop().catch(() => console.error('Could not stop sandbox', sandbox.id));
      }
    }
  };
}
