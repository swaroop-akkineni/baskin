import { randomUUID } from 'node:crypto';

const active = new Set();
const cleanupInterval = 15 * 60_000;
const stagingFile = /^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\/(?:catalog\.json|records\/\d+\.json)$/;

export async function sweepExpenseWorkspaces(storage, root, now = Date.now()) {
  const base = root + 'expense-workspaces/';
  // Sandboxes expire after 10 minutes. Give a previous process's sandbox an hour.
  const cutoff = now - 60 * 60_000;
  for await (const { objects } of storage.listPages(base)) {
    const expired = [];
    for (const { key, lastModified } of objects) {
      if (!key.startsWith(base) || !lastModified || !(lastModified < cutoff)) continue;
      const job = stagingFile.exec(key.slice(base.length));
      if (job && !active.has(base + job[1])) expired.push(key);
    }
    if (expired.length) await storage.removeMany(expired);
  }
}

export function startWorkspaceCleanup(storage, root) {
  async function sweep() {
    try {
      await sweepExpenseWorkspaces(storage, root);
    } catch (error) {
      console.error('Could not clean up abandoned expense workspaces', error.name);
    }
    setTimeout(sweep, cleanupInterval).unref();
  }
  void sweep();
}

export async function withExpenseWorkspace({ storage, root, published, evidence }, run) {
  const prefix = root + 'expense-workspaces/' + randomUUID();
  const records = [
    ...published.map((policy) => ({
      id: policy.id,
      title: policy.title,
      system: 'policy',
      text: [policy.text, ...policy.answers.map(({ answer }) => answer)].join('\n\n'),
      rules: policy.rules,
    })),
    ...evidence,
  ];
  const byFile = records.map((record, index) => {
    const path = 'records/' + index + '.json';
    const descriptor = {
      handle: String(index),
      path,
      id: record.id,
      title: record.title.slice(0, 160),
      system: record.system,
      ...(record.rules && { categories: [...new Set(record.rules.map(({ category }) => category))].slice(0, 8) }),
    };
    return { record, descriptor };
  });
  const manifest = byFile.map(({ descriptor }) => descriptor);
  const writes = [
    ...byFile.map(({ record, descriptor }) => [prefix + '/' + descriptor.path, record]),
    [prefix + '/catalog.json', manifest],
  ];
  active.add(prefix);
  try {
    // Batch the staging writes and wait for all in-flight writes before cleaning up.
    for (let index = 0; index < writes.length; index += 12) {
      const staged = await Promise.allSettled(writes.slice(index, index + 12)
        .map(([name, contents]) => storage.write(name, contents)));
      const failure = staged.find(({ status }) => status === 'rejected');
      if (failure) throw failure.reason;
    }
    return await run([{ disk: storage.diskId, path: '/context', subdirectory: prefix, readOnly: true }]);
  } finally {
    try {
      await storage.removeMany(writes.map(([name]) => name));
    } catch (error) {
      console.error('Expense workspace cleanup will be retried', error.name);
    } finally {
      active.delete(prefix);
    }
  }
}
