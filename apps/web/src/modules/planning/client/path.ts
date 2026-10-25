export function workspaceScopedPath(path: string): string {
  const [pathname, search = ""] = path.split("?", 2);
  const params = new URLSearchParams(search);
  params.delete("workspaceId");
  const otherParameters = params.toString();
  return `${pathname}?${otherParameters ? `${otherParameters}&` : ""}workspaceId=:workspaceId`;
}
