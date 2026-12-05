const normalize = (value) => value.trim().toLowerCase();

export function exactConflict(rule, revision) {
  return revision.rules?.find((active) =>
    normalize(active.category) === normalize(rule.category) &&
    normalize(active.audience) === normalize(rule.audience) &&
    active.effect !== rule.effect);
}
