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
  file: File;
  usage: LibraryUsage;
  status: SelectionStatus;
  progress: number | null;
  error: string;
  retryable: boolean;
  asset: UploadAsset | null;
};
type MediaReceipt = { revision: number; result: unknown; replayed: boolean };
type ReplacementStage = { targetId: string; newLinkId: string };

const MAX_SELECTED_FILES = 20;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_GENERAL_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_DEMO_BYTES = 100 * 1024 * 1024;
const MAX_GENERAL_VIDEO_SECONDS = 180;
const MAX_MEDIA_PAGES = 5;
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
  const uploadAbortRef = useRef<AbortController | null>(null);
  const replacementStageRef = useRef<ReplacementStage | null>(null);
  const [items, setItems] = useState<BrandMediaView[]>([]);
  const [selected, setSelected] = useState<SelectedMedia[]>([]);
  const [revision, setRevision] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [conflicted, setConflicted] = useState(false);
  const [replaceTargetId, setReplaceTargetId] = useState<string | null>(null);
  const [replaceCapacityBlocked, setReplaceCapacityBlocked] = useState(false);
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
    (key: string) => workspaceKeyRef.current === key,
    [],
  );

  const loadLibrary = useCallback(
    async (key: string, signal: AbortSignal) => {
      if (workspace.status !== "ready" || !workspace.id) return;
      setLoading(true);
      setError("");
      try {
        const profile = await apiRef.current.request<{ revision: number }>(
          "/api/brand/:workspaceId/profile",
          { method: "GET", cache: "no-store", signal },
        );
        const loaded: BrandMediaView[] = [];
        let cursor: string | null = null;
        let complete = false;
        for (let page = 0; page < MAX_MEDIA_PAGES; page += 1) {
          const query = new URLSearchParams({
            productId: "null",
            limit: "50",
          });
          if (kind === "demo") query.set("usage", "demo");
          if (cursor) query.set("cursor", cursor);
          const result: unknown = await apiRef.current.request(
            `/api/brand/:workspaceId/media?${query.toString()}`,
            { method: "GET", cache: "no-store", signal },
          );
          if (!safeMediaPage(result) || result.items.length > 50)
            throw new Error("Brand returned an invalid media page.");
          const pageItems = result.items as BrandMediaView[];
          if (!pageItems.every(safeMediaItem))
            throw new Error(
              "Brand returned media outside this workspace library.",
            );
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
        if (!isCurrent(key) || signal.aborted) return;
        const activeReplacement = replacementStageRef.current;
        if (activeReplacement) {
          const replacementExists = loaded.some(
            (item) => item.id === activeReplacement.newLinkId,
          );
          const previousExists = loaded.some(
            (item) => item.id === activeReplacement.targetId,
          );
          if (replacementExists && !previousExists) {
            updateReplacementStage(null);
            setReplaceTargetId(null);
            setReplaceCapacityBlocked(false);
            setSelected([]);
            setMessage(
              "The old Brand association is already detached. The replacement is attached and remains in this library.",
            );
          } else if (!replacementExists) {
            updateReplacementStage(null);
            if (!previousExists) setReplaceTargetId(null);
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
        setRevision(profile.revision);
        setSelected((current) =>
          current.filter(
            (entry) =>
              entry.status === "attached" ||
              !entry.asset ||
              !loaded.some(
                (item) =>
                  item.assetId === entry.asset?.assetId &&
                  item.usage === entry.usage,
              ),
          ),
        );
      } catch (caught) {
        if (!signal.aborted && isCurrent(key)) setError(errorMessage(caught));
      } finally {
        if (isCurrent(key)) setLoading(false);
      }
    },
    [isCurrent, kind, updateReplacementStage, workspace.id, workspace.status],
  );

  useEffect(() => {
    listAbortRef.current?.abort();
    uploadAbortRef.current?.abort();
    listAbortRef.current = null;
    uploadAbortRef.current = null;
    mutationKeysRef.current.clear();
    setItems([]);
    setSelected([]);
    setRevision(null);
    setError("");
    setMessage("");
    setConflicted(false);
    setReplaceTargetId(null);
    setReplaceCapacityBlocked(false);
    updateReplacementStage(null);
    setUploading(false);
    setSaving(false);
    if (workspace.status === "ready" && workspace.id) {
      const controller = new AbortController();
      listAbortRef.current = controller;
      void loadLibrary(workspaceKey, controller.signal);
    }
    return () => {
      listAbortRef.current?.abort();
      uploadAbortRef.current?.abort();
    };
  }, [
    loadLibrary,
    updateReplacementStage,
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

  const setUsage = (entry: SelectedMedia, usage: LibraryUsage) => {
    const validation = validateSelection(entry.file, usage, kind);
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
        !entry.asset &&
        (entry.status !== "failed" || entry.retryable) &&
        (!entry.error || entry.retryable),
    );
    for (let index = 0; index < work.length; index += 1) {
      const entry = work[index];
      if (!entry || !isCurrent(key) || controller.signal.aborted) return;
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
        `Uploading and checking ${entry.file.name} (${index + 1}/${work.length})…`,
      );
      try {
        const media = await uploadCreativeMedia(
          apiScope,
          entry.file,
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

  const runMutation = async (
    path: string,
    method: string,
    body: Record<string, unknown>,
    currentRevision: number,
  ): Promise<MediaReceipt | null> => {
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
    if (!isCurrent(workspaceKey)) return null;
    mutationKeysRef.current.complete(path, method, body);
    setRevision((previous) => Math.max(previous ?? 0, response.revision));
    return response;
  };

  const attachSelected = async () => {
    if (saving || revision === null) return;
    const ready = selected.filter(
      (entry) => entry.status === "ready" && entry.asset && !entry.error,
    );
    if (!ready.length && !(replaceTargetId && replacementStage)) return;
    const groups = new Map<LibraryUsage, SelectedMedia[]>();
    for (const entry of ready)
      groups.set(entry.usage, [...(groups.get(entry.usage) ?? []), entry]);
    setSaving(true);
    setError("");
    setConflicted(false);
    let currentRevision = revision;
    let didReplaceAssociation = false;
    try {
      if (replaceTargetId && replacementStage) {
        if (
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
        setReplaceTargetId(null);
        setMessage(
          "Media association replaced. The previous file remains in Creative.",
        );
        notify("Brand media association replaced.");
        await refreshLibrary();
        return;
      }
      if (replaceTargetId && ready.length !== 1) {
        setError("Choose and verify one replacement file first.");
        return;
      }
      if (replaceTargetId) {
        const target = items.find((item) => item.id === replaceTargetId);
        if (!target || ready[0]?.usage !== target.usage) {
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
        const receipt = await runMutation(path, "POST", body, currentRevision);
        if (!receipt) return;
        currentRevision = receipt.revision;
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
          updateReplacementStage({ targetId: replaceTargetId, newLinkId });
          setSelected((current) =>
            updateSelection(current, entries[0]?.key ?? "", {
              status: "attached",
            }),
          );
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
          setReplaceTargetId(null);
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
      await refreshLibrary();
    } catch (caught) {
      const conflict = isConflict(caught);
      setConflicted(conflict);
      setReplaceCapacityBlocked(
        !!replaceTargetId &&
          !replacementStage &&
          isCollectionCapacityConflict(caught),
      );
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  const refreshLibrary = async () => {
    if (workspace.status !== "ready" || !workspace.id) return;
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    await loadLibrary(workspaceKey, controller.signal);
  };

  const reloadForRebase = async () => {
    if (saving) return;
    mutationKeysRef.current.clear();
    setConflicted(false);
    await refreshLibrary();
  };

  const classify = async (item: BrandMediaView, usage: LibraryUsage) => {
    if (saving || revision === null) return;
    const path = `/api/brand/:workspaceId/media/${encodeURIComponent(item.id)}`;
    const body = { linkId: item.id, usage };
    setSaving(true);
    setError("");
    setConflicted(false);
    try {
      await runMutation(path, "PATCH", body, revision);
      setMessage(
        `Media purpose updated to ${usageLabel(usage, item.mimeType)}.`,
      );
      await refreshLibrary();
    } catch (caught) {
      setError(errorMessage(caught));
      setConflicted(isConflict(caught));
    } finally {
      setSaving(false);
    }
  };

  const detach = async (item: BrandMediaView) => {
    if (saving || revision === null) return;
    const path = `/api/brand/:workspaceId/media/${encodeURIComponent(item.id)}`;
    const body = {};
    setSaving(true);
    setError("");
    setConflicted(false);
    try {
      await runMutation(path, "DELETE", body, revision);
      setItems((current) =>
        current.filter((candidate) => candidate.id !== item.id),
      );
      setMessage("Brand association removed. The file remains in Creative.");
      notify("Brand media association removed.");
    } catch (caught) {
      setError(errorMessage(caught));
      setConflicted(isConflict(caught));
    } finally {
      setSaving(false);
    }
  };

  const detachOldForReplacement = async () => {
    if (saving || revision === null || !replaceTargetId) return;
    const targetId = replaceTargetId;
    const path = `/api/brand/:workspaceId/media/${encodeURIComponent(targetId)}`;
    setSaving(true);
    setError("");
    setConflicted(false);
    try {
      const receipt = await runMutation(path, "DELETE", {}, revision);
      if (!receipt) return;
      // Detaching is the explicit boundary for a revised attach command.
      mutationKeysRef.current.clear();
      setItems((current) => current.filter((item) => item.id !== targetId));
      setReplaceTargetId(null);
      setReplaceCapacityBlocked(false);
      setMessage(
        "The old Brand association is detached. Its file remains in Creative; your verified replacement is still selected. Save it to attach.",
      );
      notify("Previous Brand association detached.");
    } catch (caught) {
      setConflicted(isConflict(caught));
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  const removeSelection = (key: string) =>
    setSelected((current) => current.filter((item) => item.key !== key));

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

  return (
    <section className="surface section-space">
      <div className="split-heading">
        <div>
          <h2 className="label">
            {kind === "demo" ? "Demo videos" : "Photos and videos"}
          </h2>
          <p>
            Upload files and assign each a purpose. Relay does not sort media
            automatically. Brand associations stay linked to private Creative
            media.
          </p>
        </div>
        <Button
          disabled={loading || workspace.status !== "ready"}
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
            {selected.length > 0 && (
              <p role="status">
                {selected.length} selected · {readyCount} ready in Creative.
                {attachedReplacementCount > 0
                  ? " Replacement attached; previous Brand association is retained until you finish."
                  : " Not yet attached to Brand."}
              </p>
            )}
            {selected.map((entry) => {
              const options = usagesForMime(entry.file.type, kind);
              return (
                <article className="surface field-list" key={entry.key}>
                  <div className="split-heading">
                    <div>
                      <strong>{entry.file.name}</strong>
                      <p>
                        {entry.status === "ready"
                          ? "Ready in Creative · not attached"
                          : entry.status === "attached"
                            ? "Replacement attached · old association retained"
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
                          {usageLabel(usage, entry.file.type)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {entry.error && <p role="alert">{entry.error}</p>}
                </article>
              );
            })}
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
                  readyCount === 0 ||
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
                        setReplaceTargetId((current) =>
                          current === item.id ? null : item.id,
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
