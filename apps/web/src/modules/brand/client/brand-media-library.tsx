"use client";

import Image from "next/image";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../../components/fastlane/ui";
import {
  type CreativeMediaRecord,
  type CreativeUploadState,
  uploadCreativeMedia,
  useWorkspace,
  useWorkspaceApi,
  workspaceScopeKey,
} from "../../creative/client/workspace-client";
import type { CreativeWorkspaceApi } from "../../creative/client/workspace-scope";
import type { BrandMediaPage, BrandMediaView } from "../domain/media";
import { BrandMutationKeys, mutationRequestOptions } from "./mutation-request";

type LibraryUsage =
  | "logo"
  | "general_photo"
  | "general_footage"
  | "past_ad"
  | "demo";
type LibraryKind = "photos" | "demo";
type SelectionStatus =
  | "selected"
  | "uploading"
  | "ready"
  | "attached"
  | "failed";
type UploadAsset = {
  assetId: string;
  version: string;
  mimeType: string;
  measuredBytes: number;
  durationSeconds: number | null;
  creativeContext: "library" | "demo_video";
};
type SelectedMedia = {
  key: string;
  file: File | null;
  usage: LibraryUsage;
  status: SelectionStatus;
  progress: number | null;
  error: string;
  retryable: boolean;
  asset: UploadAsset | null;
};
type ExistingCreativeRow = {
  asset: UploadAsset;
  defaultUsage: LibraryUsage;
};
type MediaReceipt = { revision: number; result: unknown; replayed: boolean };
type ReplacementStage = {
  targetId: string;
  targetAssetId: string | null;
  targetAssetVersion: string | null;
  newLinkId: string;
  asset: UploadAsset;
  usage: LibraryUsage;
  validated: boolean;
};

function matchingReplacement(
  stage: ReplacementStage,
  rows: BrandMediaView[],
): boolean {
  const target = rows.find((item) => item.id === stage.targetId);
  const replacement = rows.find((item) => item.id === stage.newLinkId);
  return (
    !!target &&
    !!replacement &&
    target.assetId === stage.targetAssetId &&
    target.assetVersion === stage.targetAssetVersion &&
    target.usage === stage.usage &&
    replacement.assetId === stage.asset.assetId &&
    replacement.assetVersion === stage.asset.version &&
    replacement.usage === stage.usage &&
    replacement.availability === "ready"
  );
}
type ReplacementIntent = {
  signature: string;
  attachment: { path: string; body: Record<string, unknown> };
  target: Pick<BrandMediaView, "id" | "assetId" | "assetVersion" | "usage">;
};
type LibraryWrite = { scope: string };

const MAX_SELECTED_FILES = 20;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_GENERAL_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_DEMO_BYTES = 100 * 1024 * 1024;
const MAX_GENERAL_VIDEO_SECONDS = 180;
const MAX_MEDIA_PAGES = 5;
const CREATIVE_MEDIA_PAGE_SIZE = 50;
const MAX_IMAGE_DIMENSION = 4096;
const MAX_IMAGE_PIXELS = 40_000_000;
const ALLOWED_LIBRARY_USAGES = new Set<LibraryUsage>([
  "logo",
  "general_photo",
  "general_footage",
  "past_ad",
  "demo",
]);

function usageLabel(usage: LibraryUsage, mimeType?: string | null): string {
  switch (usage) {
    case "logo":
      return "Logo";
    case "general_photo":
      return "General photo";
    case "general_footage":
      return "General footage";
    case "past_ad":
      return isImageMime(mimeType ?? "")
        ? "Past ad image"
        : isVideoMime(mimeType ?? "")
          ? "Past ad video"
          : "Past ad";
    case "demo":
      return "Demo video";
  }
}

function isImageMime(mimeType: string): boolean {
  return ["image/jpeg", "image/png", "image/webp"].includes(mimeType);
}

function isVideoMime(mimeType: string): boolean {
  return ["video/mp4", "video/quicktime"].includes(mimeType);
}

function usagesForMime(mimeType: string, kind: LibraryKind): LibraryUsage[] {
  if (isImageMime(mimeType))
    return kind === "photos" ? ["general_photo", "logo", "past_ad"] : [];
  if (!isVideoMime(mimeType)) return [];
  return kind === "demo" ? ["demo"] : ["general_footage", "past_ad"];
}

function usageForFile(file: File, kind: LibraryKind): LibraryUsage {
  if (kind === "demo") return "demo";
  return isImageMime(file.type) ? "general_photo" : "general_footage";
}

function validateSelection(
  file: File,
  usage: LibraryUsage,
  kind: LibraryKind,
): string {
  if (!usagesForMime(file.type, kind).includes(usage))
    return "That file type cannot use the selected media purpose.";
  if (file.size < 1) return "Choose a non-empty file.";
  if (isImageMime(file.type) && file.size > MAX_IMAGE_BYTES)
    return "Images must be 10 MiB or smaller.";
  if (isVideoMime(file.type)) {
    const maxBytes = kind === "demo" ? MAX_DEMO_BYTES : MAX_GENERAL_VIDEO_BYTES;
    if (file.size > maxBytes)
      return kind === "demo"
        ? "Demo videos must be 100 MiB or smaller."
        : "General videos must be 50 MiB or smaller.";
  }
  return "";
}

function safeMediaPage(value: unknown): value is BrandMediaPage {
  if (!value || typeof value !== "object") return false;
  const page = value as { items?: unknown; nextCursor?: unknown };
  return (
    Array.isArray(page.items) &&
    (page.nextCursor === null || typeof page.nextCursor === "string")
  );
}

function safeMediaItem(item: BrandMediaView): boolean {
  return (
    item.productId === null &&
    item.usage !== "product_image" &&
    (item.usage === "pronunciation" ||
      ALLOWED_LIBRARY_USAGES.has(item.usage as LibraryUsage)) &&
    typeof item.id === "string" &&
    ["ready", "pending", "failed", "unavailable"].includes(item.availability) &&
    (item.assetId === null || typeof item.assetId === "string") &&
    (item.assetVersion === null || typeof item.assetVersion === "string") &&
    (item.unavailableReason === null ||
      ["missing", "revoked", "version_changed"].includes(
        item.unavailableReason,
      )) &&
    (item.previewUrl === null || typeof item.previewUrl === "string") &&
    (item.mimeType === null || typeof item.mimeType === "string") &&
    (item.measuredBytes === null ||
      (Number.isSafeInteger(item.measuredBytes) && item.measuredBytes >= 0)) &&
    (item.durationSeconds === null ||
      (Number.isFinite(item.durationSeconds) && item.durationSeconds >= 0)) &&
    Number.isSafeInteger(item.ordinal) &&
    typeof item.isMain === "boolean"
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "The media request failed. Your selection is still here; retry or remove it.";
}

function isConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as {
    code?: unknown;
    status?: unknown;
    message?: unknown;
  };
  return (
    (value.code === "CONFLICT" && value.status === 409) ||
    (typeof value.message === "string" &&
      /conflict|changed|stale/iu.test(value.message))
  );
}

function isCollectionCapacityConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const message = (error as { message?: unknown }).message;
  return (
    typeof message === "string" &&
    /collection[^.]{0,80}(?:limit|allows at most)|association limit/iu.test(
      message,
    )
  );
}

function safeCreativeAsset(
  media: CreativeMediaRecord,
  usage: LibraryUsage,
): UploadAsset | null {
  if (
    media.status !== "ready" ||
    !media.id ||
    !Number.isSafeInteger(media.version) ||
    media.version < 1 ||
    !Number.isSafeInteger(media.bytes) ||
    media.bytes < 1 ||
    !media.mimeType
  )
    return null;
  const video = media.mimeType.startsWith("video/");
  const durationSeconds =
    typeof media.durationMs === "number" ? media.durationMs / 1000 : null;
  if (
    video &&
    usage !== "demo" &&
    (media.bytes > MAX_GENERAL_VIDEO_BYTES ||
      durationSeconds === null ||
      durationSeconds > MAX_GENERAL_VIDEO_SECONDS)
  )
    return null;
  if (
    usage === "demo" &&
    (!video ||
      media.bytes > MAX_DEMO_BYTES ||
      durationSeconds === null ||
      durationSeconds > 30)
  )
    return null;
  if (!video && media.bytes > MAX_IMAGE_BYTES) return null;
  return {
    assetId: media.id,
    version: String(media.version),
    mimeType: media.mimeType,
    measuredBytes: media.bytes,
    durationSeconds,
    creativeContext: usage === "demo" ? "demo_video" : "library",
  };
}

function safeExistingCreativeRow(
  value: unknown,
  kind: LibraryKind,
): ExistingCreativeRow | null {
  if (!value || typeof value !== "object") return null;
  const media = value as Partial<CreativeMediaRecord>;
  const expectedContext = kind === "demo" ? "demo_video" : "library";
  if (
    media.context !== expectedContext ||
    media.status !== "ready" ||
    typeof media.id !== "string" ||
    media.id.length === 0 ||
    !Number.isSafeInteger(media.version) ||
    (media.version ?? 0) < 1 ||
    !Number.isSafeInteger(media.bytes) ||
    (media.bytes ?? 0) < 1 ||
    typeof media.mimeType !== "string"
  )
    return null;

  const image = isImageMime(media.mimeType);
  const video = isVideoMime(media.mimeType);
  if ((!image && !video) || media.mediaType !== (image ? "image" : "video"))
    return null;

  const durationMs = media.durationMs;
  if (
    video &&
    (typeof durationMs !== "number" ||
      !Number.isFinite(durationMs) ||
      durationMs < 0)
  )
    return null;
  if (
    image &&
    (!Number.isSafeInteger(media.width) ||
      !Number.isSafeInteger(media.height) ||
      (media.width ?? 0) < 1 ||
      (media.height ?? 0) < 1 ||
      (media.width ?? 0) > MAX_IMAGE_DIMENSION ||
      (media.height ?? 0) > MAX_IMAGE_DIMENSION ||
      (media.width ?? 0) * (media.height ?? 0) > MAX_IMAGE_PIXELS)
  )
    return null;

  const mimeType = media.mimeType;
  const bytes = media.bytes as number;
  const seconds = video ? (durationMs as number) / 1000 : null;
  if (image && bytes > MAX_IMAGE_BYTES) return null;
  if (
    video &&
    kind === "demo" &&
    (bytes > MAX_DEMO_BYTES || (seconds ?? 0) > 30)
  )
    return null;
  if (
    video &&
    kind === "photos" &&
    (bytes > MAX_GENERAL_VIDEO_BYTES ||
      (seconds ?? 0) > MAX_GENERAL_VIDEO_SECONDS)
  )
    return null;

  const usage: LibraryUsage =
    kind === "demo" ? "demo" : image ? "general_photo" : "general_footage";
  return {
    defaultUsage: usage,
    asset: {
      assetId: media.id,
      version: String(media.version),
      mimeType,
      measuredBytes: bytes,
      durationSeconds: seconds,
      creativeContext: expectedContext,
    },
  };
}

function validateExistingUsage(
  asset: UploadAsset,
  usage: LibraryUsage,
  kind: LibraryKind,
): string {
  if (!usagesForMime(asset.mimeType, kind).includes(usage))
    return "That file type cannot use the selected media purpose.";
  if (asset.measuredBytes < 1)
    return "Creative returned invalid measured size.";
  if (!isImageMime(asset.mimeType) && !isVideoMime(asset.mimeType))
    return "Creative returned an unsupported media type.";
  if (
    isVideoMime(asset.mimeType) &&
    (asset.durationSeconds === null ||
      !Number.isFinite(asset.durationSeconds) ||
      asset.durationSeconds < 0)
  )
    return "Creative did not return a valid media duration.";
  if (isImageMime(asset.mimeType) && asset.measuredBytes > MAX_IMAGE_BYTES)
    return "Images must be 10 MiB or smaller.";
  if (asset.mimeType.startsWith("video/")) {
    if (usage === "demo" && asset.measuredBytes > MAX_DEMO_BYTES)
      return "Demo videos must be 100 MiB or smaller.";
    if (
      usage !== "demo" &&
      (asset.measuredBytes > MAX_GENERAL_VIDEO_BYTES ||
        (asset.durationSeconds ?? Number.POSITIVE_INFINITY) >
          MAX_GENERAL_VIDEO_SECONDS)
    )
      return "General videos must be 50 MiB or smaller and 3 minutes or shorter.";
    if (
      usage === "demo" &&
      (asset.durationSeconds ?? Number.POSITIVE_INFINITY) > 30
    )
      return "Demo videos must be 30 seconds or shorter.";
  }
  return "";
}

function updateSelection(
  current: SelectedMedia[],
  key: string,
  update: Partial<SelectedMedia>,
): SelectedMedia[] {
  return current.map((item) =>
    item.key === key ? { ...item, ...update } : item,
  );
}

function statusForSavedMedia(item: BrandMediaView): string {
  if (item.availability !== "unavailable") return item.availability;
  switch (item.unavailableReason) {
    case "missing":
      return "unavailable · missing in Creative";
    case "revoked":
      return "unavailable · revoked in Creative";
    case "version_changed":
      return "unavailable · media version changed";
    default:
      return "unavailable";
  }
}

export function BrandMediaLibrary({
  kind,
  notify,
}: {
  kind: LibraryKind;
  notify: (message: string) => void;
}) {
  const workspace = useWorkspace();
  const api = useWorkspaceApi();
  const workspaceKey = workspaceScopeKey(workspace);
  const uploadIntentScope = useMemo(() => ({ workspaceKey }), [workspaceKey]);
  const workspaceKeyRef = useRef(workspaceKey);
  const apiRef = useRef(api);
  const mutationKeysRef = useRef(new BrandMutationKeys());
  const selectionSequenceRef = useRef(0);
  const listAbortRef = useRef<AbortController | null>(null);
  const listSequenceRef = useRef(0);
  const revisionFloorRef = useRef(0);
  const writeRef = useRef<LibraryWrite | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const existingAbortRef = useRef<AbortController | null>(null);
  const existingRequestIdRef = useRef(0);
  const existingRequestedCursorsRef = useRef(new Set<string>());
  const replacementStageRef = useRef<ReplacementStage | null>(null);
  const replacementIntentRef = useRef<ReplacementIntent | null>(null);
  const [items, setItems] = useState<BrandMediaView[]>([]);
  const [selected, setSelected] = useState<SelectedMedia[]>([]);
  const [existingPickerOpen, setExistingPickerOpen] = useState(false);
  const [existingRows, setExistingRows] = useState<ExistingCreativeRow[]>([]);
  const [existingCursor, setExistingCursor] = useState<string | null>(null);
  const [existingLoading, setExistingLoading] = useState(false);
  const [existingError, setExistingError] = useState("");
  const [revision, setRevision] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [conflicted, setConflicted] = useState(false);
  const [replaceTargetId, setReplaceTargetId] = useState<string | null>(null);
  const replaceTargetRef = useRef(replaceTargetId);
  replaceTargetRef.current = replaceTargetId;
  const updateReplaceTarget = useCallback((id: string | null) => {
    replaceTargetRef.current = id;
    setReplaceTargetId(id);
  }, []);
  const [replaceCapacityBlocked, setReplaceCapacityBlocked] = useState(false);
  const [replayNeedsRead, setReplayNeedsRead] = useState(false);
  const [missingReplacementTarget, setMissingReplacementTarget] =
    useState(false);
  const [replacementStage, setReplacementStage] =
    useState<ReplacementStage | null>(null);
  const updateReplacementStage = useCallback(
    (stage: ReplacementStage | null) => {
      replacementStageRef.current = stage;
      setReplacementStage(stage);
    },
    [],
  );

  workspaceKeyRef.current = workspaceKey;
  apiRef.current = api;

  const isCurrent = useCallback(
    (key: string) =>
      workspaceKeyRef.current === key && apiRef.current.isCurrent?.() !== false,
    [],
  );

  const loadLibrary = useCallback(
    async (key: string, signal: AbortSignal) => {
      if (workspace.status !== "ready" || !workspace.id) return;
      const sequence = ++listSequenceRef.current;
      const ownsRead = () =>
        isCurrent(key) &&
        !signal.aborted &&
        sequence === listSequenceRef.current;
      setLoading(true);
      setError("");
      try {
        const profile = await apiRef.current.request<{ revision: number }>(
          "/api/brand/:workspaceId/profile",
          { method: "GET", cache: "no-store", signal },
        );
        if (!ownsRead()) return;
        const loaded: BrandMediaView[] = [];
        const allLoaded: BrandMediaView[] = [];
        let cursor: string | null = null;
        let complete = false;
        for (let page = 0; page < MAX_MEDIA_PAGES; page += 1) {
          const query = new URLSearchParams({
            productId: "null",
            limit: "50",
          });
          // During replacement recovery, absence must mean a missing link,
          // not merely a purpose that moved it to the other Brand library.
          if (
            kind === "demo" &&
            !replacementStageRef.current &&
            !replacementIntentRef.current
          )
            query.set("usage", "demo");
          if (cursor) query.set("cursor", cursor);
          const result: unknown = await apiRef.current.request(
            `/api/brand/:workspaceId/media?${query.toString()}`,
            { method: "GET", cache: "no-store", signal },
          );
          if (!ownsRead()) return;
          if (!safeMediaPage(result) || result.items.length > 50)
            throw new Error("Brand returned an invalid media page.");
          const pageItems = result.items as BrandMediaView[];
          if (!pageItems.every(safeMediaItem))
            throw new Error(
              "Brand returned media outside this workspace library.",
            );
          allLoaded.push(...pageItems);
          loaded.push(
            ...pageItems.filter(
              (item) =>
                ALLOWED_LIBRARY_USAGES.has(item.usage as LibraryUsage) &&
                (kind === "demo"
                  ? item.usage === "demo"
                  : item.usage !== "demo"),
            ),
          );
          if (!result.nextCursor) {
            complete = true;
            break;
          }
          cursor = result.nextCursor;
        }
        if (!complete)
          throw new Error(
            "The media library has more than the supported 250 saved associations. Some files are not shown; contact your workspace administrator before continuing.",
          );
        if (!ownsRead()) return;
        if (profile.revision < revisionFloorRef.current)
          throw new Error(
            "Brand returned an older library revision. Refresh the library again before continuing.",
          );
        const activeReplacement = replacementStageRef.current;
        const reviewedTargetId = replaceTargetRef.current;
        const missingTarget =
          !activeReplacement &&
          !!reviewedTargetId &&
          !allLoaded.some((item) => item.id === reviewedTargetId);
        setMissingReplacementTarget(missingTarget);
        if (missingTarget)
          setMessage(
            "The original association is no longer saved in this Brand library. The earlier attachment may have completed; a list match does not confirm its command. Retry the exact attachment to recover its receipt, or stop the local replacement review. Neither option detaches a saved association automatically.",
          );
        if (activeReplacement) {
          const replacementExists = allLoaded.some(
            (item) => item.id === activeReplacement.newLinkId,
          );
          const previousExists = allLoaded.some(
            (item) => item.id === activeReplacement.targetId,
          );
          if (replacementExists && !previousExists) {
            replacementIntentRef.current = null;
            updateReplacementStage(null);
            updateReplaceTarget(null);
            setReplaceCapacityBlocked(false);
            setSelected([]);
            setMessage(
              "The old Brand association is already detached. The replacement association remains saved; review its current purpose and availability.",
            );
          } else if (replacementExists && previousExists) {
            const validated = matchingReplacement(activeReplacement, allLoaded);
            updateReplacementStage({ ...activeReplacement, validated });
            if (!validated)
              setMessage(
                "The saved replacement or original association changed, or the replacement is not ready. Neither association was detached. Review the saved purposes and exact media versions, then refresh before finishing. You can explicitly detach the replacement to choose another file.",
              );
          } else if (!replacementExists) {
            replacementIntentRef.current = null;
            updateReplacementStage(null);
            if (!previousExists) updateReplaceTarget(null);
            setReplaceCapacityBlocked(false);
            setSelected((current) =>
              current.map((entry) =>
                entry.status === "attached"
                  ? { ...entry, status: "ready" }
                  : entry,
              ),
            );
            setMessage(
              previousExists
                ? "The replacement association is no longer saved. The original association remains; your verified file is ready to retry."
                : "The replacement association is no longer saved. Your verified file is ready to attach again.",
            );
          }
        }
        setItems(loaded);
        setReplayNeedsRead(false);
        revisionFloorRef.current = profile.revision;
        setRevision(profile.revision);
        setSelected((current) =>
          current.filter(
            (entry) =>
              entry.status === "attached" ||
              (replaceTargetRef.current !== null && entry.status === "ready") ||
              !entry.asset ||
              !loaded.some(
                (item) =>
                  item.assetId === entry.asset?.assetId &&
                  item.assetVersion === entry.asset?.version &&
                  item.usage === entry.usage &&
                  item.availability === "ready",
              ),
          ),
        );
        return loaded;
      } catch (caught) {
        if (ownsRead()) setError(errorMessage(caught));
      } finally {
        if (ownsRead()) setLoading(false);
      }
    },
    [
      isCurrent,
      kind,
      updateReplacementStage,
      updateReplaceTarget,
      workspace.id,
      workspace.status,
    ],
  );

  const loadExistingPage = useCallback(
    async (cursor: string | null, reset: boolean) => {
      if (workspace.status !== "ready" || !workspace.id) return;
      existingAbortRef.current?.abort();
      const controller = new AbortController();
      existingAbortRef.current = controller;
      const requestId = ++existingRequestIdRef.current;
      const key = workspaceKey;
      if (reset) {
        existingRequestedCursorsRef.current.clear();
        setExistingRows([]);
        setExistingCursor(null);
      } else if (cursor) {
        existingRequestedCursorsRef.current.add(cursor);
      }
      setExistingLoading(true);
      setExistingError("");
      const isRequestCurrent = () =>
        isCurrent(key) &&
        apiRef.current.isCurrent?.() !== false &&
        requestId === existingRequestIdRef.current &&
        !controller.signal.aborted;
      try {
        const query = new URLSearchParams({
          context: kind === "demo" ? "demo_video" : "library",
          limit: String(CREATIVE_MEDIA_PAGE_SIZE),
        });
        if (cursor) query.set("cursor", cursor);
        const result: unknown = await apiRef.current.request(
          `/api/workspaces/:workspaceId/creative/media?${query.toString()}`,
          { method: "GET", cache: "no-store", signal: controller.signal },
        );
        if (!isRequestCurrent()) return;
        if (
          !result ||
          typeof result !== "object" ||
          !Array.isArray((result as { media?: unknown }).media) ||
          (result as { media: unknown[] }).media.length >
            CREATIVE_MEDIA_PAGE_SIZE ||
          !(
            (result as { nextCursor?: unknown }).nextCursor === null ||
            typeof (result as { nextCursor?: unknown }).nextCursor === "string"
          )
        )
          throw new Error("Creative returned an invalid media page.");
        const page = result as { media: unknown[]; nextCursor: string | null };
        if (
          page.nextCursor &&
          existingRequestedCursorsRef.current.has(page.nextCursor)
        )
          throw new Error("Creative returned a repeated media cursor.");
        const pageRows = page.media
          .map((row) => safeExistingCreativeRow(row, kind))
          .filter((row): row is ExistingCreativeRow => row !== null);
        if (!isRequestCurrent()) return;
        setExistingRows((current) => {
          const rows = reset ? [] : current;
          const existingIds = new Set(rows.map((row) => row.asset.assetId));
          const uniquePageRows = pageRows.filter((row) => {
            if (existingIds.has(row.asset.assetId)) return false;
            existingIds.add(row.asset.assetId);
            return true;
          });
          return [...rows, ...uniquePageRows];
        });
        setExistingCursor(page.nextCursor);
      } catch (caught) {
        if (isRequestCurrent()) setExistingError(errorMessage(caught));
      } finally {
        if (isRequestCurrent()) setExistingLoading(false);
      }
    },
    [isCurrent, kind, workspace.id, workspace.status, workspaceKey],
  );

  const openExistingPicker = () => {
    setExistingPickerOpen(true);
    void loadExistingPage(null, true);
  };

  const closeExistingPicker = () => {
    existingRequestIdRef.current += 1;
    existingAbortRef.current?.abort();
    existingAbortRef.current = null;
    setExistingPickerOpen(false);
    setExistingLoading(false);
    setExistingError("");
  };

  useEffect(() => {
    listAbortRef.current?.abort();
    listSequenceRef.current += 1;
    writeRef.current = null;
    revisionFloorRef.current = 0;
    setReplayNeedsRead(false);
    replacementIntentRef.current = null;
    replaceTargetRef.current = null;
    uploadAbortRef.current?.abort();
    existingAbortRef.current?.abort();
    existingRequestIdRef.current += 1;
    listAbortRef.current = null;
    uploadAbortRef.current = null;
    existingAbortRef.current = null;
    existingRequestedCursorsRef.current.clear();
    mutationKeysRef.current.clear();
    setItems([]);
    setSelected([]);
    setExistingPickerOpen(false);
    setExistingRows([]);
    setExistingCursor(null);
    setExistingLoading(false);
    setExistingError("");
    setRevision(null);
    setError("");
    setMessage("");
    setConflicted(false);
    updateReplaceTarget(null);
    setReplaceCapacityBlocked(false);
    setMissingReplacementTarget(false);
    updateReplacementStage(null);
    setUploading(false);
    setSaving(false);
    if (workspace.status === "ready" && workspace.id) {
      const controller = new AbortController();
      listAbortRef.current = controller;
      void loadLibrary(workspaceKey, controller.signal);
    }
    return () => {
      writeRef.current = null;
      listSequenceRef.current += 1;
      listAbortRef.current?.abort();
      uploadAbortRef.current?.abort();
      existingAbortRef.current?.abort();
      existingRequestIdRef.current += 1;
    };
  }, [
    loadLibrary,
    updateReplacementStage,
    updateReplaceTarget,
    workspace.id,
    workspace.status,
    workspaceKey,
  ]);

  const selectFiles = (files: File[]) => {
    setError("");
    setMessage("");
    setReplaceCapacityBlocked(false);
    if (replaceTargetId && selected.length + files.length > 1) {
      setError("Choose one replacement file at a time.");
      return;
    }
    if (selected.length + files.length > MAX_SELECTED_FILES) {
      setError(
        `Choose no more than ${MAX_SELECTED_FILES} files in one selection. Remove files or select fewer first.`,
      );
      return;
    }
    const next = files.map((file): SelectedMedia => {
      const targetUsage = items.find(
        (item) => item.id === replaceTargetId,
      )?.usage;
      const replacementUsage = targetUsage as LibraryUsage | undefined;
      const usage =
        replacementUsage &&
        usagesForMime(file.type, kind).includes(replacementUsage)
          ? replacementUsage
          : usageForFile(file, kind);
      const validation = validateSelection(file, usage, kind);
      const key = `${workspaceKey}:${Date.now()}:${selectionSequenceRef.current++}`;
      return {
        key,
        file,
        usage,
        status: validation ? "failed" : "selected",
        progress: null,
        error: validation,
        retryable: false,
        asset: null,
      };
    });
    setSelected((current) => [...current, ...next]);
  };

  const selectExistingRow = (row: ExistingCreativeRow) => {
    if (saving || existingLoading) return;
    const selectedEntry = selected.find(
      (entry) => entry.asset?.assetId === row.asset.assetId,
    );
    if (selectedEntry) {
      const usage = usagesForMime(row.asset.mimeType, kind).includes(
        selectedEntry.usage,
      )
        ? selectedEntry.usage
        : row.defaultUsage;
      const validation = validateExistingUsage(row.asset, usage, kind);
      setSelected((current) =>
        updateSelection(current, selectedEntry.key, {
          asset: row.asset,
          usage,
          status: validation ? "failed" : "ready",
          error: validation,
          retryable: false,
        }),
      );
      setError("");
      setMessage(
        "Updated the selected Creative reference to its current version.",
      );
      return;
    }
    if (selected.length >= MAX_SELECTED_FILES) {
      setError(
        `Choose no more than ${MAX_SELECTED_FILES} media items in one selection. Remove items or select fewer first.`,
      );
      return;
    }
    if (replaceTargetId && selected.length > 0) {
      setError("Choose one replacement file at a time.");
      return;
    }
    if (items.some((item) => item.assetId === row.asset.assetId)) {
      setMessage("That Creative media is already selected or attached here.");
      return;
    }
    const targetUsage = items.find(
      (item) => item.id === replaceTargetId,
    )?.usage;
    const usage =
      targetUsage &&
      usagesForMime(row.asset.mimeType, kind).includes(
        targetUsage as LibraryUsage,
      )
        ? (targetUsage as LibraryUsage)
        : row.defaultUsage;
    const validation = validateExistingUsage(row.asset, usage, kind);
    const key = `${workspaceKey}:${Date.now()}:${selectionSequenceRef.current++}`;
    setSelected((current) => [
      ...current,
      {
        key,
        file: null,
        usage,
        status: validation ? "failed" : "ready",
        progress: null,
        error: validation,
        retryable: false,
        asset: row.asset,
      },
    ]);
    setError("");
    setMessage("");
  };

  const setUsage = (entry: SelectedMedia, usage: LibraryUsage) => {
    const validation = entry.file
      ? validateSelection(entry.file, usage, kind)
      : entry.asset
        ? validateExistingUsage(entry.asset, usage, kind)
        : "Creative media is unavailable for this selection.";
    setSelected((current) =>
      updateSelection(current, entry.key, {
        usage,
        status: validation ? "failed" : entry.asset ? "ready" : "selected",
        error: validation,
        retryable: false,
      }),
    );
  };

  const uploadSelected = async () => {
    if (uploading || workspace.status !== "ready" || !workspace.id) return;
    const key = workspaceKey;
    const controller = new AbortController();
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = controller;
    const apiScope: CreativeWorkspaceApi = {
      request: (path, init) =>
        apiRef.current.request(path, { ...init, signal: controller.signal }),
      signal: controller.signal,
      isCurrent: () => isCurrent(key) && !controller.signal.aborted,
    };
    setUploading(true);
    setError("");
    setMessage("");
    const work = selected.filter(
      (entry) =>
        entry.file !== null &&
        !entry.asset &&
        (entry.status !== "failed" || entry.retryable) &&
        (!entry.error || entry.retryable),
    );
    for (let index = 0; index < work.length; index += 1) {
      const entry = work[index];
      if (!entry || !isCurrent(key) || controller.signal.aborted) return;
      const file = entry.file;
      if (!file) continue;
      const context = entry.usage === "demo" ? "demo_video" : "library";
      setSelected((current) =>
        updateSelection(current, entry.key, {
          status: "uploading",
          progress: 0,
          error: "",
          retryable: false,
        }),
      );
      setMessage(
        `Uploading and checking ${file.name} (${index + 1}/${work.length})…`,
      );
      try {
        const media = await uploadCreativeMedia(
          apiScope,
          file,
          context,
          (state: CreativeUploadState) => {
            if (!isCurrent(key) || controller.signal.aborted) return;
            setSelected((current) =>
              updateSelection(current, entry.key, {
                status: state.status === "ready" ? "ready" : "uploading",
                progress: state.status === "uploading" ? state.progress : null,
              }),
            );
          },
          uploadIntentScope,
        );
        const asset = safeCreativeAsset(media, entry.usage);
        if (!asset) {
          setSelected((current) =>
            updateSelection(current, entry.key, {
              status: "failed",
              progress: null,
              retryable: false,
              error:
                kind === "photos" && isVideoMime(media.mimeType)
                  ? "Creative verified this video, but general footage must be 3 minutes or shorter. Remove it or choose a shorter clip."
                  : "Creative did not return a media version that Brand can attach.",
            }),
          );
          continue;
        }
        if (!isCurrent(key) || controller.signal.aborted) return;
        setSelected((current) =>
          updateSelection(current, entry.key, {
            status: "ready",
            progress: null,
            error: "",
            retryable: false,
            asset,
          }),
        );
      } catch (caught) {
        if (!controller.signal.aborted && isCurrent(key))
          setSelected((current) =>
            updateSelection(current, entry.key, {
              status: "failed",
              progress: null,
              retryable: true,
              error: errorMessage(caught),
            }),
          );
      }
    }
    if (isCurrent(key) && !controller.signal.aborted) {
      setUploading(false);
      setMessage(
        "Creative upload checks are complete. Review purposes before saving associations.",
      );
    }
  };

  const ownsWrite = (owner: LibraryWrite) =>
    writeRef.current === owner && isCurrent(owner.scope);

  const beginWrite = (): LibraryWrite | null => {
    if (writeRef.current || !isCurrent(workspaceKey)) return null;
    const owner = { scope: workspaceKey };
    writeRef.current = owner;
    // A read begun before this command cannot authoritatively restore its cards,
    // revision, replacement state, error or loading state after the write.
    listSequenceRef.current += 1;
    listAbortRef.current?.abort();
    setLoading(false);
    setSaving(true);
    return owner;
  };

  const finishWrite = (owner: LibraryWrite) => {
    if (!ownsWrite(owner)) return;
    writeRef.current = null;
    setSaving(false);
  };

  const runMutation = async (
    path: string,
    method: string,
    body: Record<string, unknown>,
    currentRevision: number,
  ): Promise<MediaReceipt | null> => {
    const owner = writeRef.current;
    if (!owner || !ownsWrite(owner)) return null;
    const attempt = mutationKeysRef.current.begin(
      path,
      method,
      body,
      currentRevision,
    );
    const response = await apiRef.current.request<MediaReceipt>(
      path,
      mutationRequestOptions(method, attempt.command, attempt.key),
    );
    if (!ownsWrite(owner)) return null;
    mutationKeysRef.current.complete(path, method, body, attempt.key);
    const staged = replacementStageRef.current;
    if (
      staged &&
      ["PATCH", "DELETE"].includes(method) &&
      [staged.targetId, staged.newLinkId].some((id) =>
        path.endsWith(`/${encodeURIComponent(id)}`),
      )
    )
      updateReplacementStage({ ...staged, validated: false });
    revisionFloorRef.current = Math.max(
      revisionFloorRef.current,
      response.revision,
    );
    setRevision((previous) => Math.max(previous ?? 0, response.revision));
    return response;
  };

  const attachSelected = async () => {
    if (saving || replayNeedsRead || revision === null) return;
    const ready = selected.filter(
      (entry) => entry.status === "ready" && entry.asset && !entry.error,
    );
    if (!ready.length && !(replaceTargetId && replacementStage)) return;
    const groups = new Map<LibraryUsage, SelectedMedia[]>();
    for (const entry of ready)
      groups.set(entry.usage, [...(groups.get(entry.usage) ?? []), entry]);
    const owner = beginWrite();
    if (!owner) return;
    setError("");
    setConflicted(false);
    let currentRevision = revision;
    let didReplaceAssociation = false;
    try {
      if (replaceTargetId && replacementStage) {
        if (
          !replacementStage.validated ||
          replacementStage.targetId !== replaceTargetId ||
          !items.some((item) => item.id === replacementStage.targetId)
        ) {
          throw new Error(
            "Reload the library before finishing this replacement. Both saved associations are retained until then.",
          );
        }
        const path = `/api/brand/:workspaceId/media/${encodeURIComponent(replaceTargetId)}`;
        const receipt = await runMutation(path, "DELETE", {}, currentRevision);
        if (!receipt) return;
        setItems((current) =>
          current.filter((item) => item.id !== replaceTargetId),
        );
        setSelected([]);
        updateReplacementStage(null);
        replacementIntentRef.current = null;
        updateReplaceTarget(null);
        setMessage(
          "Media association replaced. The previous file remains in Creative.",
        );
        notify("Brand media association replaced.");
        await refreshLibrary(owner);
        return;
      }
      if (replaceTargetId && ready.length !== 1) {
        setError("Choose and verify one replacement file first.");
        return;
      }
      if (replaceTargetId) {
        const target = items.find((item) => item.id === replaceTargetId);
        const signature = JSON.stringify([
          replaceTargetId,
          ready[0]?.usage,
          ready[0]?.asset?.assetId,
          ready[0]?.asset?.version,
        ]);
        const exactRetry =
          replacementIntentRef.current?.signature === signature;
        if (
          (!target && !exactRetry) ||
          (target && !exactRetry && ready[0]?.usage !== target.usage)
        ) {
          setError(
            "Replacement media must keep the saved association's purpose.",
          );
          return;
        }
      }
      for (const [usage, entries] of groups) {
        const path = "/api/brand/:workspaceId/media";
        const body = {
          usage,
          assets: entries.map((entry) => {
            if (!entry.asset)
              throw new Error(
                "A ready Creative version is required to attach media.",
              );
            return {
              assetId: entry.asset.assetId,
              expectedAssetVersion: entry.asset.version,
            };
          }),
        };
        let replacementIntent: ReplacementIntent | null = null;
        if (replaceTargetId) {
          const signature = JSON.stringify([
            replaceTargetId,
            usage,
            entries[0]?.asset?.assetId,
            entries[0]?.asset?.version,
          ]);
          replacementIntent =
            replacementIntentRef.current?.signature === signature
              ? replacementIntentRef.current
              : null;
          if (!replacementIntent) {
            const target = items.find((item) => item.id === replaceTargetId);
            if (!target)
              throw new Error(
                "Reload the library before reviewing this replacement.",
              );
            replacementIntent = {
              signature,
              attachment: { path, body },
              target: {
                id: target.id,
                assetId: target.assetId,
                assetVersion: target.assetVersion,
                usage: target.usage,
              },
            };
          }
          replacementIntentRef.current = replacementIntent;
        }
        const receipt = await runMutation(path, "POST", body, currentRevision);
        if (!receipt) return;
        currentRevision = revisionFloorRef.current;
        if (!replaceTargetId && receipt.replayed) {
          // An old receipt can outlive the links it once created. Preserve
          // unconfirmed choices and stop this batch until the list is current.
          setReplayNeedsRead(true);
          setMessage("");
          const current = await refreshLibrary(owner);
          if (!ownsWrite(owner) || !current) return;
          if (
            !entries.every((entry) =>
              current.some(
                (item) =>
                  item.assetId === entry.asset?.assetId &&
                  item.assetVersion === entry.asset?.version &&
                  item.usage === usage &&
                  item.availability === "ready",
              ),
            )
          ) {
            setMessage(
              "The current library no longer includes every reviewed file as ready. Review the remaining selection before saving again.",
            );
            return;
          }
          // A recovery read may also have removed already-saved selections
          // from later groups. Do not send those stale groups automatically.
          if ([...groups.keys()].at(-1) !== usage) {
            setMessage(
              "Earlier attachment confirmed. Review any remaining files before saving again.",
            );
            return;
          }
          setMessage("Ready media associations saved to Brand.");
          notify("Brand media saved.");
          return;
        }
        if (replaceTargetId) {
          const result = Array.isArray(receipt.result) ? receipt.result : [];
          const newLinkId = result.find(
            (entry): entry is { id: string } =>
              !!entry &&
              typeof entry === "object" &&
              "id" in entry &&
              typeof entry.id === "string",
          )?.id;
          if (!newLinkId)
            throw new Error(
              "The replacement was attached, but Brand did not return its association ID. Refresh the library to finish safely.",
            );
          const target = replacementIntent?.target;
          const asset = entries[0]?.asset;
          if (!target || !asset)
            throw new Error(
              "Reload the library before reviewing this replacement.",
            );
          const currentTarget = items.find(
            (item) => item.id === replaceTargetId,
          );
          const targetStillMatches =
            !!currentTarget &&
            currentTarget.assetId === target.assetId &&
            currentTarget.assetVersion === target.assetVersion &&
            currentTarget.usage === usage;
          updateReplacementStage({
            targetId: replaceTargetId,
            targetAssetId: target.assetId,
            targetAssetVersion: target.assetVersion,
            newLinkId,
            asset,
            usage,
            validated: !receipt.replayed && targetStillMatches,
          });
          setSelected((current) =>
            updateSelection(current, entries[0]?.key ?? "", {
              status: "attached",
            }),
          );
          if (receipt.replayed || !targetStillMatches) {
            setMessage("");
            // This receipt proves the original attachment, not current readiness.
            // A new detach needs the exact original target and ready replacement
            // to survive a fresh scoped read; a failed read leaves both intact.
            await refreshLibrary(owner);
            if (!ownsWrite(owner) || !replacementStageRef.current?.validated)
              return;
            currentRevision = revisionFloorRef.current;
          }
          const oldPath = `/api/brand/:workspaceId/media/${encodeURIComponent(replaceTargetId)}`;
          const detachReceipt = await runMutation(
            oldPath,
            "DELETE",
            {},
            currentRevision,
          );
          if (!detachReceipt) return;
          currentRevision = detachReceipt.revision;
          updateReplacementStage(null);
          replacementIntentRef.current = null;
          updateReplaceTarget(null);
          didReplaceAssociation = true;
          const entryKeys = new Set(entries.map((entry) => entry.key));
          setSelected((current) =>
            current.filter((entry) => !entryKeys.has(entry.key)),
          );
          setItems((current) =>
            current.filter((item) => item.id !== replaceTargetId),
          );
          continue;
        }
        const entryKeys = new Set(entries.map((entry) => entry.key));
        setSelected((current) =>
          current.filter((entry) => !entryKeys.has(entry.key)),
        );
      }
      setMessage(
        didReplaceAssociation
          ? "Media association replaced. The previous file remains in Creative."
          : "Ready media associations saved to Brand.",
      );
      notify(
        didReplaceAssociation
          ? "Brand media association replaced."
          : "Brand media saved.",
      );
      await refreshLibrary(owner);
    } catch (caught) {
      if (!ownsWrite(owner)) return;
      const conflict = isConflict(caught);
      setConflicted(conflict);
      setReplaceCapacityBlocked(
        !!replaceTargetId &&
          !replacementStage &&
          isCollectionCapacityConflict(caught),
      );
      setError(errorMessage(caught));
    } finally {
      finishWrite(owner);
    }
  };

  const refreshLibrary = async (owner?: LibraryWrite) => {
    if (workspace.status !== "ready" || !workspace.id) return;
    if (writeRef.current && (!owner || !ownsWrite(owner))) return;
    if (owner && !ownsWrite(owner)) return;
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    return loadLibrary(workspaceKey, controller.signal);
  };

  const reloadForRebase = async () => {
    if (saving || writeRef.current || !isCurrent(workspaceKey)) return;
    mutationKeysRef.current.clear();
    if (!replacementStageRef.current) replacementIntentRef.current = null;
    setConflicted(false);
    await refreshLibrary();
  };

  const classify = async (item: BrandMediaView, usage: LibraryUsage) => {
    if (saving || revision === null) return;
    const path = `/api/brand/:workspaceId/media/${encodeURIComponent(item.id)}`;
    const body = { linkId: item.id, usage };
    const owner = beginWrite();
    if (!owner) return;
    setError("");
    setConflicted(false);
    try {
      const receipt = await runMutation(path, "PATCH", body, revision);
      if (!receipt) return;
      setMessage(
        `Media purpose updated to ${usageLabel(usage, item.mimeType)}.`,
      );
      await refreshLibrary(owner);
    } catch (caught) {
      if (!ownsWrite(owner)) return;
      setError(errorMessage(caught));
      setConflicted(isConflict(caught));
    } finally {
      finishWrite(owner);
    }
  };

  const detach = async (item: BrandMediaView) => {
    if (saving || revision === null) return;
    const path = `/api/brand/:workspaceId/media/${encodeURIComponent(item.id)}`;
    const body = {};
    const owner = beginWrite();
    if (!owner) return;
    setError("");
    setConflicted(false);
    try {
      const receipt = await runMutation(path, "DELETE", body, revision);
      if (!receipt) return;
      setItems((current) =>
        current.filter((candidate) => candidate.id !== item.id),
      );
      setMessage("Brand association removed. The file remains in Creative.");
      notify("Brand media association removed.");
    } catch (caught) {
      if (!ownsWrite(owner)) return;
      setError(errorMessage(caught));
      setConflicted(isConflict(caught));
    } finally {
      finishWrite(owner);
    }
  };

  const detachOldForReplacement = async () => {
    if (saving || revision === null || !replaceTargetId) return;
    const targetId = replaceTargetId;
    const path = `/api/brand/:workspaceId/media/${encodeURIComponent(targetId)}`;
    const owner = beginWrite();
    if (!owner) return;
    setError("");
    setConflicted(false);
    try {
      const receipt = await runMutation(path, "DELETE", {}, revision);
      if (!receipt) return;
      // Detaching is the explicit boundary for a revised attach command.
      mutationKeysRef.current.clear();
      setItems((current) => current.filter((item) => item.id !== targetId));
      updateReplaceTarget(null);
      setReplaceCapacityBlocked(false);
      setMessage(
        "The old Brand association is detached. Its file remains in Creative; your verified replacement is still selected. Save it to attach.",
      );
      notify("Previous Brand association detached.");
    } catch (caught) {
      if (!ownsWrite(owner)) return;
      setConflicted(isConflict(caught));
      setError(errorMessage(caught));
    } finally {
      finishWrite(owner);
    }
  };

  const stopReplacementReview = () => {
    if (!isCurrent(workspaceKey) || writeRef.current || uploading) return;
    // The next ordinary save is a new decision at the current revision.
    // Retire only this attachment, never another association's retry.
    const attachment = replacementIntentRef.current?.attachment;
    if (attachment)
      mutationKeysRef.current.complete(
        attachment.path,
        "POST",
        attachment.body,
      );
    replacementIntentRef.current = null;
    replaceTargetRef.current = null;
    updateReplaceTarget(null);
    setMissingReplacementTarget(false);
    setReplaceCapacityBlocked(false);
    setSelected([]);
    setConflicted(false);
    setError("");
    setMessage(
      "Local replacement review closed. Any earlier attachment was not undone; review the saved library before another change. Verified files remain in Creative.",
    );
  };
  const removeSelection = (key: string) => {
    if (
      missingReplacementTarget &&
      !replacementStage &&
      selected.every((item) => item.key === key)
    ) {
      stopReplacementReview();
      return;
    }
    setSelected((current) => current.filter((item) => item.key !== key));
  };

  const uploadAccept =
    kind === "demo"
      ? "video/mp4,video/quicktime"
      : "image/jpeg,image/png,image/webp,video/mp4,video/quicktime";
  const readyCount = selected.filter(
    (entry) => entry.status === "ready" || entry.status === "attached",
  ).length;
  const attachedReplacementCount = selected.filter(
    (entry) => entry.status === "attached",
  ).length;
  const allFilesSelectedCount = selected.length;
  const attachmentUnconfirmed =
    replayNeedsRead ||
    (!!replaceTargetId && !replacementStage && !!replacementIntentRef.current);

  return (
    <section className="surface section-space">
      <div className="split-heading">
        <div>
          <h2 className="label">
            {kind === "demo" ? "Demo videos" : "Photos and videos"}
          </h2>
          <p>
            Upload files and assign each a purpose. Guido does not sort media
            automatically. Brand associations stay linked to private Creative
            media.
          </p>
        </div>
        <Button
          disabled={loading || saving || workspace.status !== "ready"}
          onClick={() => void refreshLibrary()}
        >
          Refresh library
        </Button>
      </div>

      {workspace.status !== "ready" || !workspace.id ? (
        <p role="status">
          Choose an available workspace to manage Brand media.
        </p>
      ) : (
        <>
          <div className="surface field-list">
            <label>
              {kind === "demo"
                ? "Choose demo videos"
                : "Choose photos or videos"}
              <input
                type="file"
                accept={uploadAccept}
                multiple
                disabled={
                  uploading ||
                  saving ||
                  allFilesSelectedCount >= MAX_SELECTED_FILES
                }
                onChange={(event) => {
                  const files = Array.from(event.currentTarget.files ?? []);
                  event.currentTarget.value = "";
                  if (files.length) selectFiles(files);
                }}
              />
            </label>
            <p className="field-note">
              Select up to 20 files at a time. Photos use JPG, PNG, or WebP up
              to 10 MiB. General video uses MP4 or MOV up to 50 MiB and 3
              minutes. Demo video uses MP4 or MOV up to 100 MiB and 30 seconds.
              Creative verifies the actual file before Brand can attach it.
            </p>
            {!existingPickerOpen ? (
              <Button
                disabled={
                  uploading || saving || selected.length >= MAX_SELECTED_FILES
                }
                onClick={openExistingPicker}
              >
                Browse existing Creative media
              </Button>
            ) : (
              <section
                className="surface field-list"
                aria-label="Existing Creative media"
              >
                <div className="split-heading">
                  <h3>Existing Creative media</h3>
                  <div className="inline">
                    <Button
                      disabled={existingLoading}
                      onClick={() => void loadExistingPage(null, true)}
                    >
                      Refresh ready media
                    </Button>
                    <Button onClick={closeExistingPicker}>
                      Close existing media picker
                    </Button>
                  </div>
                </div>
                <p>
                  Select a ready item already in this workspace. Selecting it
                  does not upload or reserve storage again.
                </p>
                {existingLoading && (
                  <p role="status">Loading ready Creative media…</p>
                )}
                {existingError && (
                  <div>
                    <p role="alert">{existingError}</p>
                    <Button
                      disabled={existingLoading}
                      onClick={() =>
                        void loadExistingPage(
                          existingCursor,
                          existingCursor === null,
                        )
                      }
                    >
                      Retry existing media list
                    </Button>
                  </div>
                )}
                {!existingLoading &&
                  !existingError &&
                  existingRows.length === 0 &&
                  existingCursor === null && (
                    <p role="status">
                      No ready Creative media can be attached to this Brand
                      library.
                    </p>
                  )}
                {!existingLoading &&
                  !existingError &&
                  existingRows.length === 0 &&
                  existingCursor !== null && (
                    <p role="status">
                      No eligible items on this page. Continue to the next page
                      to find other ready media.
                    </p>
                  )}
                {existingRows.map((row) => {
                  const alreadySelected = selected.some(
                    (entry) => entry.asset?.assetId === row.asset.assetId,
                  );
                  const alreadyAttached = items.some(
                    (item) => item.assetId === row.asset.assetId,
                  );
                  return (
                    <article
                      className="surface field-list"
                      key={`${row.asset.assetId}:${row.asset.version}`}
                    >
                      <div>
                        <strong>{row.asset.assetId}</strong>
                        <p>
                          Version {row.asset.version} · {row.asset.mimeType} ·{" "}
                          {(row.asset.measuredBytes / (1024 * 1024)).toFixed(1)}{" "}
                          MiB
                          {row.asset.durationSeconds === null
                            ? ""
                            : ` · ${row.asset.durationSeconds.toFixed(1)} s`}
                        </p>
                      </div>
                      <Button
                        disabled={
                          saving ||
                          selected.length >= MAX_SELECTED_FILES ||
                          (replaceTargetId !== null && selected.length > 0) ||
                          alreadyAttached
                        }
                        onClick={() => selectExistingRow(row)}
                      >
                        {alreadyAttached
                          ? "Already attached"
                          : alreadySelected
                            ? `Refresh selected asset to version ${row.asset.version}`
                            : `Select ${row.asset.assetId} version ${row.asset.version}`}
                      </Button>
                    </article>
                  );
                })}
                {existingCursor !== null && (
                  <Button
                    disabled={existingLoading || !!existingError}
                    onClick={() => void loadExistingPage(existingCursor, false)}
                  >
                    Load more existing media
                  </Button>
                )}
              </section>
            )}
            {selected.length > 0 && (
              <p role="status">
                {selected.length} selected · {readyCount} ready in Creative.
                {attachedReplacementCount > 0
                  ? replacementStage?.validated
                    ? " Replacement attached. The previous Brand association is retained until you finish."
                    : " Earlier replacement attachment confirmed. Check the current associations before finishing."
                  : replayNeedsRead
                    ? " Earlier attachment confirmed. Refresh the library to check which files are still saved."
                    : attachmentUnconfirmed
                      ? " The earlier attachment outcome is unconfirmed. Refresh alone does not confirm the command."
                      : " Not yet attached to Brand."}
              </p>
            )}
            {selected.map((entry) => {
              const mimeType = entry.asset?.mimeType ?? entry.file?.type ?? "";
              const options = usagesForMime(mimeType, kind);
              return (
                <article className="surface field-list" key={entry.key}>
                  <div className="split-heading">
                    <div>
                      <strong>
                        {entry.file?.name ?? entry.asset?.assetId}
                      </strong>
                      <p>
                        {entry.status === "ready"
                          ? replayNeedsRead
                            ? "Ready in Creative · current associations unverified"
                            : attachmentUnconfirmed
                              ? "Ready in Creative · attachment outcome unconfirmed"
                              : "Ready in Creative · not attached"
                          : entry.status === "attached"
                            ? replacementStage?.validated
                              ? "Replacement attached · old association retained"
                              : "Replacement receipt recovered · current associations unverified"
                            : entry.status === "uploading"
                              ? `Uploading ${entry.progress === null ? "" : `${Math.round(entry.progress * 100)}%`}`
                              : entry.status === "failed"
                                ? "Needs attention"
                                : "Selected · not uploaded"}
                      </p>
                    </div>
                    <Button
                      disabled={
                        uploading || saving || entry.status === "attached"
                      }
                      onClick={() => removeSelection(entry.key)}
                    >
                      Remove selection
                    </Button>
                  </div>
                  <label>
                    Media purpose
                    <select
                      value={entry.usage}
                      disabled={
                        uploading ||
                        saving ||
                        entry.status === "uploading" ||
                        !!replaceTargetId
                      }
                      onChange={(event) =>
                        setUsage(entry, event.target.value as LibraryUsage)
                      }
                    >
                      {options.map((usage) => (
                        <option key={usage} value={usage}>
                          {usageLabel(usage, mimeType)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {entry.error && <p role="alert">{entry.error}</p>}
                </article>
              );
            })}
            {missingReplacementTarget &&
              replaceTargetId &&
              !replacementStage && (
                <div className="field-note">
                  <p>
                    The original replacement target is no longer saved here.
                    Stopping this review clears the local selection and leaves
                    any saved associations and Creative files intact. It does
                    not cancel or undo an earlier attachment request.
                  </p>
                  <Button
                    disabled={saving || uploading || loading}
                    onClick={stopReplacementReview}
                  >
                    Stop replacement review
                  </Button>
                </div>
              )}
            {replaceTargetId && replaceCapacityBlocked && !replacementStage && (
              <div className="field-note">
                <p>
                  This media collection has no free association slot. You can
                  detach the current Brand link while keeping the verified
                  replacement selected. The previous file stays in Creative;
                  save the selected replacement afterward.
                </p>
                <Button
                  disabled={
                    saving ||
                    selected.length !== 1 ||
                    selected[0]?.status !== "ready" ||
                    !selected[0]?.asset
                  }
                  onClick={() => void detachOldForReplacement()}
                >
                  Detach old association and keep replacement
                </Button>
              </div>
            )}
            <div className="inline">
              <Button
                disabled={
                  uploading ||
                  saving ||
                  !selected.some(
                    (entry) =>
                      !entry.asset &&
                      (entry.status !== "failed" || entry.retryable) &&
                      (!entry.error || entry.retryable),
                  )
                }
                onClick={() => void uploadSelected()}
              >
                {uploading
                  ? "Uploading and verifying…"
                  : "Upload and verify selected files"}
              </Button>
              <Button
                className="dark"
                disabled={
                  saving ||
                  revision === null ||
                  replayNeedsRead ||
                  readyCount === 0 ||
                  (replacementStage !== null && !replacementStage.validated) ||
                  (!!replaceTargetId &&
                    (selected.length !== 1 || readyCount !== 1))
                }
                onClick={() => void attachSelected()}
              >
                {saving
                  ? "Saving associations…"
                  : replaceTargetId && replacementStage
                    ? "Finish replacing association"
                    : replaceTargetId
                      ? "Replace selected association"
                      : `Save ${readyCount || "ready"} Brand association${readyCount === 1 ? "" : "s"}`}
              </Button>
            </div>
          </div>

          {loading && <p role="status">Loading saved Brand media…</p>}
          {message && <p role="status">{message}</p>}
          {error && <p role="alert">{error}</p>}
          {conflicted && (
            <div className="field-note">
              Reloading updates the Brand revision. Your selected files and
              verified Creative assets stay here; retry with the current
              revision.
              <Button
                disabled={loading || saving}
                onClick={() => void reloadForRebase()}
              >
                Reload current library
              </Button>
            </div>
          )}
          {!loading && !error && items.length === 0 && (
            <p>No media associations saved in this Brand library yet.</p>
          )}
          <div className="media-grid">
            {items.map((item) => {
              const usage = item.usage as LibraryUsage;
              const options = item.mimeType
                ? usagesForMime(item.mimeType, kind)
                : [];
              const canPreview =
                item.availability === "ready" && !!item.previewUrl;
              return (
                <article className="surface field-list" key={item.id}>
                  {canPreview && item.mimeType?.startsWith("image/") && (
                    <Image
                      src={item.previewUrl ?? ""}
                      alt={usageLabel(usage)}
                      width={640}
                      height={480}
                      unoptimized
                    />
                  )}
                  {canPreview && item.mimeType?.startsWith("video/") && (
                    <video
                      src={item.previewUrl ?? undefined}
                      controls
                      preload="metadata"
                    >
                      <track kind="captions" label="Captions not supplied" />
                    </video>
                  )}
                  <div className="split-heading">
                    <div>
                      <strong>{usageLabel(usage, item.mimeType)}</strong>
                      <p>{statusForSavedMedia(item)}</p>
                      {item.mimeType && <small>{item.mimeType}</small>}
                      {item.measuredBytes !== null && (
                        <small>{` · ${(item.measuredBytes / (1024 * 1024)).toFixed(1)} MiB`}</small>
                      )}
                      {item.durationSeconds !== null && (
                        <small>{` · ${item.durationSeconds.toFixed(1)} s`}</small>
                      )}
                    </div>
                    {canPreview ? (
                      <span className="field-note">Private preview</span>
                    ) : (
                      <span className="field-note">Preview unavailable</span>
                    )}
                  </div>
                  <label>
                    Media purpose
                    <select
                      value={usage}
                      disabled={saving || !options.includes(usage)}
                      onChange={(event) =>
                        void classify(item, event.target.value as LibraryUsage)
                      }
                    >
                      {options.map((option) => (
                        <option key={option} value={option}>
                          {usageLabel(option, item.mimeType)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="inline">
                    {canPreview && (
                      <a
                        href={item.previewUrl ?? undefined}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open private preview
                      </a>
                    )}
                    <Button
                      disabled={saving || replaceTargetId === item.id}
                      onClick={() => void detach(item)}
                    >
                      Detach from Brand
                    </Button>
                    <Button
                      disabled={saving || selected.length > 0}
                      onClick={() => {
                        replacementIntentRef.current = null;
                        setMissingReplacementTarget(false);
                        updateReplaceTarget(
                          replaceTargetRef.current === item.id ? null : item.id,
                        );
                        setReplaceCapacityBlocked(false);
                        updateReplacementStage(null);
                        setError("");
                        setMessage(
                          replaceTargetId === item.id
                            ? "Replacement cancelled."
                            : `Choose one replacement file for ${usageLabel(item.usage as LibraryUsage, item.mimeType)}. The existing association will stay until the replacement is attached.`,
                        );
                      }}
                    >
                      {replaceTargetId === item.id
                        ? "Cancel replacement"
                        : "Replace association"}
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
