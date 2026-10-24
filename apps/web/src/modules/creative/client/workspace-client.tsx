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
  ): Promise<T>;
};

export type IdentityWorkspaceSnapshot = {
  status: "ready" | "loading" | "unavailable";
  id?: string;
  name?: string;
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
    return unwrapData(body) as T;
  },
};

const WorkspaceApiContext = createContext<CreativeWorkspaceApi>(defaultClient);
const WorkspaceContext = createContext<IdentityWorkspaceSnapshot>({
  status: "unavailable",
});

export function CreativeWorkspaceClientBridge({
  client,
  workspace,
  children,
}: {
  client: CreativeWorkspaceApi;
  workspace: IdentityWorkspaceSnapshot;
  children: ReactNode;
}) {
  return (
    <WorkspaceApiContext.Provider value={client}>
      <WorkspaceContext.Provider value={workspace}>
        {children}
      </WorkspaceContext.Provider>
    </WorkspaceApiContext.Provider>
  );
}

/** Mirrors Identity's future useWorkspace() hook without localStorage fallback. */
export function useWorkspace() {
  return useContext(WorkspaceContext);
}

/** Mirrors Identity's useWorkspaceApi() request<T> contract. */
export function useWorkspaceApi() {
  return useContext(WorkspaceApiContext);
}

export const useCreativeWorkspaceApi = useWorkspaceApi;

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

export type CreativeUploadContext =
  | "library"
  | "composer"
  | "custom"
  | "ai_reference"
  | "persona_base"
  | "product_image"
  | "slideshow_member"
  | "demo_video";

export type CreativeMediaRecord = {
  id: string;
  name?: string;
  fileName?: string;
  mimeType: string;
  bytes: number;
  mediaType: "image" | "video";
  status: "staging" | "validating" | "ready" | "rejected" | "archived";
  version: number;
  accessUrl?: string;
};

export async function uploadCreativeMedia(
  api: CreativeWorkspaceApi,
  file: File,
  context: CreativeUploadContext,
): Promise<CreativeMediaRecord> {
  const image = /^image\/(jpeg|png|webp)$/i.test(file.type);
  const video = /^video\/(mp4|quicktime)$/i.test(file.type);
  const imageContext = context !== "library" && context !== "composer" && context !== "custom" && context !== "demo_video";
  const maxBytes = image ? 10_485_760 : 52_428_800;
  if ((!image && !video) || (imageContext && !image) || (context === "demo_video" && !video)) {
    throw new Error(context === "demo_video" ? "Choose an MP4 or MOV video." : "Choose a JPG, PNG, WebP image, MP4, or MOV video supported for this upload.");
  }
  if (file.size < 1 || file.size > maxBytes) {
    throw new Error(image ? "Images must be 10 MiB or smaller." : "Videos must be 50 MiB or smaller.");
  }

  const session = await api.request<{
    uploadId: string;
    uploadUrl: string;
    uploadHeaders: Record<string, string>;
    uploadToken: string;
  }>("/api/creative/media/uploads", {
    method: "POST",
    body: JSON.stringify({ context, declaredBytes: file.size }),
  });
  const destination = new URL(session.uploadUrl);
  if (destination.protocol !== "https:" || destination.username || destination.password) {
    throw new Error("The secure upload destination is invalid.");
  }
  const uploaded = await fetch(destination.toString(), {
    method: "PUT",
    body: file,
    headers: session.uploadHeaders,
    credentials: "omit",
    redirect: "error",
  });
  if (!uploaded.ok) throw new Error("The file could not be uploaded. Try again.");
  const media = await api.request<CreativeMediaRecord>(
    `/api/creative/media/${encodeURIComponent(session.uploadId)}/finalize`,
    {
      method: "POST",
      body: JSON.stringify({ uploadToken: session.uploadToken }),
    },
  );
  if (!media || media.status !== "ready") {
    throw new Error("The upload is still being verified and is not ready to use.");
  }
  return media;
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
