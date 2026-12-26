export function workspaceScopedPath(path: string): string {
  const [pathname, search = ""] = path.split("?", 2);
  const params = new URLSearchParams(search);
  params.delete("workspaceId");
  const otherParameters = params.toString();
  return `${pathname}?${otherParameters ? `${otherParameters}&` : ""}workspaceId=:workspaceId`;
}

export function planningBytesRemaining(body: string): number {
  return 16_384 - new TextEncoder().encode(body).byteLength;
}

export function isPlanningRequestBodyTooLarge(body: string): boolean {
  return planningBytesRemaining(body) < 0;
}
