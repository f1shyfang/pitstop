"use client";

import { useMemo, useRef } from "react";
import { useWorkspace as useIdentityWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspaceApi as useIdentityWorkspaceApi } from "@/lib/client/api-fetch";

export type CreativeWorkspaceApi = {
  request<T>(path: string, init?: RequestInit): Promise<T>;
};

export type IdentityWorkspaceSnapshot = {
  status: "ready" | "loading" | "unavailable";
  id?: string;
  name?: string;
  actorId?: string;
  /** Changes on workspace selection, actor change, or sign-out/sign-in. */
  generation: string | number;
};

/** Uses Identity's real workspace context and freshness-checked API client. */
export function useWorkspace() {
  const workspace = useIdentityWorkspace();
  return {
    status:
      workspace.status === "ready"
        ? ("ready" as const)
        : workspace.status === "loading"
          ? ("loading" as const)
          : ("unavailable" as const),
    id: workspace.selectedWorkspace?.id,
    name: workspace.selectedWorkspace?.name,
    actorId: workspace.actor?.id,
    generation: workspace.generation,
  };
}

export function workspaceScopeKey(workspace: IdentityWorkspaceSnapshot) {
  return `${workspace.status}:${workspace.actorId ?? "none"}:${workspace.id ?? "none"}:${workspace.generation}`;
}

export function useWorkspaceApi(): CreativeWorkspaceApi {
  const api = useIdentityWorkspaceApi();
  const requestRef = useRef(api.request);
  requestRef.current = api.request;
  return useMemo(
    () => ({
      request: <T,>(path: string, init?: RequestInit) =>
        requestRef.current<T>(path, init),
    }),
    [],
  );
}

export const useCreativeWorkspaceApi = useWorkspaceApi;

export type CreativeUploadContext =
  | "library"
  | "composer"
  | "custom"
  | "ai_reference"
  | "persona_base"
  | "product_image"
  | "slideshow_member"
  | "demo_video"
  | "pronunciation_audio";

export type CreativeMediaRecord = {
  id: string;
  context: CreativeUploadContext;
  mimeType: string;
  bytes: number;
  mediaType: "image" | "video" | "audio";
  status: "staging" | "validating" | "ready" | "rejected" | "archived";
  version: number;
  width?: number;
  height?: number;
  durationMs?: number;
  checksumSha256?: string;
  createdAt?: string;
};

export async function uploadCreativeMedia(
  api: CreativeWorkspaceApi,
  file: File,
  context: CreativeUploadContext,
): Promise<CreativeMediaRecord> {
  const image = /^image\/(jpeg|png|webp)$/i.test(file.type);
  const video = /^video\/(mp4|quicktime)$/i.test(file.type);
  const audio =
    context === "pronunciation_audio" && /^audio\//i.test(file.type);
  const imageContext =
    context !== "library" &&
    context !== "composer" &&
    context !== "custom" &&
    context !== "demo_video" &&
    context !== "pronunciation_audio";
  if (
    (!image && !video && !audio) ||
    (imageContext && !image) ||
    (context === "demo_video" && !video) ||
    (context === "pronunciation_audio" && !audio)
  ) {
    throw new Error(
      context === "demo_video"
        ? "Choose an MP4 or MOV video."
        : context === "pronunciation_audio"
          ? "Choose a supported audio recording."
          : "Choose a JPG, PNG, WebP image, MP4, or MOV video supported for this upload.",
    );
  }
  const maxBytes =
    context === "demo_video"
      ? 104_857_600
      : audio || image
        ? 10_485_760
        : 52_428_800;
  if (file.size < 1 || file.size > maxBytes) {
    throw new Error(
      audio
        ? "Audio recordings must be 10 MiB or smaller."
        : context === "demo_video"
          ? "Demo videos must be 100 MiB or smaller."
          : image
            ? "Images must be 10 MiB or smaller."
            : "Videos must be 50 MiB or smaller.",
    );
  }

  const session = await api.request<{
    uploadId: string;
    uploadMethod: "POST";
    uploadUrl: string;
    uploadFields: Record<string, string>;
    uploadToken: string;
  }>("/api/workspaces/:workspaceId/creative/media/uploads", {
    method: "POST",
    body: JSON.stringify({ context, declaredBytes: file.size }),
  });
  const destination = new URL(session.uploadUrl);
  if (
    destination.protocol !== "https:" ||
    destination.username ||
    destination.password ||
    session.uploadMethod !== "POST" ||
    !session.uploadFields ||
    typeof session.uploadFields !== "object" ||
    Array.isArray(session.uploadFields) ||
    Object.keys(session.uploadFields).length > 32 ||
    Object.entries(session.uploadFields).some(
      ([key, value]) =>
        key.length > 128 || typeof value !== "string" || value.length > 2_048,
    )
  ) {
    throw new Error("The secure upload destination is invalid.");
  }
  const form = new FormData();
  for (const [key, value] of Object.entries(session.uploadFields)) {
    form.append(key, value);
  }
  form.append("file", file, file.name);
  const uploaded = await fetch(destination.toString(), {
    method: session.uploadMethod,
    body: form,
    credentials: "omit",
    redirect: "error",
  });
  if (!uploaded.ok)
    throw new Error("The file could not be uploaded. Try again.");
  const result = await api.request<{ media: CreativeMediaRecord }>(
    `/api/workspaces/:workspaceId/creative/media/${encodeURIComponent(session.uploadId)}/finalize`,
    {
      method: "POST",
      body: JSON.stringify({ uploadToken: session.uploadToken }),
    },
  );
  const media = result.media;
  if (media?.status !== "ready") {
    throw new Error(
      "The upload is still being verified and is not ready to use.",
    );
  }
  return media;
}
