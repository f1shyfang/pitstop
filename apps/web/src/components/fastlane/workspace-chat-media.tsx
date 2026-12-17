"use client";
import { useAuth } from "@clerk/nextjs";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { ApiError, useWorkspaceApi } from "@/lib/client/api-fetch";
import { useWorkspaceChatRecovery } from "./workspace-chat-recovery";

const reference = z.object({
  id: z.uuid(),
  version: z.number().int().min(1).max(2147483647),
});
const ready = reference.extend({
  status: z.literal("ready"),
  mediaType: z.enum(["image", "video"]),
  mimeType: z.enum([
    "image/jpeg",
    "image/png",
    "image/webp",
    "video/mp4",
    "video/quicktime",
  ]),
  bytes: z.number().int().positive(),
});
const unavailable = reference.extend({
  version: reference.shape.version.nullable(),
  status: z.literal("unavailable"),
});
const projection = z
  .array(z.union([ready, unavailable]))
  .min(1)
  .max(10)
  .refine(
    (rows) =>
      new Set(rows.map((row) => row.id.toLowerCase())).size === rows.length,
  );
export type MessageMedia = z.infer<typeof ready> | z.infer<typeof unavailable>;
export type MediaReference = z.infer<typeof reference>;
export function parseMessageMedia(value: unknown): MessageMedia[] | null {
  if (value === undefined) return [];
  const parsed = projection.safeParse(value);
  if (!parsed.success) return null;
  if (
    parsed.data.some(
      (row) =>
        row.status === "ready" &&
        (row.mediaType !==
          (row.mimeType.startsWith("image/") ? "image" : "video") ||
          row.bytes > (row.mediaType === "image" ? 10 : 50) * 1024 * 1024),
    )
  )
    return null;
  return parsed.data;
}
export function sameMediaReferences(
  value: unknown,
  expected: readonly MediaReference[],
) {
  const rows = parseMessageMedia(value);
  return (
    rows !== null &&
    rows.length === expected.length &&
    rows.every(
      (row, index) =>
        row.id.toLowerCase() === expected[index]?.id.toLowerCase() &&
        row.version === expected[index]?.version,
    )
  );
}
const listed = reference.extend({
  status: z.literal("ready"),
  context: z.string(),
  mimeType: z.string(),
  bytes: z.number().int().nonnegative(),
  width: z.number().int().nullable().optional(),
  height: z.number().int().nullable().optional(),
  durationMs: z.number().int().nullable().optional(),
});
export type SelectedMedia = z.infer<typeof listed>;
export function mediaChoiceProblem(row: SelectedMedia) {
  if (row.context === "generated_output")
    return "Generated outputs need separate provenance and are unavailable here.";
  const image = ["image/jpeg", "image/png", "image/webp"].includes(
      row.mimeType,
    ),
    video = ["video/mp4", "video/quicktime"].includes(row.mimeType);
  if (!image && !video)
    return "This file type cannot be attached to workspace chat.";
  // Match known Creative container/context compatibility; the server remains authoritative.
  if (
    image
      ? ![
          "library",
          "composer",
          "custom",
          "ai_reference",
          "persona_base",
          "product_image",
          "slideshow_member",
        ].includes(row.context)
      : !["library", "composer", "custom", "demo_video"].includes(row.context)
  )
    return "This media context is incompatible with a chat attachment.";
  if (
    !Number.isSafeInteger(row.width) ||
    !row.width ||
    row.width < 1 ||
    row.width > 4096 ||
    !Number.isSafeInteger(row.height) ||
    !row.height ||
    row.height < 1 ||
    row.height > 4096
  )
    return "Verified dimensions up to 4096 pixels are required.";
  if (row.bytes < 1 || row.bytes > (image ? 10 : 50) * 1024 * 1024)
    return "This file exceeds the chat attachment size limit.";
  if (
    video &&
    (!row.durationMs ||
      row.durationMs < 1 ||
      row.durationMs >
        (row.context === "demo_video"
          ? 30000
          : row.context === "library"
            ? 180000
            : 600000))
  )
    return "This clip exceeds its supported duration or has no verified duration.";
  return "";
}
function useMediaAuthority() {
  const identity = useWorkspace(),
    auth = useAuth();
  const scope = JSON.stringify([
    identity.actor?.id,
    identity.selectedWorkspace?.id,
    identity.selectedWorkspace?.role,
    identity.generation,
    auth.sessionId,
    auth.isLoaded,
    auth.isSignedIn,
  ]);
  const current = () => {
    const now = identity.current();
    return Boolean(
      auth.isLoaded &&
        auth.isSignedIn &&
        !!auth.sessionId &&
        identity.status === "ready" &&
        !!identity.actor?.id &&
        !!identity.selectedWorkspace?.id &&
        now.status === "ready" &&
        now.actor?.id === identity.actor.id &&
        now.selectedWorkspace?.id === identity.selectedWorkspace.id &&
        now.selectedWorkspace?.role === identity.selectedWorkspace.role &&
        now.generation === identity.generation,
    );
  };
  return { scope, current, workspaceId: identity.selectedWorkspace?.id };
}
export function ProtectedChatPreview({ media }: { media: MessageMedia }) {
  const authority = useMediaAuthority();
  if (!authority.current()) return null;
  return (
    <ScopedPreview
      key={`${authority.scope}:${media.id}:${media.version}:${media.status}`}
      media={media}
      workspaceId={authority.workspaceId ?? ""}
      current={authority.current}
    />
  );
}
function ScopedPreview({
  media,
  workspaceId,
  current,
}: {
  media: MessageMedia;
  workspaceId: string;
  current: () => boolean;
}) {
  const [open, setOpen] = useState(false),
    [failed, setFailed] = useState(false),
    [attempt, setAttempt] = useState(0);
  if (!current()) return null;
  if (media.status === "unavailable" && media.version === null)
    return (
      <p>
        Attachment {media.id} has no recorded version and is unavailable. No
        current version was inferred.
      </p>
    );
  if (media.status === "unavailable")
    return (
      <p>
        Attachment {media.id} version {media.version} is unavailable. Its saved
        version was not replaced.
      </p>
    );
  const src = `/api/workspaces/${encodeURIComponent(workspaceId)}/creative/media/${encodeURIComponent(media.id)}/preview?version=${media.version}`;
  return (
    <div>
      <p>
        {media.mediaType} · {media.id} · version {media.version} ·{" "}
        {media.mimeType} · {media.bytes} bytes
      </p>
      <button
        type="button"
        onClick={() => {
          if (current()) {
            setOpen(!open);
            setFailed(false);
          }
        }}
      >
        {open ? "Hide" : "Preview"} {media.id} version {media.version}
      </button>
      {open &&
        (failed ? (
          <>
            <p role="alert">
              This exact private preview could not be loaded. It may be
              unavailable or access may have changed.
            </p>
            <button
              type="button"
              onClick={() => {
                if (current()) {
                  setFailed(false);
                  setAttempt((value) => value + 1);
                }
              }}
            >
              Retry preview {media.id} version {media.version}
            </button>
          </>
        ) : media.mediaType === "image" ? (
          // biome-ignore lint/performance/noImgElement: authenticated private preview, no storage URLs or Next optimizer.
          <img
            key={attempt}
            src={src}
            alt={`Saved attachment ${media.id} version ${media.version}`}
            onError={() => {
              if (current()) setFailed(true);
            }}
            style={{ maxWidth: "100%", maxHeight: 320 }}
          />
        ) : (
          // biome-ignore lint/a11y/useMediaCaption: existing private clip preview; no transcript or caption track is supplied by Creative.
          <video
            key={attempt}
            src={src}
            aria-label={`Saved video ${media.id} version ${media.version}`}
            controls
            preload="metadata"
            onError={() => {
              if (current()) setFailed(true);
            }}
            style={{ maxWidth: "100%", maxHeight: 320 }}
          />
        ))}{" "}
    </div>
  );
}
export function SavedChatMedia({ value }: { value: unknown }) {
  const rows = parseMessageMedia(value);
  return (
    <section aria-label="Saved message attachments">
      <p>
        Saved to this workspace. AI cannot use these attachments. No generation
        or delivery was requested.
      </p>
      {rows === null ? (
        <p role="alert">
          Saved attachment details could not be verified. Refresh chat history
          to check them.
        </p>
      ) : (
        rows.map((row) => (
          <ProtectedChatPreview key={`${row.id}:${row.version}`} media={row} />
        ))
      )}
    </section>
  );
}
export function SelectedChatMedia({
  rows,
  disabled,
  onChange,
}: {
  rows: SelectedMedia[];
  disabled: boolean;
  onChange: (rows: SelectedMedia[]) => void;
}) {
  const move = (index: number, delta: number) => {
    if (disabled) return;
    const next = [...rows],
      target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };
  return (
    <section aria-label="Selected chat attachments">
      {rows.length > 0 && (
        <p>
          {rows.length} of 10 exact saved versions selected. Attachments are
          saved privately; AI cannot use them.
        </p>
      )}
      {rows.map((row, index) => (
        <div key={row.id}>
          <p>Attachment {index + 1}</p>
          <ProtectedChatPreview
            media={{
              id: row.id,
              version: row.version,
              status: "ready",
              mediaType: row.mimeType.startsWith("image/") ? "image" : "video",
              mimeType: row.mimeType as z.infer<typeof ready>["mimeType"],
              bytes: row.bytes,
            }}
          />
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              if (!disabled)
                onChange(rows.filter((item) => item.id !== row.id));
            }}
          >
            Remove {row.id} version {row.version}
          </button>
          <button
            type="button"
            disabled={disabled || index === 0}
            onClick={() => move(index, -1)}
          >
            Move {row.id} earlier
          </button>
          <button
            type="button"
            disabled={disabled || index === rows.length - 1}
            onClick={() => move(index, 1)}
          >
            Move {row.id} later
          </button>
        </div>
      ))}
    </section>
  );
}
export function ChatMediaPicker({
  selected,
  disabled,
  onChange,
  onClose,
}: {
  selected: SelectedMedia[];
  disabled: boolean;
  onChange: (rows: SelectedMedia[]) => void;
  onClose: () => void;
}) {
  const authority = useMediaAuthority();
  if (!authority.current()) return null;
  return (
    <ScopedPicker
      key={authority.scope}
      {...{ selected, disabled, onChange, onClose }}
      current={authority.current}
    />
  );
}
function ScopedPicker({
  selected,
  disabled,
  onChange,
  onClose,
  current,
}: {
  selected: SelectedMedia[];
  disabled: boolean;
  onChange: (rows: SelectedMedia[]) => void;
  onClose: () => void;
  current: () => boolean;
}) {
  const recovery = useWorkspaceChatRecovery();
  const [denied, setDenied] = useState(false);
  const { request } = useWorkspaceApi("resource-denied"),
    latest = useRef({ request, current });
  latest.current = { request, current };
  const [rows, setRows] = useState<SelectedMedia[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [error, setError] = useState<"first" | "more" | null>(null),
    [loading, setLoading] = useState(false),
    [notice, setNotice] = useState("");
  const busy = useRef<AbortController | null>(null),
    seen = useRef(new Set<string>()),
    alive = useRef(true);
  async function load(next: string | null) {
    if (busy.current || disabled || !latest.current.current()) return;
    const controller = new AbortController();
    busy.current = controller;
    setLoading(true);
    setError(null);
    const valid = () =>
      alive.current && !controller.signal.aborted && latest.current.current();
    try {
      const result = await latest.current.request<{
        media: unknown[];
        nextCursor?: unknown;
      }>(
        `/api/workspaces/:workspaceId/creative/media?limit=24${next ? `&cursor=${encodeURIComponent(next)}` : ""}`,
        { signal: controller.signal, cache: "no-store" },
      );
      if (!valid()) return;
      const parsed = z.array(listed).max(24).safeParse(result.media),
        continuation = result.nextCursor ?? null;
      if (
        !parsed.success ||
        (continuation !== null &&
          (typeof continuation !== "string" ||
            !continuation ||
            continuation.length > 4096 ||
            (next !== null && seen.current.has(continuation)))) ||
        new Set(parsed.data.map((row) => row.id.toLowerCase())).size !==
          parsed.data.length
      )
        throw Error("invalid page");
      if (!next) seen.current.clear();
      if (continuation) seen.current.add(continuation as string);
      setRows((previous) =>
        next
          ? [
              ...previous,
              ...parsed.data.filter(
                (row) =>
                  !previous.some(
                    (old) => old.id === row.id && old.version === row.version,
                  ),
              ),
            ]
          : parsed.data,
      );
      setCursor(continuation as string | null);
      setDenied(false);
    } catch (cause) {
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
        recovery?.withdraw();
        if (valid()) {
          setDenied(true);
          setRows([]);
          setCursor(null);
          onChange([]);
        }
      }
      if (valid()) setError(next ? "more" : "first");
    } finally {
      if (busy.current === controller) busy.current = null;
      if (valid()) setLoading(false);
    }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: one initial page per mounted authority; latest scoped API fences retries.
  useEffect(() => {
    alive.current = true;
    void load(null);
    return () => {
      alive.current = false;
      busy.current?.abort();
      busy.current = null;
    };
  }, []);
  if (!current()) return null;
  return (
    <section
      role="dialog"
      aria-label="Choose saved Creative media"
      aria-modal="true"
    >
      <h3>Choose exact saved media versions</h3>
      <p>
        Up to ten verified images or clips. No upload or AI processing.
        Selection order is retained; current access is checked again when
        saving.
      </p>
      {denied && (
        <p role="alert">
          Access to these media choices was denied. Earlier choices and previews
          were withdrawn; retry a fresh authorized list.
        </p>
      )}
      <SelectedChatMedia
        rows={denied ? [] : selected}
        disabled={disabled}
        onChange={onChange}
      />
      {notice && <p role="status">{notice}</p>}
      {loading && <p role="status">Loading saved media…</p>}
      {error && (
        <div role="alert">
          <p>
            Saved media could not be read. Your selected exact versions are
            retained.
          </p>
          <button
            type="button"
            disabled={loading || disabled}
            onClick={() => void load(error === "more" ? cursor : null)}
          >
            Retry saved media {error === "more" ? "page" : "list"}
          </button>
        </div>
      )}
      {!loading && !error && !rows.length && (
        <p>
          No ready Creative media is listed. Use Studio Library to manage
          existing media.
        </p>
      )}
      {rows.map((row) => {
        const problem = mediaChoiceProblem(row),
          selectedVersion = selected.find(
            (item) => item.id.toLowerCase() === row.id.toLowerCase(),
          ),
          chosen = selectedVersion?.version === row.version,
          conflictingVersion = selectedVersion !== undefined && !chosen;
        return (
          <div key={`${row.id}:${row.version}`}>
            <p>
              {row.id} · version {row.version} · {row.context} · {row.mimeType}
            </p>
            {problem && <p>{problem}</p>}
            {conflictingVersion && (
              <p>
                Version {selectedVersion?.version} is already selected. Remove
                it before explicitly choosing version {row.version}.
              </p>
            )}
            <button
              type="button"
              disabled={
                disabled || denied || !!problem || chosen || conflictingVersion
              }
              onClick={() => {
                if (
                  disabled ||
                  !current() ||
                  mediaChoiceProblem(row) ||
                  selected.some(
                    (item) => item.id.toLowerCase() === row.id.toLowerCase(),
                  )
                )
                  return;
                if (selected.length >= 10) {
                  setNotice(
                    "At most ten different media can be attached. Remove a selected item before adding another.",
                  );
                  return;
                }
                onChange([...selected, row]);
                setNotice("");
              }}
            >
              {chosen ? "Selected" : "Select"} {row.id} version {row.version}
            </button>
          </div>
        );
      })}
      {cursor && error !== "first" && (
        <button
          type="button"
          disabled={loading || disabled}
          onClick={() => void load(cursor)}
        >
          Load more saved media
        </button>
      )}
      <button
        type="button"
        disabled={loading || disabled}
        onClick={() => void load(null)}
      >
        Refresh saved media
      </button>
      <button type="button" disabled={disabled} onClick={onClose}>
        Done choosing media
      </button>
    </section>
  );
}
