import assert from 'node:assert/strict';
import test from 'node:test';
import { makeSandboxWorker } from '../sandbox.js';

test('sandbox deletion runs after a failed stop and preserves the worker outcome', async (t) => {
  const previousKey = process.env.MODEL_API_KEY;
  process.env.MODEL_API_KEY = 'test-key';
  t.after(() => {
    if (previousKey === undefined) delete process.env.MODEL_API_KEY;
    else process.env.MODEL_API_KEY = previousKey;
  });
  const log = t.mock.method(console, 'log', () => {});
  const warn = t.mock.method(console, 'warn', () => {});
  const error = t.mock.method(console, 'error', () => {});
  const workerFailure = new Error('Worker failed');
  const cleanup = [];
  let workerFails = false;
  const run = await makeSandboxWorker({
    kind: 'test',
    entry: new URL('../agent/config.js', import.meta.url),
    instructionsPath: new URL('../agent/expense-instructions.md', import.meta.url),
  }, {
    createSandbox: async () => ({
      id: 'test-sandbox',
      files: {
        uploadFile: async () => {},
        async downloadFile(path, write) {
          assert.equal(path, '/workspace/result.json');
          await write(Buffer.from('{"reviewed":'));
          await write(Buffer.from('true}'));
        },
      },
      async exec(command) {
        if (command === 'mkdir -p /workspace/context/records') return { exitCode: 0 };
        if (workerFails) throw workerFailure;
        return { exitCode: 0, stdout: '' };
      },
      async stop() {
        cleanup.push('stop');
        throw new Error('Stop failed');
      },
      async delete() {
        cleanup.push('delete');
        if (workerFails) throw new Error('Delete failed');
      },
    }),
  });

  assert.deepEqual(await run({ reviewId: 'successful-review' }), { reviewed: true });
  assert.deepEqual(cleanup, ['stop', 'delete']);
  assert.equal(warn.mock.calls[0].arguments[0], '[archil] sandbox stop failed');
  assert.equal(log.mock.calls.at(-1).arguments[0], '[archil] sandbox deleted');
  assert.equal(error.mock.calls.length, 0);

  workerFails = true;
  await assert.rejects(run({ reviewId: 'failed-review' }), (failure) => failure === workerFailure);
  assert.deepEqual(cleanup, ['stop', 'delete', 'stop', 'delete']);
  assert.equal(error.mock.calls[0].arguments[0], '[archil] sandbox cleanup failed');
});
