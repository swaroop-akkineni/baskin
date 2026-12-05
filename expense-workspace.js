import { randomUUID } from 'node:crypto';

export function expenseWorkspaceFiles({ published, evidence, receiptImage }) {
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
  return {
    ...Object.fromEntries(byFile.map(({ record, descriptor }) => [descriptor.path, Buffer.from(JSON.stringify(record))])),
    'catalog.json': Buffer.from(JSON.stringify(manifest)),
    ...(receiptImage && { 'receipt-image': receiptImage }),
  };
}

export async function withExpenseWorkspace({ storage, published, evidence, receiptImage }, run) {
  const prefix = 'expense-workspaces/' + randomUUID();
  const files = expenseWorkspaceFiles({ published, evidence, receiptImage });
  const writes = Object.entries(files).filter(([path]) => path !== 'receipt-image')
    .map(([path, contents]) => [prefix + '/' + path, JSON.parse(contents)]);
  const receiptPath = prefix + '/receipt-image';
  try {
    // Batch the staging writes and wait for all in-flight writes before cleaning up.
    for (let index = 0; index < writes.length; index += 12) {
      const staged = await Promise.allSettled(writes.slice(index, index + 12)
        .map(([name, contents]) => storage.write(name, contents)));
      const failure = staged.find(({ status }) => status === 'rejected');
      if (failure) throw failure.reason;
    }
    if (receiptImage) await storage.writeBytes(receiptPath, receiptImage);
    return await run([storage.reviewMount(prefix)]);
  } finally {
    try {
      await storage.removeMany([...writes.map(([name]) => name), ...(receiptImage ? [receiptPath] : [])]);
    } catch (error) {
      console.error('Could not remove expense workspace', error.name);
    }
  }
}
