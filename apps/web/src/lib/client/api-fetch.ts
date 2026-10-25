"use client";
import { useCallback, useEffect, useRef } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import type { ApiFailure, ApiSuccess } from "@/lib/api/contracts";
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
  }
}
export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  if (!path.startsWith("/api/") || path.startsWith("//"))
    throw new Error("Only same-origin API paths are supported.");
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });
  const envelope = (await response.json()) as ApiSuccess<T> | ApiFailure;
  if (!response.ok || "error" in envelope) {
    const error =
      "error" in envelope
        ? envelope.error
        : {
            code: "INTERNAL_ERROR",
            message: "The request could not be completed.",
            fields: undefined as Record<string, string> | undefined,
          };
    throw new ApiError(
      error.code,
      error.message,
      response.status,
      error.fields,
    );
  }
  return envelope.data;
}
export function useWorkspaceApi() {
  const workspace = useWorkspace();
  const controllers = useRef(new Set<AbortController>());
  const scope = [
    workspace.actor?.id ?? "",
    workspace.generation,
    workspace.selectedWorkspace?.id ?? "",
    workspace.status,
  ].join("\u0000");
  useEffect(() => {
    // A scope change invalidates every request started in the previous tenant context.
    void scope;
    for (const controller of controllers.current) controller.abort();
    controllers.current.clear();
    return () => {
      for (const controller of controllers.current) controller.abort();
      controllers.current.clear();
    };
  }, [scope]);
  const request = useCallback(
    async <T>(path: string, init: RequestInit = {}): Promise<T> => {
      const actorId = workspace.actor?.id;
      const workspaceId = workspace.selectedWorkspace?.id;
      const generation = workspace.generation;
      if (workspace.status !== "ready" || !actorId)
        throw new ApiError("UNAUTHENTICATED", "Sign in to continue.", 401);
      if (!workspaceId)
        throw new ApiError("NOT_FOUND", "Choose a workspace first.", 404);
      const controller = new AbortController();
      controllers.current.add(controller);
      const external = init.signal;
      const abort = () => controller.abort(external?.reason);
      external?.addEventListener("abort", abort, { once: true });
      try {
        const value = await apiFetch<T>(
          path.replaceAll(":workspaceId", encodeURIComponent(workspaceId)),
          { ...init, signal: controller.signal },
        );
        const current = workspace.current();
        if (
          current.generation !== generation ||
          current.actor?.id !== actorId ||
          current.selectedWorkspace?.id !== workspaceId
        )
          throw new DOMException("Workspace context changed.", "AbortError");
        return value;
      } catch (error) {
        const current = workspace.current();
        if (
          current.generation !== generation ||
          current.actor?.id !== actorId ||
          current.selectedWorkspace?.id !== workspaceId
        )
          throw new DOMException("Workspace context changed.", "AbortError");
        if (error instanceof ApiError) {
          if (error.status === 401) current.clear();
          else if (error.status === 403 || error.status === 404)
            void current.refresh();
        }
        throw error;
      } finally {
        controllers.current.delete(controller);
        external?.removeEventListener("abort", abort);
      }
    },
    [workspace],
  );
  return { request };
}
