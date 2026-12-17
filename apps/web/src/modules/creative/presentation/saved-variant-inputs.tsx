"use client";

import { useAuth } from "@clerk/nextjs";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { z } from "zod";
import { formats } from "@/components/fastlane/data";
import { Button } from "@/components/fastlane/ui";
import { ApiError } from "@/lib/client/api-fetch";
import {
  type CreativeWorkspaceApi,
  useWorkspace,
  workspaceScopeKey,
} from "../client/workspace-client";
import { type CreateVariant, createVariantSchema } from "../domain/contracts";
import { draftMediaType } from "../domain/format-input";
import {
  hasExactSlideSelection,
  slideCompositionSchema,
} from "../domain/slideshow-draft";
import {
  type StaticTextComposition,
  staticTextCompositionSchema,
  staticTextInputSchema,
} from "../domain/static-text-draft";
import {
  creationReceiptSchema,
  type VariantCreationReceipt,
} from "../domain/variant-creation";
import {
  type DraftWritingLanguage,
  optionLanguage,
  type WritingLanguage,
  writingLanguageSchema,
} from "../domain/writing-language";
import { ExactSourcePreview as SavedSource } from "./exact-source-preview";
import { childRequestHash } from "./saved-child-command";
import { useSlideRecovery } from "./slide-refresh-recovery";
import {
  type SlideDraft,
  SlideshowDraftEditor,
  slideDraftProblem,
  slideRequestProblem,
  useSlideDiscovery,
} from "./slideshow-draft-editor";
import {
  StaticTextEditor,
  StaticTextSupport,
  staticTextProblem,
  useStaticTextDiscovery,
} from "./static-text-editor";

const base = "/api/workspaces/:workspaceId/creative";
const reference = z.strictObject({
  assetId: z.uuid(),
  version: z.number().int().positive(),
});
const savedInput = z.strictObject({
  formatKey: z.string(),
  modeKey: z.string(),
  prompt: z.string().max(10_000).optional(),
  slideComposition: slideCompositionSchema.optional(),
  staticTextComposition: staticTextCompositionSchema.optional(),
  options: z
    .strictObject({
      aspectRatio: z.enum(["9:16", "1:1", "16:9"]).optional(),
      durationSeconds: z
        .union([z.literal(15), z.literal(30), z.literal(60)])
        .optional(),
      language: writingLanguageSchema.optional(),
      captionStyle: z
        .enum(["Classic", "Outline", "Yellow Pop", "Off"])
        .optional(),
      mentionBrand: z.boolean().optional(),
      seed: z.number().int().min(0).max(2_147_483_647).optional(),
    })
    .optional(),
  media: z.array(reference).max(10).optional(),
  sets: z
    .array(
      z.strictObject({
        setId: z.uuid(),
        version: z.number().int().positive(),
        members: z.array(reference).min(1).max(100),
      }),
    )
    .max(10)
    .optional(),
});
type Input = z.infer<typeof savedInput>;
type SavedCreative = {
  id: string;
  title: string;
  formatKey: string;
  modeKey: string;
  archivedAt?: string | null;
};
type SavedVariant = {
  id: string;
  parentVariantId?: string | null;
  creativeId: string;
  lifecycle: string;
  draftInput: Record<string, unknown>;
  writingLanguage?: DraftWritingLanguage;
  creationReceipt?: VariantCreationReceipt;
  script: { language: string; body: Record<string, unknown> } | null;
};
type ListedInput = {
  draftInput?: Record<string, unknown>;
  input?: Record<string, unknown>;
};
type ListedVariant = Omit<SavedVariant, "draftInput"> & ListedInput;

// The mounted API sends input. Older clients exposed the same content as draftInput.
export function normalizeListedVariant<T extends ListedInput>(row: T) {
  return { ...row, draftInput: row.draftInput ?? row.input ?? {} };
}

type Parsed = {
  input: Input;
  script?: string;
  language?: WritingLanguage;
};

/** Only the original catalog shell and exact supported saved fields can be resumed. */
export function parseSavedVariantInput(
  creative: SavedCreative,
  variant: SavedVariant,
): Parsed | null {
  const parsed = savedInput.safeParse(variant.draftInput);
  if (
    !parsed.success ||
    creative.formatKey === "custom" ||
    variant.creativeId !== creative.id
  )
    return null;
  const input = parsed.data;
  if (
    input.prompt === undefined &&
    !input.slideComposition &&
    !input.staticTextComposition
  )
    return null;
  if (
    input.staticTextComposition &&
    (!staticTextInputSchema.safeParse(variant.draftInput).success ||
      variant.script)
  )
    return null;
  if (
    input.slideComposition &&
    (input.formatKey !== "slideshow" ||
      input.modeKey !== "slideshow" ||
      !hasExactSlideSelection(input.slideComposition, input))
  )
    return null;
  if (
    !formats.some(
      (format) => format.slug.split("?")[0] === creative.formatKey,
    ) ||
    input.formatKey !== creative.formatKey ||
    input.modeKey !== creative.modeKey
  )
    return null;
  const mode =
    creative.formatKey === "ai"
      ? ["ai:image", "ai:video"]
      : [
          creative.formatKey === "slideshow"
            ? "slideshow"
            : creative.formatKey === "wall-of-text"
              ? "image"
              : "video",
        ];
  if (!mode.includes(input.modeKey)) return null;
  const options = Object.keys(input.options ?? {});
  if (
    options.some((key) =>
      input.modeKey === "ai:image"
        ? !["aspectRatio", "seed"].includes(key)
        : (["aspectRatio", "seed"].includes(key) &&
            input.modeKey !== "ai:video") ||
          (key === "durationSeconds" && input.modeKey === "slideshow"),
    )
  )
    return null;
  const refs = [
    ...(input.media ?? []),
    ...(input.sets ?? []).flatMap((set) => set.members),
  ];
  if (
    new Set(refs.map((ref) => ref.assetId.toLowerCase())).size !==
      refs.length ||
    new Set((input.sets ?? []).map((set) => set.setId.toLowerCase())).size !==
      (input.sets ?? []).length
  )
    return null;
  if (!variant.script) return { input };
  const language = writingLanguageSchema.safeParse(variant.script.language);
  if (
    !language.success ||
    Object.keys(variant.script.body).some((key) => key !== "text") ||
    typeof variant.script.body.text !== "string" ||
    variant.script.body.text.length > 10_000
  )
    return null;
  return { input, script: variant.script.body.text, language: language.data };
}

/** A missing language inherits the workspace default. Conflicting old fields
 * need an explicit choice before creating a new child. */
function revisionLanguage(
  parsed: Parsed | null,
  recorded?: DraftWritingLanguage,
) {
  if (!parsed || parsed.input.modeKey === "ai:image") return parsed?.language;
  const languages = new Set(
    [
      parsed.language,
      parsed.input.options?.language,
      recorded?.language,
    ].filter((item): item is WritingLanguage => item !== undefined),
  );
  if (languages.size > 1) return null;
  return languages.values().next().value;
}

type ResumeDraft = {
  defaultRejected?: boolean;
  reconstruction?: VariantCreationReceipt;
  separateCopy?: boolean;
  language: WritingLanguage | undefined | null;
  editing: boolean;
  prompt: string;
  script: string;
  options: Record<string, unknown> | undefined;
  slideDraft?: SlideDraft;
  staticText?: StaticTextComposition;
};
type ChildWrite = {
  command: CreateVariant;
  receipt: VariantCreationReceipt;
  creativeId: string;
  parentId: string;
  identity: string;
  submitted: Parsed;
  resetDraft: ResumeDraft;
  pending: boolean;
  reconstructed?: boolean;
  readAfter: number;
  message?: string;
  childId?: string;
  readback?: {
    ticket: number;
    candidates: Array<{ id: string; ordinal: number }>;
    markerFrame?: MarkerFrame;
  };
};
type MissingReceipt = {
  creativeId: string;
  childId: string;
  parentId: string;
  requestHash: string;
};
function stableInput(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableInput).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableInput(item)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
function matchesSubmitted(row: SavedVariant, write: ChildWrite) {
  return (
    row.parentVariantId === write.parentId &&
    stableInput(row.draftInput) === stableInput(write.submitted.input) &&
    (!write.submitted.language ||
      (row.writingLanguage?.language ??
        row.script?.language ??
        optionLanguage(row.draftInput)) === write.submitted.language) &&
    (row.script?.body.text ?? "") === (write.submitted.script?.trim() ?? "") &&
    (!write.submitted.script?.trim() ||
      row.script?.language === write.submitted.language)
  );
}

type MarkerFrame = {
  creativeId: string;
  parentId: string;
  raw: string | null;
  readAfter: number;
};
type MarkerReview = { ticket: number; frame: MarkerFrame };
type Recovery = VariantCreationReceipt & {
  creativeId: string;
  parentId: string;
};
const recoverySchema = creationReceiptSchema.extend({
  creativeId: z.string().min(1).max(200),
  parentId: z.uuid(),
});
/** One workspace/session owns receipts and drafts even when its drawer closes. */
export class SavedVariantSession {
  private active = true;
  readonly recoveries = new Map<string, Recovery>();
  readonly invalidMarkers = new Set<string>();
  private markerFrames = new Map<string, MarkerFrame>();
  readonly markerReviews = new Map<string, MarkerReview>();
  readonly resolved = new Map<string, Recovery & { ticket: number }>();
  private storageError = "";
  private unreadable = new Set<string>();
  recoveryWarning(key: string) {
    return this.unreadable.has(key)
      ? "Reload recovery is unavailable. Keep this page open to retry the exact save."
      : this.storageError;
  }
  private checked = new Set<string>();
  constructor(readonly scope?: { workspaceId: string; actorId: string }) {}
  activate() {
    this.active = true;
  }
  retire() {
    this.active = false;
  }
  private storageKey(creativeId: string, parentId: string) {
    return `creative.saved-child.v1:${JSON.stringify([this.scope?.workspaceId, this.scope?.actorId, creativeId, parentId])}`;
  }
  readMarker(creativeId: string, parentId: string, force = false) {
    const key = JSON.stringify([creativeId, parentId]);
    if (!this.active || !this.scope || (!force && this.checked.has(key)))
      return;
    this.checked.add(key);
    try {
      const raw = sessionStorage.getItem(this.storageKey(creativeId, parentId));
      const previous = this.markerFrames.get(key);
      const recovered = this.unreadable.delete(key);
      if (
        !this.markerFrames.has(key) ||
        this.markerFrames.get(key)?.raw !== raw
      ) {
        this.markerFrames.set(key, {
          creativeId,
          parentId,
          raw,
          readAfter: this.reads,
        });
        this.markerReviews.delete(key);
      }
      if (raw === null) {
        // A fresh read can retire a previous browser receipt. Keep an active
        // in-memory write when its own storage update failed.
        const removed =
          previous?.raw != null &&
          !this.writes.has(key) &&
          this.recoveries.delete(key);
        if (this.invalidMarkers.delete(key) || removed || recovered)
          this.publish();
        return;
      }
      let decoded: unknown;
      try {
        decoded = JSON.parse(raw);
      } catch {
        this.invalidMarkers.add(key);
        this.publish();
        return;
      }
      const parsed = recoverySchema.safeParse(decoded);
      if (
        !parsed.success ||
        parsed.data.creativeId !== creativeId ||
        parsed.data.parentId !== parentId
      ) {
        this.invalidMarkers.add(key);
        this.publish();
        return;
      }
      this.invalidMarkers.delete(key);
      this.recoveries.set(key, parsed.data);
      this.publish();
    } catch {
      this.unreadable.add(key);
      this.publish();
    }
  }
  markerStored(key: string) {
    return this.markerFrames.get(key)?.raw != null;
  }
  markerReadable(key: string) {
    return (
      !!this.markerFrames.get(key) &&
      !this.unreadable.has(key) &&
      !this.invalidMarkers.has(key)
    );
  }
  adoptPageReceipt(
    creativeId: string,
    parentId: string,
    receipt: VariantCreationReceipt,
  ) {
    if (!this.active) return false;
    const key = JSON.stringify([creativeId, parentId]);
    this.readMarker(creativeId, parentId, true);
    if (!this.markerReadable(key)) return false;
    const prior = this.recoveries.get(key);
    if (
      prior &&
      (prior.creationId !== receipt.creationId ||
        prior.requestHash !== receipt.requestHash)
    )
      return false;
    this.recoveries.set(key, { ...receipt, creativeId, parentId });
    this.publish();
    return true;
  }
  exactRecoveryMarker(key: string, receipt: VariantCreationReceipt) {
    const frame = this.markerFrames.get(key);
    if (!this.active || !this.scope || !frame || frame.raw === null)
      return false;
    try {
      const raw = sessionStorage.getItem(
        this.storageKey(frame.creativeId, frame.parentId),
      );
      if (typeof raw !== "string" || raw !== frame.raw) {
        this.readMarker(frame.creativeId, frame.parentId, true);
        return false;
      }
      const parsed = recoverySchema.safeParse(JSON.parse(raw));
      if (
        !parsed.success ||
        parsed.data.creativeId !== frame.creativeId ||
        parsed.data.parentId !== frame.parentId ||
        parsed.data.creationId !== receipt.creationId ||
        parsed.data.requestHash !== receipt.requestHash
      )
        return false;
      this.unreadable.delete(key);
      return true;
    } catch {
      this.unreadable.add(key);
      this.publish();
      return false;
    }
  }
  private retainMarker(key: string, value: Recovery) {
    this.recoveries.set(key, value);
    try {
      if (!this.scope) throw Error("Missing scope");
      const raw = JSON.stringify(value);
      sessionStorage.setItem(
        this.storageKey(value.creativeId, value.parentId),
        raw,
      );
      this.markerFrames.set(key, {
        creativeId: value.creativeId,
        parentId: value.parentId,
        raw,
        readAfter: this.reads,
      });
      this.markerReviews.delete(key);
      this.storageError = "";
    } catch {
      this.storageError =
        "Reload recovery is unavailable. Keep this page open to retry the exact save.";
    }
  }
  private clearMarker(key: string, reviewed?: MarkerFrame): boolean {
    const marker = this.recoveries.get(key);
    const frame = reviewed ?? this.markerFrames.get(key);
    if (!this.active || !frame || !this.scope) return false;
    try {
      const storageKey = this.storageKey(frame.creativeId, frame.parentId);
      if (sessionStorage.getItem(storageKey) !== frame.raw) {
        this.readMarker(frame.creativeId, frame.parentId, true);
        this.storageError =
          "Recovery data changed. Reload saved variants and review the current recovery marker.";
        this.publish();
        return false;
      }
      if (frame.raw !== null) sessionStorage.removeItem(storageKey);
      if (sessionStorage.getItem(storageKey) !== null) {
        this.readMarker(frame.creativeId, frame.parentId, true);
        this.storageError =
          "Recovery data changed. Reload saved variants and review the current recovery marker.";
        this.publish();
        return false;
      }
    } catch {
      this.storageError =
        "Recovery data could not be cleared. Keep this page open, reload saved variants and retry the reviewed recovery.";
      this.publish();
      return false;
    }
    if (!marker || this.recoveries.get(key) === marker)
      this.recoveries.delete(key);
    this.invalidMarkers.delete(key);
    this.markerFrames.delete(key);
    this.markerReviews.delete(key);
    this.storageError = "";
    return true;
  }
  reviewMarker(key: string, review: MarkerReview) {
    if (
      !this.active ||
      this.writes.has(key) ||
      this.markerReviews.get(key) !== review ||
      this.markerFrames.get(key) !== review.frame ||
      review.ticket <= review.frame.readAfter
    )
      return false;
    if (!this.clearMarker(key, review.frame)) return false;
    this.publish();
    return true;
  }

  readonly writes = new Map<string, ChildWrite>();
  readonly drafts = new Map<string, ResumeDraft>();
  readonly missing = new Map<string, MissingReceipt[]>();
  private reads = 0;
  private version = 0;
  private listeners = new Set<() => void>();
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.version;
  changed() {
    this.publish();
  }
  private publish() {
    if (!this.active) return;
    this.version++;
    for (const listener of this.listeners) listener();
  }
  readStarted() {
    return ++this.reads;
  }
  readWatermark() {
    return this.reads;
  }
  readCompleted(creativeId: string, ticket: number, variants: SavedVariant[]) {
    if (!this.active) return;
    for (const row of variants) {
      if (row.creativeId !== creativeId) continue;
      this.readMarker(creativeId, row.id);
      if (row.parentVariantId) this.readMarker(creativeId, row.parentVariantId);
    }
    for (const frame of [...this.markerFrames.values()]) {
      if (frame.creativeId === creativeId)
        this.readMarker(creativeId, frame.parentId, true);
    }
    let changed = false;
    for (const [key, marker] of this.recoveries) {
      const write = this.writes.get(key);
      if (
        marker.creativeId !== creativeId ||
        (write &&
          (write.receipt.creationId !== marker.creationId ||
            write.receipt.requestHash !== marker.requestHash)) ||
        write?.pending ||
        (write && ticket <= write.readAfter)
      )
        continue;
      if (
        variants.some(
          (row) =>
            row.creativeId === creativeId &&
            row.id === marker.creationId &&
            row.parentVariantId === marker.parentId &&
            row.creationReceipt?.creationId === marker.creationId &&
            row.creationReceipt.requestHash === marker.requestHash,
        )
      ) {
        this.resolved.set(key, { ...marker, ticket });
        if (write) {
          this.drafts.set(write.identity, write.resetDraft);
          this.writes.delete(key);
        }
        this.clearMarker(key);
        changed = true;
      }
    }
    for (const [key, write] of this.writes) {
      if (
        write.creativeId !== creativeId ||
        write.pending ||
        ticket <= write.readAfter
      )
        continue;
      if (
        variants.some(
          (row) =>
            row.creativeId === creativeId &&
            row.id === write.receipt.creationId &&
            row.parentVariantId === write.parentId &&
            row.creationReceipt?.creationId === write.receipt.creationId &&
            row.creationReceipt.requestHash === write.receipt.requestHash,
        )
      ) {
        this.drafts.set(write.identity, write.resetDraft);
        this.writes.delete(key);
      } else
        write.readback = {
          ticket,
          markerFrame: this.markerFrames.get(key),
          candidates: variants.flatMap((row, index) =>
            row.creativeId === creativeId && matchesSubmitted(row, write)
              ? [{ id: row.id, ordinal: variants.length - index }]
              : [],
          ),
        };
      changed = true;
    }
    for (const [key, receipts] of this.missing) {
      const remaining = receipts.filter(
        (receipt) =>
          receipt.creativeId !== creativeId ||
          !variants.some(
            (row) =>
              row.id === receipt.childId &&
              row.creativeId === creativeId &&
              row.parentVariantId === receipt.parentId &&
              row.creationReceipt?.creationId === receipt.childId &&
              row.creationReceipt.requestHash === receipt.requestHash,
          ),
      );
      if (remaining.length !== receipts.length) {
        if (remaining.length) this.missing.set(key, remaining);
        else this.missing.delete(key);
        changed = true;
      }
    }
    for (const [key, frame] of this.markerFrames) {
      const write = this.writes.get(key);
      if (
        frame.creativeId === creativeId &&
        ticket > frame.readAfter &&
        !write?.pending &&
        (!write || ticket > write.readAfter)
      ) {
        this.markerReviews.set(key, { ticket, frame });
        changed = true;
      }
    }
    if (changed) this.publish();
  }
  begin(
    key: string,
    creativeId: string,
    parentId: string,
    identity: string,
    submitted: Parsed,
    resetDraft: ResumeDraft,
    command: CreateVariant,
    receipt: VariantCreationReceipt,
    reconstructed = false,
  ) {
    if (!this.active || this.writes.has(key)) return null;
    if (reconstructed && !this.exactRecoveryMarker(key, receipt)) return null;
    this.readMarker(creativeId, parentId, true);
    if (this.invalidMarkers.has(key) || this.unreadable.has(key)) return null;
    const prior = this.recoveries.get(key);
    if (
      prior &&
      (prior.creationId !== receipt.creationId ||
        prior.requestHash !== receipt.requestHash)
    ) {
      this.publish();
      return null;
    }
    const write: ChildWrite = {
      command,
      receipt,
      creativeId,
      parentId,
      identity,
      submitted,
      resetDraft,
      pending: true,
      reconstructed,
      readAfter: this.reads,
    };
    if (!reconstructed)
      this.retainMarker(key, { ...receipt, creativeId, parentId });
    this.writes.set(key, write);
    this.publish();
    return write;
  }
  acknowledged(key: string, write: ChildWrite, childId: string) {
    if (!this.active || this.writes.get(key) !== write || !write.pending)
      return;
    write.pending = false;
    write.readAfter = this.reads;
    write.childId = childId;
    this.drafts.set(write.identity, write.resetDraft);
    this.publish();
  }
  rejectDefault(key: string, write: ChildWrite, draft: ResumeDraft) {
    if (!this.active || this.writes.get(key) !== write || !write.pending)
      return;
    this.writes.delete(key);
    this.clearMarker(key);
    this.drafts.set(write.identity, {
      ...draft,
      defaultRejected: true,
      language: null,
    });
    this.publish();
  }
  settled(key: string, write: ChildWrite, message?: string) {
    if (!this.active || this.writes.get(key) !== write || !write.pending)
      return;
    write.pending = false;
    write.readAfter = this.reads;
    write.message = message;
    this.publish();
  }
  canReviewOutcome(key: string, write: ChildWrite) {
    const readback = write.readback,
      marker = this.recoveries.get(key);
    return Boolean(
      this.active &&
        this.writes.get(key) === write &&
        !write.pending &&
        readback &&
        readback.ticket > write.readAfter &&
        readback.markerFrame === this.markerFrames.get(key) &&
        marker?.creationId === write.receipt.creationId &&
        marker.requestHash === write.receipt.requestHash,
    );
  }
  reviewOutcome(key: string, write: ChildWrite) {
    if (!this.canReviewOutcome(key, write)) return false;
    if (!this.clearMarker(key)) return false;
    if (write.childId)
      this.missing.set(key, [
        ...(this.missing.get(key) ?? []),
        {
          creativeId: write.creativeId,
          childId: write.childId,
          parentId: write.parentId,
          requestHash: write.receipt.requestHash,
        },
      ]);
    this.drafts.set(write.identity, write.resetDraft);
    this.writes.delete(key);
    this.publish();
    return true;
  }
}

export function SavedVariantInputs(props: {
  api: CreativeWorkspaceApi;
  creative: SavedCreative;
  variant: SavedVariant;
  onSaved: () => void;
  notify: (message: string) => void;
  session?: SavedVariantSession;
}) {
  const workspace = useWorkspace(),
    auth = useAuth();
  const scope = JSON.stringify([
    workspaceScopeKey(workspace),
    auth.sessionId,
    auth.isLoaded,
    auth.isSignedIn,
  ]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: standalone use must retire private drafts and commands on every scope replacement.
  const localSession = useMemo(
    () =>
      new SavedVariantSession({
        workspaceId: workspace.id ?? "",
        actorId: workspace.actorId ?? "",
      }),
    [scope],
  );
  useEffect(() => {
    localSession.activate();
    return () => localSession.retire();
  }, [localSession]);
  const inputIdentity = JSON.stringify([
    scope,
    props.creative.id,
    props.creative.formatKey,
    props.creative.modeKey,
    props.variant.id,
    props.variant.draftInput,
    props.variant.writingLanguage,
    props.variant.script,
  ]);
  if (
    workspace.status !== "ready" ||
    !auth.isLoaded ||
    !auth.isSignedIn ||
    !auth.sessionId ||
    props.api.isCurrent?.() === false
  )
    return null;
  return (
    <SavedInputs
      key={inputIdentity}
      identity={inputIdentity}
      {...props}
      session={props.session ?? localSession}
    />
  );
}

function SavedInputs({
  api,
  creative,
  variant,
  onSaved,
  notify,
  session,
  identity,
}: Parameters<typeof SavedVariantInputs>[0] & {
  session: SavedVariantSession;
  identity: string;
}) {
  const optionPrefix = useId();
  const parsed = useMemo(
    () => parseSavedVariantInput(creative, variant),
    [creative, variant],
  );
  useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  const savedLanguage = revisionLanguage(parsed, variant.writingLanguage);
  const slideRecovery = useSlideRecovery<{ draft: ResumeDraft; proof: string }>(
    `resume:${creative.id}:${variant.id}`,
  );
  const recoveredSlides =
    creative.formatKey === "slideshow" || parsed?.input.staticTextComposition
      ? slideRecovery.restored
      : undefined;
  const originalProof = stableInput({
    creative: {
      id: creative.id,
      formatKey: creative.formatKey,
      modeKey: creative.modeKey,
      archivedAt: creative.archivedAt ?? null,
    },
    variant: {
      id: variant.id,
      lifecycle: variant.lifecycle,
      input: variant.draftInput,
      script: variant.script,
      language: variant.writingLanguage ?? null,
    },
  });
  const [initialChildFence] = useState(
    () => slideRecovery.write?.kind === "child",
  );
  const [recoveryCheck, setRecoveryCheck] = useState(
    recoveredSlides || initialChildFence ? "checking" : "ready",
  );
  const [recoveryRead, setRecoveryRead] = useState(0);
  const [recoveryReadSucceeded, setRecoveryReadSucceeded] = useState(false);
  const [reviewRecoveryExit, setReviewRecoveryExit] = useState(false);

  const [localDraft, setDraft] = useState<ResumeDraft>(
    () =>
      session.drafts.get(identity) ??
      recoveredSlides?.draft ?? {
        editing: false,
        prompt: parsed?.input.prompt ?? "",
        language: savedLanguage,
        script: parsed?.script ?? "",
        options: parsed?.input.options,
        staticText: parsed?.input.staticTextComposition,
        slideDraft: parsed?.input.slideComposition
          ? {
              composition: parsed.input.slideComposition,
              sources: {
                media: parsed.input.media ?? [],
                sets: parsed.input.sets ?? [],
              },
            }
          : undefined,
      },
  );
  const draft = session.drafts.get(identity) ?? localDraft;
  const recoveredStaticText = draft.staticText;
  const draftKind = parsed?.input.staticTextComposition
    ? "static text"
    : "slide";
  const changeDraft = (patch: Partial<ResumeDraft>) => {
    const next = { ...(session.drafts.get(identity) ?? draft), ...patch };
    session.drafts.set(identity, next);
    setDraft(next);
  };
  const { editing, prompt, script, options, language } = draft;
  const slideDiscovery = useSlideDiscovery(
    api,
    identity,
    editing && Boolean(parsed?.input.slideComposition),
  );
  const staticDiscovery = useStaticTextDiscovery(
    api,
    identity,
    editing && Boolean(parsed?.input.staticTextComposition),
  );
  const typedComposition = Boolean(draft.slideDraft || draft.staticText);
  const originalSlideDraft: SlideDraft | undefined = parsed?.input
    .slideComposition
    ? {
        composition: parsed.input.slideComposition,
        sources: {
          media: parsed.input.media ?? [],
          sets: parsed.input.sets ?? [],
        },
      }
    : undefined;
  const slideResumeDirty = Boolean(
    editing &&
      typedComposition &&
      stableInput({
        prompt,
        script,
        options,
        language,
        staticText: draft.staticText,
        slideDraft: draft.slideDraft,
      }) !==
        stableInput({
          prompt: parsed?.input.prompt ?? "",
          script: parsed?.script ?? "",
          options: parsed?.input.options,
          language: savedLanguage,
          staticText: parsed?.input.staticTextComposition,
          slideDraft: originalSlideDraft,
        }),
  );
  useEffect(() => {
    if (!slideResumeDirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (api.isCurrent?.() !== false) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [api, slideResumeDirty]);
  const setEditing = (value: boolean) => changeDraft({ editing: value });
  const setPrompt = (value: string) => changeDraft({ prompt: value });
  const setScript = (value: string) => changeDraft({ script: value });
  const setOptions = (
    value:
      | Record<string, unknown>
      | undefined
      | ((previous: ResumeDraft["options"]) => ResumeDraft["options"]),
  ) =>
    changeDraft({
      options:
        typeof value === "function"
          ? value((session.drafts.get(identity) ?? draft).options)
          : value,
    });
  const [error, setError] = useState("");
  const [preparing, setPreparing] = useState(false);
  const [reviewedRead, setReviewedRead] = useState<number | null>(null);
  const writeKey = JSON.stringify([creative.id, variant.id]);
  const trackedWrite = session.writes.get(writeKey);
  const recovery = session.recoveries.get(writeKey);
  const invalidMarker = session.invalidMarkers.has(writeKey);
  const markerReview = session.markerReviews.get(writeKey);
  const resolvedReconstruction =
    draft.reconstruction &&
    !recovery &&
    session.resolved.get(writeKey)?.creationId ===
      draft.reconstruction.creationId
      ? session.resolved.get(writeKey)
      : undefined;
  const blocked = Boolean(
    trackedWrite ||
      recovery ||
      invalidMarker ||
      slideRecovery.write?.kind === "child",
  );
  const busy =
    preparing ||
    (trackedWrite?.pending ?? false) ||
    Boolean(slideRecovery.write?.busy);
  useEffect(
    () => session.readMarker(creative.id, variant.id),
    [session, creative.id, variant.id],
  );
  const alive = useRef(true),
    pending = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const current = () => alive.current && api.isCurrent?.() !== false;
  useEffect(() => {
    const held = slideRecovery.currentWrite();
    const found = session.resolved.get(writeKey);
    if (
      recoveryCheck !== "ready" ||
      held?.kind !== "child" ||
      held.busy ||
      !held.receipt ||
      found?.creationId !== held.receipt.creationId ||
      found.requestHash !== held.receipt.requestHash
    )
      return;
    if (held.childId) slideRecovery.acknowledge(held.receipt);
    else if (draft.reconstruction?.creationId !== held.receipt.creationId)
      changeDraft({ reconstruction: held.receipt });
  });

  useEffect(() => {
    if (
      !typedComposition ||
      recoveryCheck !== "ready" ||
      (initialChildFence && !recoveredSlides && !draft.separateCopy)
    )
      return;
    slideRecovery.put({ draft, proof: originalProof });
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: captured recovery is checked once per immutable parent or explicit read retry; current authority is checked on every result.
  useEffect(() => {
    if (!recoveredSlides && !initialChildFence && recoveryRead === 0) return;
    const heldAtRead = slideRecovery.currentWrite();
    const busyAtRead = Boolean(heldAtRead?.busy);
    let valid = true;
    session.readMarker(creative.id, variant.id, true);
    if (heldAtRead?.kind === "child" && heldAtRead.receipt)
      session.adoptPageReceipt(creative.id, variant.id, heldAtRead.receipt);
    const ticket = session.readStarted();
    setRecoveryCheck("checking");
    setRecoveryReadSucceeded(false);
    setReviewRecoveryExit(false);
    void Promise.all([
      api.request<{ creative: SavedCreative }>(
        `${base}/creatives/${creative.id}`,
        { cache: "no-store" },
      ),
      api.request<{ variants: ListedVariant[] }>(
        `${base}/creatives/${creative.id}/variants`,
        { cache: "no-store" },
      ),
    ])
      .then(([detail, list]) => {
        if (
          !valid ||
          api.isCurrent?.() === false ||
          !slideRecovery.authorized()
        )
          return;
        const variants = list.variants.map(normalizeListedVariant);
        const row = variants.find(
          (item) => item.id === variant.id && item.creativeId === creative.id,
        );
        const proof = row
          ? stableInput({
              creative: {
                id: detail.creative.id,
                formatKey: detail.creative.formatKey,
                modeKey: detail.creative.modeKey,
                archivedAt: detail.creative.archivedAt ?? null,
              },
              variant: {
                id: row.id,
                lifecycle: row.lifecycle,
                input: row.draftInput,
                script: row.script,
                language: row.writingLanguage ?? null,
              },
            })
          : "";
        if (
          proof !== (recoveredSlides?.proof ?? originalProof) ||
          originalProof !== (recoveredSlides?.proof ?? originalProof) ||
          detail.creative.archivedAt ||
          row?.lifecycle === "archived"
        )
          throw Error("changed");
        const held = slideRecovery.currentWrite();
        if (held !== heldAtRead)
          throw Error("A newer child attempt replaced this readback.");
        const key = JSON.stringify([creative.id, variant.id]);
        // Re-read and compare before the shared reconciler can clear any receipt.
        session.readMarker(creative.id, variant.id, true);
        if (
          held?.kind === "child" &&
          held.receipt &&
          !session.adoptPageReceipt(creative.id, variant.id, held.receipt)
        )
          throw Error("recovery marker changed or unavailable");
        const expectedMarkerLost = Boolean(
          (recoveredSlides || recoveryRead > 0) &&
            held?.kind === "child" &&
            held.markerStored !== false &&
            !session.markerStored(key),
        );
        const currentMarker = session.recoveries.get(key);
        const receipt = held?.receipt ?? draft.reconstruction ?? currentMarker;
        if (
          session.invalidMarkers.has(key) ||
          !session.markerReadable(key) ||
          (receipt &&
            currentMarker &&
            (currentMarker.creationId !== receipt.creationId ||
              currentMarker.requestHash !== receipt.requestHash))
        )
          throw Error("recovery marker changed or unavailable");
        // Reconciliation may reset the submitted draft. Keep the current
        // editor state, including changes made since the original recovery.
        const currentDraft = session.drafts.get(identity) ?? draft;
        setRecoveryReadSucceeded(true);
        session.readCompleted(creative.id, ticket, variants);
        if (busyAtRead || held?.busy) session.markerReviews.delete(key);
        const marker = session.recoveries.get(key);
        if (held?.kind === "child" && !receipt)
          throw Error("missing recovery proof");
        if (receipt) {
          if (
            marker &&
            (marker.creationId !== receipt.creationId ||
              marker.requestHash !== receipt.requestHash)
          )
            throw Error("recovery marker replaced");
          const found = variants.find(
            (item) =>
              item.id === receipt.creationId &&
              item.creativeId === creative.id &&
              item.parentVariantId === variant.id &&
              item.creationReceipt?.creationId === receipt.creationId &&
              item.creationReceipt.requestHash === receipt.requestHash,
          );
          if (!marker && !found) throw Error("recovery marker unavailable");
          if (expectedMarkerLost && !found)
            throw Error("recovery marker was removed");
          if (found)
            session.resolved.set(key, {
              ...receipt,
              creativeId: creative.id,
              parentId: variant.id,
              ticket,
            });
        }
        const next = {
          ...currentDraft,
          ...(receipt
            ? {
                reconstruction: {
                  ...receipt,
                  creativeId: creative.id,
                  parentId: variant.id,
                },
                separateCopy: false,
              }
            : {}),
        };
        session.drafts.set(identity, next);
        setDraft(next);
        setRecoveryCheck("ready");
      })
      .catch((cause: unknown) => {
        // Identity refreshes immediately on denial; retire only this exact cache
        // entry even when that refresh has already masked the old API scope.
        if (
          cause instanceof ApiError &&
          (cause.status === 401 || cause.status === 403)
        ) {
          slideRecovery.retireDenied();
          if (valid && api.isCurrent?.() !== false) setRecoveryCheck("denied");
        } else if (valid && api.isCurrent?.() !== false)
          setRecoveryCheck("blocked");
      });
    return () => {
      valid = false;
    };
  }, [
    api,
    creative.id,
    variant.id,
    session,
    identity,
    originalProof,
    recoveredSlides,
    initialChildFence,
    recoveryRead,
  ]);

  if (recoveryCheck === "denied" || slideRecovery.denied)
    return (
      <section aria-label="Saved variant inputs">
        <p role="alert">
          Access to the saved {draftKind} draft is unavailable. Recovered
          private text was cleared from page recovery.
        </p>
        <Button onClick={onSaved}>Reload saved variants</Button>
      </section>
    );
  if (recoveryCheck !== "ready")
    return (
      <section aria-label={`Recovered ${draftKind} draft`}>
        <p role="alert">
          {recoveryCheck === "checking"
            ? `Checking the saved parent before restoring ${draftKind} edits.`
            : `The saved parent could not be verified or changed. Recovered ${recoveredStaticText ? "static text" : "slide text"} is read only. This check sent no save.`}
        </p>
        {recoveryCheck === "blocked" && (
          <>
            <Button onClick={() => setRecoveryRead((value) => value + 1)}>
              Retry recovered {draftKind} readback
            </Button>
            {slideRecovery.write && (
              <label>
                <input
                  type="checkbox"
                  disabled={
                    !recoveryReadSucceeded ||
                    busy ||
                    Boolean(
                      trackedWrite &&
                        !session.canReviewOutcome(writeKey, trackedWrite),
                    )
                  }
                  checked={reviewRecoveryExit}
                  onChange={(event) =>
                    setReviewRecoveryExit(event.target.checked)
                  }
                />
                I reviewed the current saved variants and understand a separate
                copy may duplicate an earlier save
              </label>
            )}
            <Button
              disabled={Boolean(
                slideRecovery.write &&
                  (!recoveryReadSucceeded ||
                    !reviewRecoveryExit ||
                    busy ||
                    (trackedWrite &&
                      !session.canReviewOutcome(writeKey, trackedWrite))),
              )}
              onClick={() => {
                const held = slideRecovery.currentWrite();
                if (held?.kind === "child") {
                  const review = session.markerReviews.get(writeKey);
                  const resolved = session.resolved.get(writeKey);
                  if (
                    !held.receipt ||
                    held.busy ||
                    !recoveryReadSucceeded ||
                    !reviewRecoveryExit ||
                    (!review &&
                      resolved?.creationId !== held.receipt.creationId)
                  )
                    return;
                  const live = session.writes.get(writeKey);
                  if (live) {
                    // A lost response on this mount still owns a settled
                    // command. Only its own fresh read can release it.
                    if (
                      live.receipt.creationId !== held.receipt.creationId ||
                      live.receipt.requestHash !== held.receipt.requestHash ||
                      !review ||
                      live.readback?.ticket !== review.ticket ||
                      !session.reviewOutcome(writeKey, live)
                    )
                      return;
                  } else if (review && !session.reviewMarker(writeKey, review))
                    return;
                  if (!slideRecovery.acknowledge(held.receipt)) return;
                }
                slideRecovery.clear();
                session.drafts.delete(identity);
                setDraft({
                  editing: false,
                  prompt: parsed?.input.prompt ?? "",
                  script: parsed?.script ?? "",
                  options: parsed?.input.options,
                  language: savedLanguage,
                  staticText: parsed?.input.staticTextComposition,
                  slideDraft: originalSlideDraft,
                });
                setRecoveryCheck("ready");
              }}
            >
              Discard recovered {draftKind} edits
            </Button>
            {recoveredStaticText && (
              <StaticTextEditor value={recoveredStaticText} readOnly />
            )}
            {draft.slideDraft?.composition.slides.map((slide, index) => (
              <label key={slide.media.assetId}>
                Recovered slide {index + 1} text
                <textarea readOnly value={slide.text} />
              </label>
            ))}
          </>
        )}
      </section>
    );
  if (!parsed)
    return (
      <section aria-label="Saved variant inputs">
        <p role="alert">
          This saved variant has incomplete or unsupported inputs. They cannot
          be resumed without an explicit supported source mapping.
        </p>
      </section>
    );
  const resumedMode = parsed.input.modeKey;
  const refs = [
    ...(parsed.input.media ?? []),
    ...(parsed.input.sets ?? []).flatMap((set) => set.members),
  ];
  const requiredType = draftMediaType(creative.formatKey, creative.modeKey);
  const unavailable = creative.archivedAt || variant.lifecycle === "archived";
  function claimChild(receipt: VariantCreationReceipt) {
    if (!typedComposition) return undefined;
    if (!slideRecovery.put({ draft, proof: originalProof })) return undefined;
    const claim = slideRecovery.hold("child", receipt);
    return claim.admitted ? claim : undefined;
  }
  async function save() {
    if (
      !parsed ||
      !current() ||
      pending.current ||
      trackedWrite ||
      unavailable ||
      busy ||
      recoveryCheck !== "ready"
    )
      return;
    if (language === null) return;
    if (
      typedComposition &&
      slideRecovery.currentWrite()?.kind === "child" &&
      !recovery &&
      !draft.reconstruction
    ) {
      setError(
        "An earlier child save is unresolved. Refresh its readback and review a separate copy before saving.",
      );
      return;
    }
    if (
      draft.staticText &&
      (!staticDiscovery.supported ||
        staticDiscovery.loading ||
        staticTextProblem(draft.staticText))
    ) {
      setError(
        "Verify static draft support and keep valid text before saving. Your edits are preserved.",
      );
      return;
    }
    if (
      draft.slideDraft &&
      (!slideDiscovery.supported || slideDraftProblem(draft.slideDraft))
    ) {
      setError(
        !slideDiscovery.supported
          ? "Verify slide authoring support before saving. Text and exact sources are unchanged."
          : slideDraftProblem(draft.slideDraft),
      );
      return;
    }
    if (
      draft.reconstruction &&
      recovery &&
      (draft.reconstruction.creationId !== recovery.creationId ||
        draft.reconstruction.requestHash !== recovery.requestHash)
    ) {
      setError(
        "Recovery data changed. Review the current marker before reconstructing its exact save.",
      );
      return;
    }
    if (draft.reconstruction && !recovery) {
      setError(
        "The earlier child was found. Explicitly review a separate copy or cancel reconstruction before another save.",
      );
      return;
    }
    const input = {
      ...parsed.input,
      ...(draft.slideDraft
        ? {
            ...draft.slideDraft.sources,
            slideComposition: draft.slideDraft.composition,
          }
        : {}),
      ...(draft.staticText
        ? { staticTextComposition: draft.staticText }
        : { prompt }),
      ...(options
        ? {
            options: parsed.input.options?.language
              ? { ...options, language }
              : options,
          }
        : {}),
    };
    const byteIssue = slideRequestProblem({ input, script, language });
    if (typedComposition && byteIssue) {
      setError(byteIssue);
      return;
    }
    const checked = parseSavedVariantInput(creative, {
      ...variant,
      draftInput: input,
      script:
        parsed.script === undefined
          ? null
          : { language: language ?? "", body: { text: script } },
    });
    if (!checked) {
      setError(
        "Keep the saved format, source versions and supported option values before saving.",
      );
      return;
    }
    pending.current = true;
    setPreparing(true);
    let command: CreateVariant;
    let requestHash: string;
    try {
      command = createVariantSchema.parse({
        creationId: recovery?.creationId ?? crypto.randomUUID(),
        parentVariantId: variant.id,
        input: checked.input,
        ...(checked.script === undefined ? {} : { script: checked.script }),
        ...(language ? { language } : {}),
      });
      if (typedComposition && slideRequestProblem(command))
        throw Error(slideRequestProblem(command));
      if (!session.scope)
        throw Error("Reload the current workspace before saving.");
      requestHash = await childRequestHash(session.scope, creative.id, command);
      if (!current()) return;
      if (recovery && recovery.requestHash !== requestHash)
        throw Error(
          "These inputs differ from the earlier save. Reconstruct its exact inputs before retrying.",
        );
    } catch (cause) {
      if (current())
        setError(
          cause instanceof Error
            ? cause.message
            : "The child request could not be prepared.",
        );
      return;
    } finally {
      pending.current = false;
      if (current()) setPreparing(false);
    }
    const receipt = { creationId: command.creationId ?? "", requestHash };
    const claim = claimChild(receipt);
    if (typedComposition && !claim) {
      setError(
        "Page recovery is unavailable or belongs to an earlier save. No request was sent.",
      );
      return;
    }
    const write = session.begin(
      writeKey,
      creative.id,
      variant.id,
      identity,
      { ...checked, language },
      {
        editing: false,
        language: savedLanguage,
        prompt: parsed.input.prompt ?? "",
        script: parsed.script ?? "",
        options: parsed.input.options,
        staticText: parsed.input.staticTextComposition,
        slideDraft: originalSlideDraft,
      },
      command,
      receipt,
      Boolean(draft.reconstruction || recovery),
    );
    if (!write) {
      claim?.abort();
      setError(
        "Recovery data changed or is unreadable. Reload saved variants before retrying; no request was sent.",
      );
      return;
    }
    claim?.recordMarker(session.exactRecoveryMarker(writeKey, receipt));
    await send(write, claim);
  }
  async function send(
    write: ChildWrite,
    admitted?: ReturnType<typeof slideRecovery.hold>,
  ) {
    if (
      !current() ||
      (!admitted && slideRecovery.currentWrite()?.busy) ||
      recoveryCheck !== "ready" ||
      pending.current ||
      (write.pending && session.writes.get(writeKey) !== write)
    ) {
      admitted?.abort();
      return;
    }
    if (
      write.reconstructed &&
      !session.exactRecoveryMarker(writeKey, write.receipt)
    ) {
      admitted?.abort();
      session.settled(
        writeKey,
        write,
        "Recovery data changed or is unreadable; no request was sent.",
      );
      setError(
        "Recovery data changed or is unreadable. Reload saved variants before retrying; no request was sent.",
      );
      return;
    }
    if (
      draft.staticText &&
      (!staticDiscovery.supported || staticDiscovery.loading)
    ) {
      admitted?.abort();
      setError(
        "Verify static draft support before retrying. The exact earlier command is preserved.",
      );
      return;
    }
    const slideTransport = admitted ?? claimChild(write.receipt);
    if (typedComposition && !slideTransport) {
      setError(
        "Page recovery is unavailable or belongs to an earlier save. No request was sent.",
      );
      return;
    }
    slideTransport?.recordMarker(
      session.exactRecoveryMarker(writeKey, write.receipt),
    );
    pending.current = true;
    write.pending = true;
    write.readAfter = session.readWatermark();
    write.readback = undefined;
    session.markerReviews.delete(writeKey);
    setReviewedRead(null);
    write.message = undefined;
    setError("");
    // Publish the existing exact command without rotating its body or identity.
    session.changed();
    let acknowledgedChild: string | undefined;
    try {
      // A child variant is the sole mutation: no parent title, original input,
      // quote, annotation, accounting, generation or dispatch is overwritten.
      if (
        write.reconstructed &&
        !session.exactRecoveryMarker(writeKey, write.receipt)
      )
        throw Error(
          "Recovery data changed or is unreadable; no request was sent.",
        );
      const result = await api.request<{
        variant: {
          id: string;
          creativeId: string;
          parentVariantId?: string | null;
          creationReceipt?: VariantCreationReceipt;
        };
      }>(`${base}/creatives/${encodeURIComponent(creative.id)}/variants`, {
        method: "POST",
        body: JSON.stringify(write.command),
      });
      if (
        result.variant?.id !== write.receipt.creationId ||
        result.variant.creativeId !== creative.id ||
        result.variant.parentVariantId !== write.command.parentVariantId ||
        result.variant.creationReceipt?.creationId !==
          write.receipt.creationId ||
        result.variant.creationReceipt.requestHash !== write.receipt.requestHash
      )
        throw Error(
          "The saved child variant did not match this creative. Reload saved variants to reconcile.",
        );
      acknowledgedChild = result.variant.id;
      session.acknowledged(writeKey, write, result.variant.id);
      if (typedComposition && current())
        slideRecovery.put({ draft: write.resetDraft, proof: originalProof });
      if (!current()) return;
      notify(
        "A new variant was saved. The original selected variant is unchanged.",
      );
      onSaved();
    } catch (cause) {
      if (
        language === undefined &&
        resumedMode !== "ai:image" &&
        cause instanceof ApiError &&
        cause.status === 409 &&
        cause.message === "Choose a supported writing language for this draft."
      ) {
        session.rejectDefault(writeKey, write, draft);
        if (current()) setError(cause.message);
        return;
      }
      session.settled(
        writeKey,
        write,
        cause instanceof Error
          ? cause.message
          : "The save outcome is unavailable.",
      );
      if (current()) {
        setError(
          cause instanceof Error
            ? cause.message
            : "The save outcome is unavailable.",
        );
      }
    } finally {
      slideTransport?.finish(acknowledgedChild);
      session.settled(writeKey, write);
      pending.current = false;
    }
  }
  return (
    <section aria-label="Saved variant inputs">
      {recoveredSlides && (
        <p role="status">
          Recovered {draftKind} edits from this page session after exact
          saved-parent readback. Nothing was submitted automatically.
        </p>
      )}
      {slideRecovery.unavailable && (
        <p role="alert">
          The earlier local {draftKind} edits could not be restored safely.
          Reload saved variants and review any earlier child before starting
          another copy.
        </p>
      )}
      {slideRecovery.write?.kind === "child" && (
        <section aria-label="Page child recovery">
          {!recoveredSlides && initialChildFence && (
            <p role="alert">
              The earlier child save is unresolved and its local text is
              unavailable. Read saved variants and review before creating a
              separate copy.
            </p>
          )}
          <Button
            disabled={busy}
            onClick={() => {
              if (!pending.current && !busy)
                setRecoveryRead((value) => value + 1);
            }}
          >
            Refresh earlier child readback
          </Button>
        </section>
      )}
      <h3>Saved variant inputs</h3>
      <p>
        Format {parsed.input.formatKey} · mode {parsed.input.modeKey}
      </p>
      {variant.writingLanguage && (
        <p>
          Saved writing language · {variant.writingLanguage.language} ·{" "}
          {variant.writingLanguage.source}
          {variant.writingLanguage.version !== null &&
            ` version ${variant.writingLanguage.version}`}
        </p>
      )}
      {parsed.input.staticTextComposition ? (
        <StaticTextEditor value={parsed.input.staticTextComposition} readOnly />
      ) : (
        <>
          <p>Saved prompt</p>
          <p style={{ whiteSpace: "pre-wrap" }}>
            {parsed.input.prompt || "No saved prompt text"}
          </p>
        </>
      )}
      {parsed.script !== undefined && (
        <>
          <p>Saved script · {parsed.language}</p>
          <p style={{ whiteSpace: "pre-wrap" }}>
            {parsed.script || "No saved script text"}
          </p>
        </>
      )}
      <dl>
        {Object.entries(parsed.input.options ?? {}).map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{String(value)}</dd>
          </div>
        ))}
      </dl>
      {session.recoveryWarning(writeKey) && (
        <p role="alert">{session.recoveryWarning(writeKey)}</p>
      )}
      {invalidMarker && (
        <section>
          <p role="alert">
            Earlier save recovery data is invalid. Review saved variants before
            starting a separate copy.
          </p>
          <Button onClick={onSaved}>Reload saved variants</Button>
        </section>
      )}
      {recovery && !trackedWrite && (
        <section aria-label="Earlier child save">
          <p>
            Earlier child save {recovery.creationId} awaits exact receipt
            readback.
          </p>
          <p>
            Reload saved variants, or reconstruct the earlier inputs to retry
            the same request.
          </p>
          <Button onClick={onSaved}>Reload saved variants</Button>
          <Button
            disabled={busy}
            onClick={() =>
              changeDraft({
                editing: true,
                reconstruction: recovery,
                separateCopy: false,
              })
            }
          >
            Reconstruct earlier save
          </Button>
        </section>
      )}
      {!refs.length && (
        <p>
          No source media saved in this variant. This is an input draft, not a
          generated output.
        </p>
      )}
      {originalSlideDraft && (
        <SlideshowDraftEditor
          api={api}
          draft={originalSlideDraft}
          sources={originalSlideDraft.sources}
          supported={false}
          disabled={false}
          readOnly
          onChange={() => {}}
        />
      )}
      {!originalSlideDraft && (
        <>
          <ol aria-label="Saved direct media">
            {(parsed.input.media ?? []).map((ref) => (
              <li key={ref.assetId}>
                <SavedSource
                  api={api}
                  source={ref}
                  requiredType={requiredType}
                />
              </li>
            ))}
          </ol>
          <ol aria-label="Saved ordered sets">
            {(parsed.input.sets ?? []).map((set) => (
              <li key={set.setId}>
                <p>
                  Set {set.setId} · version {set.version}
                </p>
                <ol aria-label={`Saved members ${set.setId}`}>
                  {set.members.map((ref) => (
                    <li key={ref.assetId}>
                      <SavedSource
                        api={api}
                        source={ref}
                        requiredType={requiredType}
                      />
                    </li>
                  ))}
                </ol>
              </li>
            ))}
          </ol>
        </>
      )}
      <p>
        Source previews check the exact saved version. Sets and source readiness
        are checked again when a new variant is saved.
      </p>
      {unavailable ? (
        <p role="alert">
          Archived creative or variant inputs cannot be resumed.
        </p>
      ) : (
        !editing &&
        !blocked && (
          <Button onClick={() => setEditing(true)}>
            Resume selected variant inputs
          </Button>
        )
      )}
      {editing && (
        <section aria-label="Resume saved inputs">
          <p>
            Save creates a new child variant. Saved source versions and member
            order remain explicit; generation requires its own supported
            workflow.
          </p>
          {!draft.staticText && (
            <label>
              Resumed prompt
              <textarea
                value={prompt}
                disabled={busy || Boolean(trackedWrite)}
                maxLength={10000}
                onChange={(event) => setPrompt(event.target.value)}
              />
            </label>
          )}
          {draft.staticText && (
            <>
              <StaticTextSupport
                {...staticDiscovery}
                disabled={busy}
                onRetry={() => {
                  if (!busy) void staticDiscovery.load();
                }}
              />
              <StaticTextEditor
                value={draft.staticText}
                disabled={
                  busy || Boolean(trackedWrite) || !staticDiscovery.supported
                }
                onChange={(staticText) => changeDraft({ staticText })}
              />
            </>
          )}
          {parsed.script !== undefined && (
            <label>
              Resumed script
              <textarea
                value={script}
                disabled={busy || Boolean(trackedWrite)}
                maxLength={10000}
                onChange={(event) => setScript(event.target.value)}
              />
            </label>
          )}
          {parsed.input.modeKey !== "ai:image" && (
            <>
              {language === null && savedLanguage === null && (
                <p role="alert">
                  Saved writing languages disagree. Select the language for this
                  revision.
                </p>
              )}
              <label>
                {parsed.input.options?.language
                  ? "Saved option language"
                  : "Revision language"}
                <select
                  value={
                    language === undefined ? "workspace" : (language ?? "")
                  }
                  disabled={busy || Boolean(trackedWrite)}
                  onChange={(event) => {
                    const next = writingLanguageSchema.safeParse(
                      event.target.value,
                    );
                    if (next.success) {
                      changeDraft({ language: next.data });
                      setError("");
                    } else if (
                      event.target.value === "workspace" &&
                      savedLanguage === undefined &&
                      !draft.defaultRejected
                    ) {
                      changeDraft({ language: undefined });
                    }
                  }}
                >
                  {savedLanguage === undefined && !draft.defaultRejected && (
                    <option value="workspace">Use workspace default</option>
                  )}
                  {language === null && (
                    <option value="" disabled>
                      Choose a language
                    </option>
                  )}
                  {writingLanguageSchema.options.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          {creative.formatKey === "slideshow" && (
            <SlideshowDraftEditor
              api={api}
              draft={draft.slideDraft}
              sources={
                draft.slideDraft?.sources ?? {
                  media: parsed.input.media ?? [],
                  sets: parsed.input.sets ?? [],
                }
              }
              supported={slideDiscovery.supported}
              loading={slideDiscovery.loading}
              error={slideDiscovery.error}
              disabled={busy || Boolean(trackedWrite)}
              onRetry={() => void slideDiscovery.load()}
              onChange={(slideDraft) => changeDraft({ slideDraft })}
            />
          )}
          {Object.entries(options ?? {}).map(([key, value]) => {
            if (key === "language") return null;
            const choices: Record<string, string[]> = {
              aspectRatio: ["9:16", "1:1", "16:9"],
              durationSeconds: ["15", "30", "60"],
              captionStyle: ["Classic", "Outline", "Yellow Pop", "Off"],
              mentionBrand: ["true", "false"],
            };
            const update = (raw: string) =>
              setOptions((previous) => ({
                ...previous,
                [key]:
                  key === "seed" || key === "durationSeconds"
                    ? raw.trim() === ""
                      ? ""
                      : Number(raw)
                    : key === "mentionBrand"
                      ? raw === "true"
                      : raw,
              }));
            return (
              <label key={key} htmlFor={`${optionPrefix}-${key}`}>
                Saved option {key}
                {choices[key] ? (
                  <select
                    id={`${optionPrefix}-${key}`}
                    value={String(value)}
                    disabled={busy || Boolean(trackedWrite)}
                    onChange={(event) => update(event.target.value)}
                  >
                    {choices[key].map((choice) => (
                      <option key={choice}>{choice}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    id={`${optionPrefix}-${key}`}
                    type="number"
                    min={0}
                    max={2147483647}
                    value={String(value)}
                    disabled={busy || Boolean(trackedWrite)}
                    onChange={(event) => update(event.target.value)}
                  />
                )}
              </label>
            );
          })}
          <Button
            disabled={
              busy ||
              Boolean(trackedWrite) ||
              language === null ||
              Boolean(
                draft.staticText &&
                  (!staticDiscovery.supported ||
                    staticDiscovery.loading ||
                    staticTextProblem(draft.staticText)),
              ) ||
              Boolean(draft.reconstruction && !recovery) ||
              Boolean(
                draft.slideDraft &&
                  (!slideDiscovery.supported ||
                    slideDraftProblem(draft.slideDraft)),
              )
            }
            onClick={() => void save()}
          >
            {draft.reconstruction && !recovery
              ? "Earlier save found; review a separate copy first"
              : busy
                ? "Saving new variant…"
                : recovery && !trackedWrite
                  ? "Retry reconstructed save"
                  : "Save as new variant"}
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              changeDraft({
                editing: false,
                language: savedLanguage,
                defaultRejected: false,
                reconstruction: undefined,
                separateCopy: false,
                prompt: parsed.input.prompt ?? "",
                script: parsed.script ?? "",
                options: parsed.input.options,
                staticText: parsed.input.staticTextComposition,
                slideDraft: originalSlideDraft,
              });
              if (!blocked) setError("");
            }}
          >
            Cancel resume
          </Button>
        </section>
      )}
      {(error || trackedWrite?.message) && (
        <p role="alert">{error || trackedWrite?.message}</p>
      )}
      {busy && (
        <p role="status">
          A child variant save is still pending. Wait for its response before
          reconciling.
        </p>
      )}
      {trackedWrite && (
        <>
          <p>
            Reload saved variants to reconcile before starting another save. A
            lost response may already have created a variant.
          </p>
          {!busy && trackedWrite?.childId && (
            <p>
              Saved child {trackedWrite.childId} has not yet been observed in a
              later saved-variant read.
            </p>
          )}
          {!busy && trackedWrite && !trackedWrite.childId && (
            <p>
              The earlier save outcome is unknown. A successful list read does
              not establish whether that request created a copy. Review the
              saved variants before starting another copy.
            </p>
          )}
          {!busy && (
            <Button onClick={() => void send(trackedWrite)}>
              Retry earlier save
            </Button>
          )}
          <Button
            disabled={busy}
            onClick={() => {
              if (parsed.input.staticTextComposition)
                setRecoveryRead((value) => value + 1);
              onSaved();
            }}
          >
            Reload saved variants
          </Button>
          {!busy &&
            trackedWrite?.readback &&
            trackedWrite.readback.ticket > trackedWrite.readAfter && (
              <section aria-label="Review earlier save outcome">
                {trackedWrite.readback.candidates.length > 0 ? (
                  <>
                    <p>Saved children matching that submitted input:</p>
                    <ul>
                      {trackedWrite.readback.candidates.map(
                        ({ id, ordinal }) => (
                          <li key={id}>
                            Variant {ordinal} · <span>{id}</span>
                          </li>
                        ),
                      )}
                    </ul>
                    <p>
                      Choose the existing child in Saved variant to inspect or
                      edit it.
                    </p>
                  </>
                ) : (
                  <p>
                    No matching child was returned by this read. This does not
                    prove the earlier request created none.
                  </p>
                )}
                <label>
                  <input
                    type="checkbox"
                    checked={reviewedRead === trackedWrite.readback.ticket}
                    onChange={(event) =>
                      setReviewedRead(
                        event.target.checked
                          ? (trackedWrite.readback?.ticket ?? null)
                          : null,
                      )
                    }
                  />
                  I reviewed the saved variants and understand another copy may
                  duplicate an earlier save
                </label>
                <Button
                  disabled={
                    reviewedRead !== trackedWrite.readback.ticket ||
                    !session.canReviewOutcome(writeKey, trackedWrite) ||
                    !!unavailable
                  }
                  onClick={() => {
                    if (
                      current() &&
                      reviewedRead === trackedWrite.readback?.ticket &&
                      trackedWrite.readback.ticket > trackedWrite.readAfter &&
                      session.reviewOutcome(writeKey, trackedWrite)
                    ) {
                      slideRecovery.acknowledge(trackedWrite.receipt);
                      setError("");
                      setReviewedRead(null);
                    }
                  }}
                >
                  Start a new parent copy after review
                </Button>
              </section>
            )}
        </>
      )}
      {resolvedReconstruction && (
        <p role="status">
          The earlier child {resolvedReconstruction.creationId} was found by
          exact receipt. Your reconstructed inputs remain local; inspect the
          existing child or explicitly start a separate copy.
        </p>
      )}
      {draft.separateCopy && editing && (
        <p role="status">
          Separate copy draft. Saving will create a distinct child; the earlier
          child is unchanged.
        </p>
      )}
      {!trackedWrite &&
        !busy &&
        (markerReview || resolvedReconstruction) &&
        (invalidMarker || recovery || resolvedReconstruction) && (
          <section aria-label="Review separate copy recovery">
            <p>
              A separate copy can duplicate the earlier request. This action
              does not retry or save anything.
            </p>
            <label>
              <input
                type="checkbox"
                checked={
                  reviewedRead ===
                  (markerReview?.ticket ?? resolvedReconstruction?.ticket)
                }
                onChange={(event) =>
                  setReviewedRead(
                    event.target.checked
                      ? (markerReview?.ticket ??
                          resolvedReconstruction?.ticket ??
                          null)
                      : null,
                  )
                }
              />
              I reviewed the saved variants and understand another copy may
              duplicate an earlier save
            </label>
            <Button
              disabled={
                reviewedRead !==
                  (markerReview?.ticket ?? resolvedReconstruction?.ticket) ||
                !!unavailable
              }
              onClick={() => {
                if (
                  !current() ||
                  reviewedRead !==
                    (markerReview?.ticket ?? resolvedReconstruction?.ticket)
                )
                  return;
                if (
                  markerReview
                    ? !session.reviewMarker(writeKey, markerReview)
                    : !resolvedReconstruction
                )
                  return;
                // This review ends the prior child attempt for this parent.
                if (slideRecovery.write?.kind === "child")
                  slideRecovery.acknowledge(recovery ?? resolvedReconstruction);
                changeDraft({
                  editing,
                  reconstruction: undefined,
                  separateCopy: true,
                });
                setReviewedRead(null);
                setError("");
              }}
            >
              Start a new parent copy after review
            </Button>
          </section>
        )}
      {!blocked && (session.missing.get(writeKey)?.length ?? 0) > 0 && (
        <Button onClick={onSaved}>Reload saved variants</Button>
      )}
      {(session.missing.get(writeKey) ?? []).map((receipt) => (
        <p role="alert" key={receipt.childId}>
          Saved child {receipt.childId} is still absent from the latest list.
          Another parent copy may duplicate it. This warning stays until the
          saved child is observed.
        </p>
      ))}
    </section>
  );
}
