export function primaryLibrary<T extends Record<string, unknown>>(
  workspaces: T[],
): T | undefined {
  const admitted = (workspace: T) => {
    const value = Date.parse(String(workspace.first_corpus_at ?? ""));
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
