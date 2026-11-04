import type { ApiRequestOptions } from "@/lib/client/api-fetch";

export type CreativeWorkspaceApi = {
  request<T>(
    path: string,
    init?: RequestInit,
    options?: ApiRequestOptions,
  ): Promise<T>;
  /** True only while the actor/workspace generation that created this API is current. */
  isCurrent?(): boolean;
  /** Aborted when the owning actor/workspace generation changes or unmounts. */
  signal?: AbortSignal;
};

export type IdentityWorkspaceSnapshot = {
  status: "ready" | "loading" | "unavailable";
  id?: string;
  name?: string;
  actorId?: string;
  /** Changes on workspace selection, actor change, or sign-out/sign-in. */
  generation: string | number;
};

export function workspaceScopeKey(workspace: IdentityWorkspaceSnapshot) {
  return `${workspace.status}:${workspace.actorId ?? "none"}:${workspace.id ?? "none"}:${workspace.generation}`;
}
