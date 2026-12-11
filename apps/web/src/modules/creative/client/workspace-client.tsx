"use client";

import { useLayoutEffect, useMemo, useRef } from "react";
import { useWorkspace as useIdentityWorkspace } from "@/components/providers/workspace-provider";
import type { ApiRequestOptions } from "@/lib/client/api-fetch";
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
  const actorId = workspace.actor?.id ?? null;
  const workspaceId = workspace.selectedWorkspace?.id ?? null;
  const generation = workspace.generation;
  const status = workspace.status;
  const scope = JSON.stringify([status, actorId, workspaceId, generation]);
  const latestIdentity = useRef({
    request: api.request,
    current: workspace.current,
    status,
    actorId,
    workspaceId,
    generation,
  });
  latestIdentity.current = {
    request: api.request,
    current: workspace.current,
    status,
    actorId,
    workspaceId,
    generation,
  };

  const controllerRef = useRef<
    { scope: string; controller: AbortController } | undefined
  >(undefined);
  if (!controllerRef.current || controllerRef.current.scope !== scope) {
    controllerRef.current?.controller.abort();
    controllerRef.current = { scope, controller: new AbortController() };
  }
  const scopedControllerSlot = controllerRef.current;
  useLayoutEffect(() => {
    // React Strict Mode replays effects without discarding this hook instance.
    // Give that same-scope API a fresh controller for the replayed setup.
    if (scopedControllerSlot.controller.signal.aborted) {
      scopedControllerSlot.controller = new AbortController();
    }
    return () => scopedControllerSlot.controller.abort();
  }, [scopedControllerSlot]);

  const creativeApi = useMemo<CreativeWorkspaceApi>(() => {
    const capturedScope = { status, actorId, workspaceId, generation };
    const isCurrent = () => {
      if (
        scopedControllerSlot.controller.signal.aborted ||
        capturedScope.status !== "ready" ||
        !capturedScope.actorId ||
        !capturedScope.workspaceId
      ) {
        return false;
      }
      const latest = latestIdentity.current;
      if (
        latest.status !== capturedScope.status ||
        latest.actorId !== capturedScope.actorId ||
        latest.workspaceId !== capturedScope.workspaceId ||
        latest.generation !== capturedScope.generation
      ) {
        return false;
      }
      const current = latest.current();
      return (
        current.status === "ready" &&
        current.actor?.id === capturedScope.actorId &&
        current.selectedWorkspace?.id === capturedScope.workspaceId &&
        current.generation === capturedScope.generation
      );
    };

    return {
      get signal() {
        return scopedControllerSlot.controller.signal;
      },
      isCurrent,
      async request<T>(
        path: string,
        init?: RequestInit,
        options?: ApiRequestOptions,
      ): Promise<T> {
        if (!isCurrent()) {
          throw new DOMException("Workspace context changed.", "AbortError");
        }
        const linked = linkAbortSignals(
          scopedControllerSlot.controller.signal,
          init?.signal ?? undefined,
        );
        try {
          return await latestIdentity.current.request<T>(
            path,
            {
              ...init,
              signal: linked.signal,
            },
            options,
          );
        } finally {
          linked.dispose();
        }
      },
    };
  }, [status, actorId, workspaceId, generation, scopedControllerSlot]);

  return creativeApi;
}

function linkAbortSignals(
  scopeSignal: AbortSignal,
  externalSignal?: AbortSignal,
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const signals = externalSignal
    ? [scopeSignal, externalSignal]
    : [scopeSignal];
  const abort = (signal: AbortSignal) => () => controller.abort(signal.reason);
  const listeners = signals.map((signal) => ({
    signal,
    listener: abort(signal),
  }));
  for (const { signal, listener } of listeners) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener("abort", listener, { once: true });
  }
  return {
    signal: controller.signal,
    dispose() {
      for (const { signal, listener } of listeners) {
        signal.removeEventListener("abort", listener);
      }
    },
  };
}

export const useCreativeWorkspaceApi = useWorkspaceApi;
