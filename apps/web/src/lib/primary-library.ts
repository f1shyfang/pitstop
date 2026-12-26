export function primaryLibrary<T extends Record<string, unknown>>(
  workspaces: T[],
): T | undefined {
  const admitted = (workspace: T) => {
    const date = workspace.first_corpus_at;
    const value =
      date instanceof Date ? date.getTime() : Date.parse(String(date ?? ""));
    return Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
  };
  let primary: T | undefined;
  for (const workspace of workspaces) {
    if (
      workspace.has_corpus &&
      (!primary || admitted(workspace) < admitted(primary))
    )
      primary = workspace;
  }
  return primary;
}
