"use client";

import { createContext, useContext, type ReactNode } from "react";

export type CreativeApiError = {
  status: number;
  code: string;
  message: string;
};

export type CreativeWorkspaceApi = {
  request<T>(
    path: string,
    init?: RequestInit,
  ): Promise<{ data: T; response: Response }>;
};

/**
 * Injection point for Identity's `useWorkspace`/`useWorkspaceApi` client.
 * Until the shared client is present, the fallback relies only on the server
 * session cookie; it never sends a browser-selected workspace as authority.
 */
const defaultClient: CreativeWorkspaceApi = {
  async request<T>(path: string, init: RequestInit = {}) {
    if (!path.startsWith("/api/creative/")) {
      throw new Error("Creative requests must stay within the Creative API.");
    }
    const response = await fetch(path, {
      ...init,
      cache: "no-store",
      credentials: "same-origin",
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
    });
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    if (!response.ok) {
      const message = readMessage(body) ?? `Creative request failed (${response.status}).`;
      const code = readCode(body) ?? (response.status === 503 ? "INTEGRATION_UNAVAILABLE" : "REQUEST_FAILED");
      throw new CreativeApiRequestError({ status: response.status, code, message });
    }
    return { data: unwrapData(body) as T, response };
  },
};

const WorkspaceApiContext = createContext<CreativeWorkspaceApi>(defaultClient);

export function CreativeWorkspaceApiBridge({
  client,
  children,
}: {
  client: CreativeWorkspaceApi;
  children: ReactNode;
}) {
  return (
    <WorkspaceApiContext.Provider value={client}>
      {children}
    </WorkspaceApiContext.Provider>
  );
}

export function useCreativeWorkspaceApi() {
  return useContext(WorkspaceApiContext);
}

export class CreativeApiRequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(input: CreativeApiError) {
    super(input.message);
    this.name = "CreativeApiRequestError";
    this.status = input.status;
    this.code = input.code;
  }
}

function unwrapData(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  if (Object.hasOwn(record, "data")) return record.data;
  if (Object.hasOwn(record, "creative")) return record.creative;
  if (Object.hasOwn(record, "variant")) return record.variant;
  if (Object.hasOwn(record, "media")) return record.media;
  if (Object.hasOwn(record, "set")) return record.set;
  if (Object.hasOwn(record, "persona")) return record.persona;
  if (Object.hasOwn(record, "job")) return record.job;
  if (Object.hasOwn(record, "quote")) return record.quote;
  if (Object.hasOwn(record, "creatives")) return record.creatives;
  return value;
}

function readMessage(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.message === "string") return record.message;
  if (record.error && typeof record.error === "object") {
    const error = record.error as Record<string, unknown>;
    if (typeof error.message === "string") return error.message;
  }
  if (typeof record.error === "string") return record.error;
  return undefined;
}

function readCode(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.code === "string") return record.code;
  if (record.error && typeof record.error === "object") {
    const error = record.error as Record<string, unknown>;
    if (typeof error.code === "string") return error.code;
  }
  if (typeof record.error === "string") return record.error;
  return undefined;
}
