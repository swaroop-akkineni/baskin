export function companyWorkspace(storage, id) {
  if (typeof id !== 'string' || !/^[a-z0-9_-]+$/i.test(id)) throw new Error('Invalid company workspace ID');
  const prefix = 'orgs/' + id + '/';

  function key(path) {
    if (typeof path !== 'string' || path.split('/').some((segment) =>
      !segment || segment === '.' || segment === '..' || /[\\\\\x00]/.test(segment))) {
      throw new Error('Expected a path within the company workspace');
    }
    return prefix + path;
  }

  return Object.freeze({
    id,
    mode: storage.mode,
    diskId: storage.diskId,
    read: (path) => storage.read(key(path)),
    write: (path, value) => storage.write(key(path), value),
    readBytes: (path) => storage.readBytes(key(path)),
    writeBytes: (path, value) => storage.writeBytes(key(path), value),
    removeMany: (paths) => storage.removeMany(paths.map(key)),
    reviewMount(path) {
      if (!/^expense-workspaces\/[a-f0-9-]{36}$/i.test(path)) throw new Error('Expected a staged expense review');
      return { disk: storage.diskId, path: '/context', subdirectory: key(path), readOnly: true };
    },
  });
}
