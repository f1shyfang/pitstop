"use client";

import { useCallback, useRef } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import { isPlanningRequestBodyTooLarge, workspaceScopedPath } from "./path";

export type ApiEnvelope<T> = { data: T; meta: { requestId: string } };
export class PlanningClientError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
    this.name = "PlanningClientError";
  }
}

/** Uses Identity's generation-fenced API client and validated workspace selector. */
export function usePlanningFetch(denial?: "resource-denied") {
  const { request } = useWorkspaceApi(denial);
  return useCallback(
    <T>(path: string, init: RequestInit = {}): Promise<T> => {
      if (!path.startsWith("/api/planning/"))
        throw new Error("Planning API must be same-origin.");
      if (
        typeof init.body === "string" &&
        isPlanningRequestBodyTooLarge(init.body)
      )
        throw new PlanningClientError(
          "VALIDATION_ERROR",
          "This request is larger than the 16 KiB limit. Shorten the text and try again.",
          413,
        );
      return request<T>(workspaceScopedPath(path), init);
    },
    [request],
  );
}

export { workspaceScopedPath } from "./path";

/** Workspace changes invalidate component-local Planning state and queued writes. */
export function usePlanningWorkspace() {
  const workspace = useWorkspace();
  const current = useRef(workspace.current);
  current.current = workspace.current;
  const isCurrent = useCallback(
    (generation: number) => current.current().generation === generation,
    [],
  );
  return {
    generation: workspace.generation,
    status: workspace.status,
    workspaceId: workspace.selectedWorkspace?.id ?? null,
    isCurrent,
  };
}

export function idempotencyKey(): string {
  return crypto.randomUUID();
}
