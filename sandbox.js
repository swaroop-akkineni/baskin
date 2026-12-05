import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { getAgentConfig } from './agent/config.js';

export async function makeSandboxWorker({ kind, entry, instructionsPath, extraEnv = {} }, sandboxClient) {
  const key = process.env.MODEL_API_KEY || process.env.OPENAI_API_KEY;
  if (!key) throw new Error('Set MODEL_API_KEY for Archil validation.');
  const config = getAgentConfig();
  const env = {
    MODEL_API_KEY: key,
    MODEL_BASE_URL: config.baseURL,
    MODEL_ID: config.modelId,
    POLICY_AGENT_MAX_STEPS: String(config.maxSteps),
    ...extraEnv,
  };
  const [{ createSandbox }, { build }, instructions] = await Promise.all([
    sandboxClient ?? import('disk'), import('esbuild'), readFile(instructionsPath),
  ]);
  const bundle = await build({
    entryPoints: [fileURLToPath(entry)], bundle: true, platform: 'node',
    target: 'node22', format: 'cjs', write: false,
  });
  const script = bundle.outputFiles[0].contents;
  return async (input, mounts = [], contextFiles = {}) => {
    const paths = Object.keys(contextFiles);
    if (paths.some((path) => !/^(catalog\.json|receipt-image|records\/\d+\.json)$/.test(path))) {
      throw new Error('Invalid sandbox context path');
    }
    if (mounts.length && paths.length) throw new Error('Choose a single sandbox context source');
    const started = Date.now();
    console.log('[archil] creating sandbox', { kind, reviewId: input.reviewId, mounts: mounts.length });
    const sandbox = await createSandbox({
      name: 'baskin-' + kind + '-' + randomUUID(),
      baseImage: 'node:22-bookworm-slim', memSizeMiB: 1024,
      maxTtlSeconds: 600, onTimeout: 'delete',
      ...(mounts.length && { mounts }),
    });
    console.log('[archil] sandbox ready', { kind, reviewId: input.reviewId, sandboxId: sandbox.id });
    let completed = false;
    try {
      const setup = await sandbox.exec('mkdir -p /workspace/context/records', { timeoutSeconds: 15 });
      if (setup.exitCode !== 0) throw new Error('Could not prepare the Archil workspace');
      const assets = {
        'worker.cjs': script,
        'input.json': Buffer.from(JSON.stringify(input)),
        'instructions.md': instructions,
        ...Object.fromEntries(Object.entries(contextFiles).map(([path, bytes]) => ['context/' + path, bytes])),
      };
      const uploads = Object.entries(assets);
      for (let index = 0; index < uploads.length; index += 12) {
        const result = await Promise.allSettled(uploads.slice(index, index + 12).map(([name, contents]) =>
          sandbox.files.uploadFile(contents, '/workspace/' + name, { mode: 0o400 })));
        const failure = result.find(({ status }) => status === 'rejected');
        if (failure) throw failure.reason;
      }
      const result = await sandbox.exec(
        'umask 077 && node worker.cjs input.json result.json instructions.md',
        { cwd: '/workspace', env: { ...env, ...(paths.length && { EXPENSE_CONTEXT_ROOT: '/workspace/context' }) }, timeoutSeconds: Math.ceil(config.timeoutMs / 1000) + 15 },
      );
      if (result.exitCode !== 0) {
        const diagnostic = result.stderr?.match(/(?:Expense|Policy) agent failed: ([\w-]+)(?: HTTP (\d{3}))?/);
        if (diagnostic) console.error('[archil] worker error', { sandboxId: sandbox.id,
          error: diagnostic[1], httpStatus: diagnostic[2] });
        throw new Error('Archil ' + kind + ' worker failed');
      }
      const chunks = [];
      let size = 0;
      await sandbox.files.downloadFile('/workspace/result.json', (chunk) => {
        size += chunk.byteLength;
        if (size > 1024 * 1024) throw new Error('Archil worker result exceeded 1 MiB');
        chunks.push(Buffer.from(chunk));
      });
      const output = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      completed = true;
      return output;
    } finally {
      const details = { kind, reviewId: input.reviewId, sandboxId: sandbox.id };
      try {
        await sandbox.stop();
      } catch (error) {
        console.warn('[archil] sandbox stop failed', {
          ...details, error: error?.name, status: error?.status ?? error?.statusCode,
        });
      }
      try {
        await sandbox.delete();
        console.log('[archil] sandbox deleted', { ...details, completed, durationMs: Date.now() - started });
      } catch (error) {
        console.error('[archil] sandbox cleanup failed', {
          ...details, error: error?.name, status: error?.status ?? error?.statusCode,
        });
      }
    }
  };
}
