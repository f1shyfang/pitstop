"use client";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/fastlane/ui";
import {
  type CreativeWorkspaceApi,
  useWorkspace,
} from "../client/workspace-client";

const base = "/api/workspaces/:workspaceId/creative";
export function ExactSourcePreview({
  api,
  source,
  requiredType,
  mimeTypes,
}: {
  api: CreativeWorkspaceApi;
  source: { assetId: string; version: number };
  requiredType?: "image" | "video";
  mimeTypes?: readonly string[];
}) {
  const [state, setState] = useState<{
    kind?: "image" | "video" | "audio";
    loading?: boolean;
    error?: string;
  }>({});
  const alive = useRef(true),
    sequence = useRef(0),
    pending = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      sequence.current++;
    };
  }, []);
  const current = () => alive.current && api.isCurrent?.() !== false;
  async function preview() {
    if (!current() || pending.current) return;
    pending.current = true;
    const attempt = ++sequence.current;
    setState({ loading: true });
    try {
      const { media } = await api.request<{
        media: {
          id: string;
          version: number;
          status: string;
          mimeType: string;
          mediaType: string;
        };
      }>(
        `${base}/media/${encodeURIComponent(source.assetId)}?version=${source.version}`,
      );
      if (!current() || attempt !== sequence.current) return;
      if (
        media.id !== source.assetId ||
        media.version !== source.version ||
        media.status !== "ready" ||
        !["image", "video", "audio"].includes(media.mediaType) ||
        !media.mimeType.startsWith(`${media.mediaType}/`) ||
        (requiredType && media.mediaType !== requiredType) ||
        (mimeTypes && !mimeTypes.includes(media.mimeType))
      )
        throw Error(
          "The exact saved source is unavailable or incompatible. Current media was not substituted.",
        );
      setState({ kind: media.mediaType as "image" | "video" | "audio" });
    } catch (cause) {
      if (current() && attempt === sequence.current)
        setState({
          error:
            cause instanceof Error
              ? cause.message
              : "Exact source preview is unavailable.",
        });
    } finally {
      pending.current = false;
    }
  }
  const workspace = useWorkspace();
  const src = `/api/workspaces/${encodeURIComponent(workspace.id ?? "")}/creative/media/${encodeURIComponent(source.assetId)}/preview?version=${source.version}`;
  const displayedAttempt = sequence.current;
  const fail = () => {
    if (current() && sequence.current === displayedAttempt)
      setState({
        error:
          "Exact source preview could not be loaded. Retry to check current access.",
      });
  };
  return (
    <div>
      <p>
        Media {source.assetId} · version {source.version}
      </p>
      <Button disabled={state.loading} onClick={() => void preview()}>
        {state.error
          ? "Retry exact source preview"
          : state.kind
            ? "Refresh exact source preview"
            : "Preview exact source"}
      </Button>
      {state.loading && <p role="status">Checking exact source access…</p>}
      {state.error && <p role="alert">{state.error}</p>}
      {state.kind === "image" && (
        <Image
          src={src}
          alt={`Saved source ${source.assetId} version ${source.version}`}
          width={480}
          height={480}
          unoptimized
          onError={fail}
        />
      )}
      {state.kind === "audio" && (
        // biome-ignore lint/a11y/useMediaCaption: saved media exposes no transcript resource
        <audio
          src={src}
          controls
          aria-label={`Saved source ${source.assetId} version ${source.version}`}
          onError={fail}
        />
      )}
      {state.kind === "video" && (
        // biome-ignore lint/a11y/useMediaCaption: saved media exposes no transcript resource
        <video
          src={src}
          controls
          aria-label={`Saved source ${source.assetId} version ${source.version}`}
          onError={fail}
        />
      )}
    </div>
  );
}
