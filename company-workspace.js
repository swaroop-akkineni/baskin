export function companyWorkspace(id) {
  if (typeof id !== 'string' || !/^[a-z0-9_-]+$/i.test(id)) throw new Error('Invalid POLICY_ORG');
  const prefix = 'orgs/' + id + '/';
  return Object.freeze({
    id,
    key(path) {
      if (typeof path !== 'string' || path.split('/').some((segment) =>
        !segment || segment === '.' || segment === '..' || segment.includes('\\'))) {
        throw new Error('Expected a path within the company workspace');
      }
      return prefix + path;
    },
  });
}
