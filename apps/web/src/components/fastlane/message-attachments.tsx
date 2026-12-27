"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import {
  type CreativeMediaRecord,
  uploadCreativeMedia,
  useWorkspaceApi,
} from "@/modules/creative/client/workspace-client";
import type { MessageMedia } from "@/modules/planning/domain/message-media";
import { Button, Modal } from "./ui";

function reference(item: CreativeMediaRecord): MessageMedia | null {
  if (
    item.status !== "ready" ||
    !["composer", "library", "custom"].includes(item.context) ||
    !["video", "image"].includes(item.mediaType) ||
    item.bytes <= 0 ||
    item.bytes > (item.mediaType === "image" ? 10485760 : 52428800)
  )
    return null;
  return {
    mediaId: item.id,
    kind: item.mediaType === "video" ? "video" : "image",
    version: item.version,
  };
}

export function AttachmentPreview({
  workspaceId,
  media,
}: {
  workspaceId: string;
  media: MessageMedia;
}) {
  const [failed, setFailed] = useState(false);
  const src = `/api/workspaces/${encodeURIComponent(workspaceId)}/creative/media/${encodeURIComponent(media.mediaId)}/preview?version=${media.version}`;
  if (failed) return <span>Preview unavailable</span>;
  return media.kind === "image" ? (
    <Image
      unoptimized
      width={96}
      height={72}
      style={{ objectFit: "contain" }}
      src={src}
      alt="Attached workspace image"
      onError={() => setFailed(true)}
    />
  ) : (
    <video
      width={128}
      height={80}
      aria-label="Attached workspace video"
      controls
      muted
      preload="none"
      src={src}
      onError={() => setFailed(true)}
    />
  );
}

export function AttachmentPicker({
  workspaceId,
  selected,
  onAdd,
  onClose,
}: {
  workspaceId: string;
  selected: MessageMedia[];
  onAdd: (item: MessageMedia) => void;
  onClose: () => void;
}) {
  const api = useWorkspaceApi();
  const [media, setMedia] = useState<CreativeMediaRecord[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const [loading, setLoading] = useState(false);
  const [retryFile, setRetryFile] = useState<File | null>(null);
  const mounted = useRef(false);
  const seen = useRef(new Set<string>());
  const uploading = useRef(false);
  const current = () => mounted.current && api.isCurrent?.() !== false;
  const load = async (after: string | null) => {
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({ limit: "20", forMessage: "true" });
      if (after) query.set("cursor", after);
      const page = await api.request<{
        media: CreativeMediaRecord[];
        nextCursor?: string | null;
      }>(`/api/workspaces/:workspaceId/creative/media?${query}`);
      if (!current()) return;
      if (page.nextCursor && seen.current.has(page.nextCursor))
        throw new Error(
          "Studio returned a repeated page. Reopen the picker to refresh.",
        );
      if (page.nextCursor) seen.current.add(page.nextCursor);
      setMedia(page.media.filter((row) => reference(row)));
      setCursor(page.nextCursor ?? null);
    } catch {
      if (current())
        setError(
          "Studio media could not load. Reopen the picker to try again.",
        );
    } finally {
      if (current()) setLoading(false);
    }
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const upload = async (file: File) => {
    if (uploading.current) return;
    uploading.current = true;
    setRetryFile(null);
    setError("");
    setProgress("Uploading…");
    try {
      const item = await uploadCreativeMedia(api, file, "composer", (state) => {
        if (current())
          setProgress(
            state.status === "uploading"
              ? `Uploading ${Math.round(100 * state.progress)}%`
              : "Checking upload…",
          );
      });
      if (!current()) return;
      const ref = reference(item);
      if (!ref)
        throw new Error(
          "This file is unavailable. Choose a ready image or video.",
        );
      onAdd(ref);
    } catch (cause) {
      if (current()) {
        setRetryFile(file);
        setError(
          cause instanceof Error
            ? cause.message
            : "The upload failed. Try again.",
        );
      }
    } finally {
      uploading.current = false;
      if (current()) setProgress("");
    }
  };
  return (
    <Modal title="Attach workspace media" onClose={onClose}>
      <p>
        You can attach up to ten files. Everyone in the workspace can see them.
        Guido receives only your text. Removing an attachment keeps the upload
        in Studio.
      </p>
      <label>
        Upload an image or video
        <input
          type="file"
          name="attachment"
          disabled={!!progress || loading}
          accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void upload(file);
          }}
        />
      </label>
      <p className="muted">
        JPEG, PNG or WebP up to 10 MiB. MP4 or MOV up to 50 MiB.
      </p>
      {progress && <p role="status">{progress}</p>}
      {error && <p role="alert">{error}</p>}
      {retryFile && (
        <Button disabled={loading} onClick={() => void upload(retryFile)}>
          Retry upload
        </Button>
      )}
      <Button
        disabled={!!progress || loading}
        onClick={() => {
          seen.current.clear();
          void load(null);
        }}
      >
        Choose from Studio
      </Button>
      {loading && <p role="status">Loading Studio media…</p>}
      {media?.length === 0 && !loading && (
        <p role="status">No eligible images or videos on this page.</p>
      )}
      {media?.map((item) => {
        const ref = reference(item);
        if (!ref) return null;
        return (
          <div key={item.id} className="info-row">
            <AttachmentPreview workspaceId={workspaceId} media={ref} />
            <span>
              {item.mimeType} · {item.width} × {item.height}
            </span>
            <Button
              disabled={
                !!progress ||
                loading ||
                selected.some((m) => m.mediaId === item.id)
              }
              onClick={() => onAdd(ref)}
            >
              Attach {ref.kind}
            </Button>
          </div>
        );
      })}
      {cursor && (
        <Button
          disabled={loading || !!progress}
          onClick={() => void load(cursor)}
        >
          Next page
        </Button>
      )}
    </Modal>
  );
}
