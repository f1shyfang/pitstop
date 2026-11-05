export async function libraryRequest<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      ...(init.body
        ? {
            "Content-Type": "application/json",
            "Idempotency-Key": crypto.randomUUID(),
          }
        : {}),
      ...init.headers,
    },
  });
  const value = await response.json();
  if (!response.ok)
    throw new Error(
      value.error?.message ??
        "The post library could not complete this request.",
    );
  return value;
}

export function readLibraryFilters(search: string) {
  const params = new URLSearchParams(search);
  return {
    query: params.get("query") ?? "",
    mode: ["keyword", "semantic", "hybrid"].includes(params.get("mode") ?? "")
      ? (params.get("mode") ?? "keyword")
      : "keyword",
    funnel: params.get("funnel") ?? "",
    contentTypes: params.get("contentTypes")?.split(",").filter(Boolean) ?? [],
    topic: params.get("topic") ?? "",
    audience: params.get("audience") ?? "",
    hook: params.get("hook") ?? "",
    format: params.get("format") ?? "",
    tone: params.get("tone") ?? "",
    narrative: params.get("narrative") ?? "",
    emotion: params.get("emotion") ?? "",
    cta: params.get("cta") ?? "",
    persuasion: params.get("persuasion") ?? "",
    page: Math.max(1, Math.floor(Number(params.get("page")) || 1)),
  };
}
export type LibraryFilters = ReturnType<typeof readLibraryFilters>;

export function libraryQuery(filters: LibraryFilters, workspaceId: string) {
  const params = new URLSearchParams({
    workspaceId,
    page: String(filters.page),
    pageSize: "20",
    mode: filters.mode,
  });
  for (const name of [
    "query",
    "funnel",
    "topic",
    "audience",
    "hook",
    "format",
    "tone",
    "narrative",
    "emotion",
    "cta",
    "persuasion",
  ] as const) {
    if (filters[name]) params.set(name, filters[name]);
  }
  if (filters.contentTypes.length)
    params.set("contentTypes", filters.contentTypes.join(","));
  return params;
}

export function saveLibraryFilters(
  filters: LibraryFilters,
  workspaceId: string,
) {
  const params = libraryQuery(filters, workspaceId);
  params.delete("workspaceId");
  params.delete("pageSize");
  params.set("workspace", workspaceId);
  params.set("view", "library");
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}?${params}`,
  );
}
