"use client";
import { useCallback, useEffect, useMemo, useRef } from "react";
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
// A connection can drop either before headers arrive or while reading the body.
// Keep invalid JSON (SyntaxError) and invalid application data non-recoverable.
export class NetworkError extends TypeError {}
function throwFetchError(cause: unknown): never {
  if (cause instanceof TypeError)
    throw new NetworkError(cause.message, { cause });
  throw cause;
}
export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  if (!path.startsWith("/api/") || path.startsWith("//"))
    throw new Error("Only same-origin API paths are supported.");
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
    });
  } catch (cause) {
    throwFetchError(cause);
  }
  // Proxies may send HTML or an empty body during an outage. Keep the HTTP
  // status authoritative without surfacing arbitrary response text.
  const envelope = (await response.json().catch((cause: unknown) => {
    if (response.ok) throwFetchError(cause);
    return null;
  })) as ApiSuccess<T> | ApiFailure | null;
  if (
    !envelope ||
    typeof envelope !== "object" ||
    !response.ok ||
    "error" in envelope
  ) {
    const error =
      envelope && typeof envelope === "object" && "error" in envelope
        ? envelope.error
        : null;
    if (typeof error?.code !== "string" || typeof error.message !== "string")
      throw new ApiError(
        "INTERNAL_ERROR",
        "The request could not be completed.",
        response.status,
      );
    throw new ApiError(
      error.code,
      error.message,
      response.status,
      error.fields,
    );
  }
  return envelope.data;
}
export function useWorkspaceApi(
  denial?: "resource-denied" | "resource-missing",
) {
  const workspace = useWorkspace();
  const scope = [
    workspace.actor?.id ?? "",
    workspace.generation,
    workspace.selectedWorkspace?.id ?? "",
    workspace.status,
  ].join("\u0000");
  const requestScope = useMemo(
    () => ({ key: scope, controllers: new Set<AbortController>() }),
    [scope],
  );
  useEffect(() => {
    return () => {
      for (const controller of requestScope.controllers) controller.abort();
      requestScope.controllers.clear();
    };
  }, [requestScope]);
  const currentRequestScope = useRef(requestScope);
  currentRequestScope.current = requestScope;
  const request = useCallback(
    async <T>(path: string, init: RequestInit = {}): Promise<T> => {
      const actorId = workspace.actor?.id;
      const workspaceId = workspace.selectedWorkspace?.id;
      const generation = workspace.generation;
      const capturedStatus = workspace.status;
      const external = init.signal;
      const isCurrent = (controller?: AbortController) => {
        const current = workspace.current();
        return (
          !controller?.signal.aborted &&
          currentRequestScope.current === requestScope &&
          capturedStatus === "ready" &&
          current.status === "ready" &&
          Boolean(actorId) &&
          Boolean(workspaceId) &&
          current.actor?.id === actorId &&
          current.selectedWorkspace?.id === workspaceId &&
          current.generation === generation
        );
      };
      const throwIfStale = (controller?: AbortController): void => {
        if (isCurrent(controller)) return;
        throw abortError(controller?.signal.reason ?? external?.reason);
      };
      if (external?.aborted) throw abortError(external.reason);
      if (!isCurrent()) {
        const current = workspace.current();
        const sameSnapshot =
          current.status === capturedStatus &&
          current.actor?.id === actorId &&
          current.selectedWorkspace?.id === workspaceId &&
          current.generation === generation &&
          currentRequestScope.current === requestScope;
        if (sameSnapshot && (capturedStatus !== "ready" || !actorId))
          throw new ApiError("UNAUTHENTICATED", "Sign in to continue.", 401);
        if (sameSnapshot && !workspaceId)
          throw new ApiError("NOT_FOUND", "Choose a workspace first.", 404);
        throw abortError();
      }
      if (!workspaceId)
        throw new ApiError("NOT_FOUND", "Choose a workspace first.", 404);
      const controller = new AbortController();
      requestScope.controllers.add(controller);
      const abort = () => controller.abort(external?.reason);
      if (external?.aborted) controller.abort(external.reason);
      else external?.addEventListener("abort", abort, { once: true });
      try {
        throwIfStale(controller);
        const value = await apiFetch<T>(
          path.replaceAll(":workspaceId", encodeURIComponent(workspaceId)),
          { ...init, signal: controller.signal },
        );
        throwIfStale(controller);
        return value;
      } catch (error) {
        throwIfStale(controller);
        if (error instanceof ApiError) {
          const current = workspace.current();
          if (error.status === 401) current.clear();
          else if (error.status === 403 || error.status === 404) {
            const recheck =
              denial === "resource-denied" ||
              (denial === "resource-missing" && error.status === 404);
            void current.refresh(recheck ? "resource-denied" : undefined);
          }
        }
        throw error;
      } finally {
        requestScope.controllers.delete(controller);
        external?.removeEventListener("abort", abort);
      }
    },
    [requestScope, workspace, denial],
  );
  return { request };
}

function abortError(reason?: unknown): DOMException {
  if (reason instanceof DOMException && reason.name === "AbortError")
    return reason;
  if (reason instanceof Error && reason.name === "AbortError")
    return new DOMException(reason.message, "AbortError");
  return new DOMException("Workspace context changed.", "AbortError");
}
