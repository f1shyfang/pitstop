"use client";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { ApiError } from "@/lib/client/api-fetch";
import {
  useWorkspace,
  useWorkspaceApi,
} from "@/modules/creative/client/workspace-client";

const mediaSchema = z.object({
  id: z.uuid(),
  version: z.number().int().positive(),
  mimeType: z.literal("video/mp4"),
  bytes: z.number().int().positive(),
  durationMs: z.number().positive(),
});
const previewSchema = z.object({
  variantVersion: z.number().int().positive(),
  annotationRevisionId: z.uuid(),
  annotationHeadVersion: z.number().int().positive(),
  sourceVersion: z.string().regex(/^[a-f0-9]{64}$/u),
  caption: z.string().max(5000),
});
export type InstagramApprovedMedia = {
  id: string;
  assetVersion: string;
  mime: "video/mp4";
  byteSize: number;
  durationMs: number;
  derivedApprovalId: string;
};
type CopyPreview = {
  scope: string;
  media: z.infer<typeof mediaSchema>;
  preview: z.infer<typeof previewSchema>;
};
type ApprovalAttempt = {
  scope: string;
  key: string;
  media: z.infer<typeof mediaSchema>;
  body: {
    creativeVersionId: string;
    expectedVariantVersion: number;
    expectedAnnotationRevisionId: string;
    expectedAnnotationHeadVersion: number;
    expectedSourceVersion: string;
    consent: "approve_instagram_derived_copy_v1";
  };
};
export type InstagramCopyRequestIdentity = Readonly<{ id: symbol }>;
export function createInstagramCopyRequestIdentity(): InstagramCopyRequestIdentity {
  return Object.freeze({ id: Symbol("instagram-copy-request") });
}
const requestMemory = new WeakMap<
  InstagramCopyRequestIdentity,
  {
    scope: string;
    prepare: string;
    approve: string;
    approvalAttempt: ApprovalAttempt | null;
    preview: CopyPreview | null;
  }
>();
/** Explicit new-copy consent, private preview and a distinct current approval.
 * An API response never transfers the source asset's prior approval. */
export function InstagramCopyReview({
  creativeVersionId,
  source,
  onApproved,
  requestIdentity,
}: {
  creativeVersionId: string;
  requestIdentity?: InstagramCopyRequestIdentity;
  source: { id: string; assetVersion: string };
  onApproved: (media: InstagramApprovedMedia) => void;
}) {
  const api = useWorkspaceApi(),
    workspace = useWorkspace();
  const scope = `${workspace.status}:${workspace.actorId}:${workspace.id}:${workspace.generation}:${creativeVersionId}:${source.id}:${source.assetVersion}`;
  const live = useRef(scope);
  live.current = scope;
  const mounted = useRef(false),
    requestGeneration = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      requestGeneration.current += 1;
    };
  }, []);
  const localIdentity = useRef(createInstagramCopyRequestIdentity());
  const identity = requestIdentity ?? localIdentity.current;
  const previousScope = useRef(scope),
    previousIdentity = useRef(identity),
    scopeEpoch = useRef(0);
  if (
    previousScope.current !== scope ||
    previousIdentity.current !== identity
  ) {
    previousScope.current = scope;
    previousIdentity.current = identity;
    scopeEpoch.current += 1;
    requestGeneration.current += 1;
  }
  let memory = requestMemory.get(identity);
  if (!memory || memory.scope !== scope) {
    memory = {
      scope,
      prepare: crypto.randomUUID(),
      approve: crypto.randomUUID(),
      approvalAttempt: null,
      preview: null,
    };
    requestMemory.set(identity, memory);
  }
  const keys = useRef(memory);
  keys.current = memory;
  const [, refreshPreview] = useState(0),
    [busyScope, setBusyScope] = useState<{
      scope: string;
      epoch: number;
    } | null>(null),
    [failure, setFailure] = useState<{
      scope: string;
      message: string;
      freshRequired?: boolean;
      freshApprovalRequired?: boolean;
    } | null>(null),
    [consent, setConsent] = useState<{
      epoch: number;
      scope: string;
      mediaId: string;
      sourceVersion: string;
    } | null>(null);
  const setState = (value: CopyPreview | null) => {
    keys.current.preview = value;
    refreshPreview((n) => n + 1);
  };
  const busy =
      busyScope?.scope === scope && busyScope.epoch === scopeEpoch.current,
    error = failure?.scope === scope ? failure.message : "",
    freshRequired = failure?.scope === scope && failure.freshRequired === true,
    freshApprovalRequired =
      failure?.scope === scope && failure.freshApprovalRequired === true,
    approvalLocked = keys.current.approvalAttempt?.scope === scope;
  const setBusy = (value: boolean) =>
    setBusyScope(value ? { scope, epoch: scopeEpoch.current } : null);
  const setError = (
    message: string,
    freshRequired = false,
    freshApprovalRequired = false,
  ) => setFailure({ scope, message, freshRequired, freshApprovalRequired });
  function startFresh() {
    if (busy || !freshRequired) return;
    keys.current.prepare = crypto.randomUUID();
    keys.current.approve = crypto.randomUUID();
    keys.current.approvalAttempt = null;
    keys.current.preview = null;
    setState(null);
    setViewed(false);
    setError("");
  }
  const current = keys.current.preview;
  const viewed =
    current !== null &&
    consent?.epoch === scopeEpoch.current &&
    consent.scope === scope &&
    consent.mediaId === current.media.id &&
    consent.sourceVersion === current.preview.sourceVersion;
  const setViewed = (value: boolean) =>
    setConsent(
      value && current
        ? {
            epoch: scopeEpoch.current,
            scope,
            mediaId: current.media.id,
            sourceVersion: current.preview.sourceVersion,
          }
        : null,
    );
  async function prepare() {
    if (busy || freshRequired || approvalLocked) return;
    const original = scope,
      generation = ++requestGeneration.current,
      valid = () =>
        mounted.current &&
        generation === requestGeneration.current &&
        live.current === original &&
        api.isCurrent?.() !== false;
    setBusy(true);
    setError("");
    setViewed(false);
    try {
      const result = z
        .discriminatedUnion("state", [
          z.object({ state: z.literal("ready"), media: mediaSchema }),
          z.object({ state: z.literal("pending"), preparationId: z.uuid() }),
        ])
        .parse(
          await api.request(
            `/api/workspaces/:workspaceId/creative/media/${encodeURIComponent(source.id)}/instagram-copy`,
            {
              method: "POST",
              headers: { "Idempotency-Key": keys.current.prepare },
              body: JSON.stringify({
                expectedVersion: Number(source.assetVersion),
                sourceCreativeVersionId: creativeVersionId,
                consent: "prepare_new_instagram_compatible_copy_v1",
              }),
            },
          ),
        );
      if (!valid()) return;
      if (result.state === "pending") {
        setState(null);
        setError(
          "This original copy request is still pending. Retry the same request.",
        );
        return;
      }
      const preview = previewSchema.parse(
        await api.request(
          `/api/workspaces/:workspaceId/creative/media/${encodeURIComponent(result.media.id)}/instagram-copy/approval?creativeVersionId=${encodeURIComponent(creativeVersionId)}`,
        ),
      );
      if (valid()) {
        keys.current.preview = {
          scope: original,
          media: result.media,
          preview,
        };
        setState(keys.current.preview);
      }
    } catch (cause) {
      if (valid())
        setError(
          cause instanceof z.ZodError
            ? "The copy response could not be verified. Retry the same preparation request."
            : cause instanceof Error
              ? cause.message
              : "The new copy is unavailable. Retry this original request.",
          cause instanceof ApiError &&
            cause.status === 409 &&
            cause.code === "STORAGE_CAPACITY" &&
            cause.fields?.copyPreparation === "fresh_request_required",
        );
    } finally {
      if (valid()) setBusy(false);
    }
  }
  async function reviewCurrentCopy() {
    if (!current || busy || !freshApprovalRequired) return;
    const original = scope,
      generation = ++requestGeneration.current,
      valid = () =>
        mounted.current &&
        generation === requestGeneration.current &&
        live.current === original &&
        api.isCurrent?.() !== false;
    setBusy(true);
    try {
      const preview = previewSchema.parse(
        await api.request(
          `/api/workspaces/:workspaceId/creative/media/${encodeURIComponent(current.media.id)}/instagram-copy/approval?creativeVersionId=${encodeURIComponent(creativeVersionId)}`,
        ),
      );
      if (!valid()) return;
      keys.current.approve = crypto.randomUUID();
      keys.current.approvalAttempt = null;
      keys.current.preview = { scope: original, media: current.media, preview };
      setState(keys.current.preview);
      setViewed(false);
      setError("");
    } catch (cause) {
      if (valid())
        setError(
          cause instanceof z.ZodError
            ? "Current copy details could not be verified. Retry viewing this original copy."
            : cause instanceof Error
              ? cause.message
              : "Current copy details are unavailable.",
          false,
          true,
        );
    } finally {
      if (valid()) setBusy(false);
    }
  }
  async function approve() {
    if (!current || !viewed || busy || freshApprovalRequired) return;
    const original = scope,
      generation = ++requestGeneration.current,
      valid = () =>
        mounted.current &&
        generation === requestGeneration.current &&
        live.current === original &&
        api.isCurrent?.() !== false;
    const attempt =
      keys.current.approvalAttempt?.scope === scope
        ? keys.current.approvalAttempt
        : {
            scope,
            key: keys.current.approve,
            media: current.media,
            body: {
              creativeVersionId,
              expectedVariantVersion: current.preview.variantVersion,
              expectedAnnotationRevisionId:
                current.preview.annotationRevisionId,
              expectedAnnotationHeadVersion:
                current.preview.annotationHeadVersion,
              expectedSourceVersion: current.preview.sourceVersion,
              consent: "approve_instagram_derived_copy_v1" as const,
            },
          };
    keys.current.approvalAttempt = attempt;
    setBusy(true);
    setError("");
    try {
      const result = z.object({ approvalId: z.uuid() }).parse(
        await api.request(
          `/api/workspaces/:workspaceId/creative/media/${encodeURIComponent(attempt.media.id)}/instagram-copy/approval`,
          {
            method: "POST",
            headers: { "Idempotency-Key": attempt.key },
            body: JSON.stringify(attempt.body),
          },
        ),
      );
      if (valid())
        onApproved({
          id: current.media.id,
          assetVersion: String(current.media.version),
          mime: "video/mp4",
          byteSize: current.media.bytes,
          durationMs: current.media.durationMs,
          derivedApprovalId: result.approvalId,
        });
    } catch (cause) {
      if (valid())
        setError(
          cause instanceof z.ZodError
            ? "The approval response could not be verified. Retry the original approval request."
            : cause instanceof Error
              ? cause.message
              : "The original approval request is unresolved. Retry that request.",
          false,
          cause instanceof ApiError &&
            cause.status === 409 &&
            cause.code === "CONFLICT" &&
            cause.fields?.copyApproval === "fresh_review_required",
        );
    } finally {
      if (valid()) setBusy(false);
    }
  }
  return (
    <section aria-label="Instagram compatible copy">
      <p>
        Prepare a new Instagram-compatible copy. This uses storage allowance.
        Review and approve the new video before scheduling; the source remains a
        separate asset.
      </p>
      <button
        type="button"
        disabled={
          busy ||
          freshRequired ||
          approvalLocked ||
          workspace.status !== "ready"
        }
        onClick={() => void prepare()}
      >
        {busy ? "Preparing…" : "Prepare new Instagram copy"}
      </button>
      {current && (
        <>
          <p>
            New copy · {current.media.version} · {current.media.bytes} bytes
          </p>
          {/* biome-ignore lint/a11y/useMediaCaption: No independently authored caption track exists for this approved video. */}
          <video
            controls
            aria-label="New Instagram copy"
            src={`/api/workspaces/${encodeURIComponent(workspace.id ?? "")}/creative/media/${encodeURIComponent(current.media.id)}/preview?version=${current.media.version}`}
          />
          <p>{current.preview.caption}</p>
          <label>
            <input
              type="checkbox"
              checked={viewed}
              onChange={(event) => setViewed(event.target.checked)}
            />
            I reviewed this new video and its caption and approve this exact
            copy for Instagram.
          </label>
          <button
            type="button"
            disabled={busy || !viewed || freshApprovalRequired}
            onClick={() => void approve()}
          >
            Approve and select new copy
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {freshApprovalRequired && (
        <button
          type="button"
          disabled={busy || workspace.status !== "ready"}
          onClick={() => void reviewCurrentCopy()}
        >
          Review current copy again
        </button>
      )}
      {freshRequired && (
        <>
          <p>
            This original request is closed. After freeing storage, explicitly
            start a fresh copy request.
          </p>
          <button
            type="button"
            disabled={busy || workspace.status !== "ready"}
            onClick={startFresh}
          >
            Start fresh copy request
          </button>
        </>
      )}
    </section>
  );
}
