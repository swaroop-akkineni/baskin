import { randomUUID } from 'node:crypto';

export async function withExpenseWorkspace({ storage, workspace, published, evidence, receiptImage }, run) {
  const prefix = workspace.key('expense-workspaces/' + randomUUID());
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
    return await run([{ disk: storage.diskId, path: '/context', subdirectory: prefix, readOnly: true }]);
  } finally {
    try {
      await storage.removeMany([...writes.map(([name]) => name), ...(receiptImage ? [receiptPath] : [])]);
    } catch (error) {
      console.error('Could not remove expense workspace', error.name);
    }
  }
}
