"use client";

import { useEffect, useRef } from "react";
import { useWorkspace as useIdentityWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspaceApi as useIdentityWorkspaceApi } from "@/lib/client/api-fetch";
import type {
  CreativeWorkspaceApi,
  IdentityWorkspaceSnapshot,
} from "./workspace-scope";

export {
  type CreativeMediaRecord,
  type CreativeReadyAssetRef,
  type CreativeUploadContext,
  type CreativeUploadState,
  toCreativeReadyAssetRef,
  uploadCreativeMedia,
  uploadCreativeMediaWithState,
} from "./media-upload";
export type {
  CreativeWorkspaceApi,
  IdentityWorkspaceSnapshot,
} from "./workspace-scope";
export { workspaceScopeKey } from "./workspace-scope";

/** Uses Identity's real workspace context and freshness-checked API client. */
export function useWorkspace(): IdentityWorkspaceSnapshot {
  const workspace = useIdentityWorkspace();
  return {
    status:
      workspace.status === "ready"
        ? "ready"
        : workspace.status === "loading"
          ? "loading"
          : "unavailable",
    id: workspace.selectedWorkspace?.id,
    name: workspace.selectedWorkspace?.name,
    actorId: workspace.actor?.id,
    generation: workspace.generation,
  };
}

export function useWorkspaceApi(): CreativeWorkspaceApi {
  const api = useIdentityWorkspaceApi();
  const workspace = useIdentityWorkspace();
  const actorId = workspace.actor?.id;
  const workspaceId = workspace.selectedWorkspace?.id;
  const generation = workspace.generation;
  const scope = `${workspace.status}:${actorId ?? "none"}:${workspaceId ?? "none"}:${generation}`;
  const uploadScope = useRef<
    { scope: string; controller: AbortController } | undefined
  >(undefined);
  if (!uploadScope.current || uploadScope.current.scope !== scope) {
    uploadScope.current?.controller.abort();
    uploadScope.current = { scope, controller: new AbortController() };
  }
  const controller = uploadScope.current.controller;
  useEffect(() => () => controller.abort(), [controller]);

  const isCurrent = () => {
    const current = workspace.current();
    return (
      current.status === "ready" &&
      current.actor?.id === actorId &&
      current.selectedWorkspace?.id === workspaceId &&
      current.generation === generation
    );
  };
  return {
    isCurrent,
    signal: controller.signal,
    request: <T,>(path: string, init?: RequestInit) => {
      if (!isCurrent()) {
        throw new DOMException("Workspace context changed.", "AbortError");
      }
      return api.request<T>(path, {
        ...init,
        signal: init?.signal ?? controller.signal,
      });
    },
  };
}

export const useCreativeWorkspaceApi = useWorkspaceApi;
