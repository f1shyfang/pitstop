import "server-only";
import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type {
  DraftEditResult,
  DraftSource,
  PlacementSnapshot,
} from "../contracts";
import { PublishingError } from "../domain/errors";
import {
  appendPublishingAudit,
  ensurePublishingAuditActionsRegistered,
} from "../infrastructure/audit";
import {
  publishingCommands,
  publishingPlacements,
} from "../infrastructure/schema";
import { hasImmutableHistory, isSavedOnlyPayload } from "./draft-edit";
import type { CreativePort, CreativeReadyMedia } from "./ports";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export type LinkedDraftInput = DraftSource & {
  requestKey: string;
  caption: string;
};
export type LinkedDraftPayload = DraftSource & {
  protocol:
    | "publishing.linked-generated-draft.v1"
    | "publishing.linked-content-draft.v1";
  distributionContentDigest?: string;
  caption: string;
};
export function isLinkedDraftPayload(
  value: unknown,
): value is LinkedDraftPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    ((v.protocol === "publishing.linked-generated-draft.v1" &&
      Object.keys(v).sort().join(",") ===
        "assetVersion,caption,creativeVersionId,mediaId,protocol") ||
      (v.protocol === "publishing.linked-content-draft.v1" &&
        Object.keys(v).sort().join(",") ===
          "assetVersion,caption,creativeVersionId,distributionContentDigest,distributionRevisionId,mediaId,protocol" &&
        typeof v.distributionRevisionId === "string" &&
        uuid.test(v.distributionRevisionId) &&
        typeof v.distributionContentDigest === "string" &&
        /^[a-f0-9]{64}$/.test(v.distributionContentDigest))) &&
    typeof v.caption === "string" &&
    v.caption.length <= 5000 &&
    typeof v.creativeVersionId === "string" &&
    uuid.test(v.creativeVersionId) &&
    typeof v.mediaId === "string" &&
    uuid.test(v.mediaId) &&
    typeof v.assetVersion === "string" &&
    /^[1-9][0-9]{0,9}$/.test(v.assetVersion)
  );
}
function conflict(): never {
  throw new PublishingError(
    "CONFLICT",
    "This linked draft changed or already has immutable publishing history.",
  );
}
function normalize(input: LinkedDraftInput): LinkedDraftInput {
  const value = {
    ...input,
    requestKey: input.requestKey.toLowerCase(),
    creativeVersionId: input.creativeVersionId.toLowerCase(),
    mediaId: input.mediaId.toLowerCase(),
    ...(input.distributionRevisionId
      ? { distributionRevisionId: input.distributionRevisionId.toLowerCase() }
      : {}),
  };
  if (
    !uuid.test(value.requestKey) ||
    (value.distributionRevisionId !== undefined &&
      !uuid.test(value.distributionRevisionId)) ||
    !isLinkedDraftPayload({
      protocol: "publishing.linked-generated-draft.v1",
      caption: value.caption,
      creativeVersionId: value.creativeVersionId,
      mediaId: value.mediaId,
      assetVersion: value.assetVersion,
    })
  )
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Linked draft source is invalid.",
    );
  return value;
}
function digest(
  context: WorkspaceContext,
  kind: string,
  input: LinkedDraftInput,
  edit?: { id: string; expectedRevision: number },
) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "publishing.linked-generated-draft.v1",
        context.workspaceId,
        context.actor.userId,
        kind,
        input.requestKey,
        input.creativeVersionId,
        input.mediaId,
        input.assetVersion,
        input.caption,
        edit?.id ?? null,
        edit?.expectedRevision ?? null,
        ...(input.distributionRevisionId ? [input.distributionRevisionId] : []),
      ]),
    )
    .digest("hex");
}
async function replay(
  tx: AppTx,
  context: WorkspaceContext,
  key: string,
  hash: string,
  edit?: { id: string; expectedRevision: number },
): Promise<DraftEditResult | null> {
  const [receipt] = await tx
    .select()
    .from(publishingCommands)
    .where(
      and(
        eq(publishingCommands.workspaceId, context.workspaceId),
        eq(publishingCommands.commandKey, key),
      ),
    )
    .limit(1);
  if (!receipt) return null;
  const result = receipt.response as Partial<DraftEditResult> | null;
  if (
    receipt.commandDigest !== hash ||
    !result ||
    Object.keys(result).sort().join(",") !== "id,revision,state" ||
    typeof result.id !== "string" ||
    !uuid.test(result.id) ||
    result.state !== "draft" ||
    result.revision !== (edit ? edit.expectedRevision + 1 : 1) ||
    (edit && result.id !== edit.id)
  )
    return conflict();
  return result as DraftEditResult;
}
async function record(
  tx: AppTx,
  context: WorkspaceContext,
  key: string,
  hash: string,
  result: DraftEditResult,
) {
  ensurePublishingAuditActionsRegistered();
  await appendPublishingAudit(tx, {
    workspaceId: context.workspaceId,
    actorUserId: context.actor.userId,
    actorKind: "user",
    action: "publishing.placement.changed",
    targetType: "placement",
    targetId: result.id,
    metadata: { state: "draft" },
  });
  await tx.insert(publishingCommands).values({
    workspaceId: context.workspaceId,
    commandKey: key,
    commandDigest: hash,
    response: result,
  });
}
/** Source configuration is resolved lazily, after current membership and original command replay. */
export async function validateLinkedDraftSource(
  tx: AppTx,
  context: WorkspaceContext,
  input: DraftSource & { caption: string },
  creative: Pick<CreativePort, "loadReadyVersion">,
) {
  const media = await creative.loadReadyVersion(
    tx,
    { kind: "user", actor: context.actor, workspace: context },
    {
      creativeVersionId: input.creativeVersionId,
      ...(input.distributionRevisionId
        ? { distributionRevisionId: input.distributionRevisionId }
        : {}),
      assetId: input.mediaId,
      assetVersion: input.assetVersion,
      requiredUsage: "publishing_video",
    },
  );
  return assertLinkedDraftSource(context, input, media);
}
export function assertLinkedDraftSource(
  context: WorkspaceContext,
  input: DraftSource & { caption: string },
  media: CreativeReadyMedia,
) {
  if (
    media.workspaceId !== context.workspaceId ||
    media.creativeVersionId !== input.creativeVersionId ||
    media.mediaId !== input.mediaId ||
    media.assetVersion !== input.assetVersion ||
    typeof media.originalCaption !== "string"
  )
    throw new PublishingError(
      "PROVIDER_UNAVAILABLE",
      "The original generated source is unavailable for this draft.",
    );
  if (input.distributionRevisionId) {
    if (
      !media.distributionRevision ||
      media.distributionRevision.id !== input.distributionRevisionId ||
      media.distributionRevision.caption !== input.caption ||
      !/^[a-f0-9]{64}$/.test(media.distributionRevision.contentDigest)
    )
      throw new PublishingError(
        "CONFLICT",
        "The selected distribution content changed.",
      );
    return media;
  }
  if (media.originalCaption !== input.caption)
    throw new PublishingError(
      "VALIDATION_ERROR",
      "A linked draft must use its generated source's original caption.",
    );
  return media;
}
async function lockDraftForSourceEdit(
  tx: AppTx,
  context: WorkspaceContext,
  id: string,
  expectedRevision: number,
) {
  if (
    !uuid.test(id) ||
    !Number.isInteger(expectedRevision) ||
    expectedRevision < 1 ||
    expectedRevision > 2_147_483_646
  )
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Linked draft revision is invalid.",
    );
  const [placement] = await tx
    .select()
    .from(publishingPlacements)
    .where(
      and(
        eq(publishingPlacements.workspaceId, context.workspaceId),
        eq(publishingPlacements.id, id),
      ),
    )
    .for("update")
    .limit(1);
  if (!placement)
    throw new PublishingError("NOT_FOUND", "Draft was not found.");
  if (
    placement.state !== "draft" ||
    placement.currentRevision !== expectedRevision ||
    placement.approvedDigest !== null ||
    placement.automationRequested ||
    placement.reason !== null ||
    (!isLinkedDraftPayload(placement.draftPayload) &&
      !isSavedOnlyPayload(placement.draftPayload)) ||
    (await hasImmutableHistory(tx, context.workspaceId, id))
  )
    return conflict();
  return placement;
}
export async function lockUnreviewedLinkedDraft(
  tx: AppTx,
  context: WorkspaceContext,
  id: string,
  expectedRevision: number,
) {
  const placement = await lockDraftForSourceEdit(
    tx,
    context,
    id,
    expectedRevision,
  );
  if (!isLinkedDraftPayload(placement.draftPayload)) return conflict();
  return { placement, payload: placement.draftPayload };
}
/** A later draft CAS revision is not reschedule history: prove this is its only pending review. */
export async function isFirstLinkedDraftReview(
  tx: AppTx,
  context: WorkspaceContext,
  placement: typeof publishingPlacements.$inferSelect,
  snapshot: PlacementSnapshot,
): Promise<boolean> {
  const payload = placement.draftPayload;
  if (
    !isLinkedDraftPayload(payload) ||
    placement.state !== "draft" ||
    placement.automationRequested ||
    placement.approvedDigest !== null ||
    placement.reason !== null ||
    placement.currentRevision < 2 ||
    payload.creativeVersionId !== snapshot.creativeVersionId ||
    payload.mediaId !== snapshot.mediaId ||
    payload.assetVersion !== snapshot.assetVersion ||
    payload.caption !== snapshot.caption ||
    payload.distributionRevisionId !== snapshot.distributionRevisionId ||
    payload.distributionContentDigest !== snapshot.distributionContentDigest
  )
    return false;
  const result = await tx.execute(sql`SELECT
    EXISTS (SELECT 1 FROM publishing_placement_snapshots WHERE workspace_id=${context.workspaceId} AND placement_id=${placement.id} AND revision<>${placement.currentRevision}) OR
    EXISTS (SELECT 1 FROM publishing_review_retentions WHERE workspace_id=${context.workspaceId} AND placement_id=${placement.id} AND revision<>${placement.currentRevision}) OR
    EXISTS (SELECT 1 FROM publishing_reviews WHERE workspace_id=${context.workspaceId} AND placement_id=${placement.id}) OR
    EXISTS (SELECT 1 FROM publishing_jobs WHERE workspace_id=${context.workspaceId} AND placement_id=${placement.id}) OR
    EXISTS (SELECT 1 FROM publishing_attempts WHERE workspace_id=${context.workspaceId} AND placement_id=${placement.id}) OR
    EXISTS (SELECT 1 FROM publishing_operation_headers WHERE workspace_id=${context.workspaceId} AND placement_id=${placement.id}) OR
    EXISTS (SELECT 1 FROM publishing_allowance_reservations WHERE workspace_id=${context.workspaceId} AND placement_id=${placement.id}) OR
    EXISTS (SELECT 1 FROM publishing_settlements WHERE workspace_id=${context.workspaceId} AND placement_id=${placement.id}) OR
    EXISTS (SELECT 1 FROM publishing_feed_events WHERE workspace_id=${context.workspaceId} AND placement_id=${placement.id}) AS found`);
  const row = Array.isArray(result)
    ? result[0]
    : (result as { rows: Array<{ found: boolean }> }).rows[0];
  return row?.found === false;
}
/** Run after the workspace mutation lock and current membership check.
 * Caption drafts may later acquire a source and enter the same first review as linked drafts. */
export async function createCaptionDraft(
  tx: AppTx,
  context: WorkspaceContext,
  raw: { requestKey: string; caption: string },
): Promise<DraftEditResult> {
  const key = raw.requestKey.toLowerCase();
  if (
    !uuid.test(key) ||
    typeof raw.caption !== "string" ||
    raw.caption.length > 5000
  )
    throw new PublishingError(
      "VALIDATION_ERROR",
      "The caption or draft request key is invalid.",
    );
  const workspaceId = context.workspaceId.toLowerCase();
  const creator = context.actor.userId;
  const draftPayload = {
    caption: raw.caption,
    creativeVersionId: null,
    mediaId: null,
  };
  const hash = createHash("sha256")
    .update(
      JSON.stringify([
        "publishing.caption-draft.v1",
        workspaceId,
        creator,
        key,
        raw.caption,
      ]),
    )
    .digest("hex");
  const prior = await replay(tx, context, key, hash);
  const [existing] = await tx
    .select({
      id: publishingPlacements.id,
      creator: publishingPlacements.createdBy,
      digest: publishingPlacements.requestDigest,
    })
    .from(publishingPlacements)
    .where(
      and(
        eq(publishingPlacements.workspaceId, workspaceId),
        eq(publishingPlacements.requestKey, key),
      ),
    )
    .limit(1);
  if (prior || existing) {
    if (existing?.creator === creator) {
      if (prior?.id === existing.id && existing.digest === hash) return prior;
      // Older creations persisted only the payload digest. Replaying that
      // original response must not add a command or manufacture review proof.
      if (
        !prior &&
        existing.digest ===
          createHash("sha256")
            .update(JSON.stringify(draftPayload))
            .digest("hex")
      )
        return { id: existing.id, state: "draft", revision: 1 };
    }
    throw new PublishingError(
      "CONFLICT",
      "This draft request does not match its original creation.",
    );
  }
  const [created] = await tx
    .insert(publishingPlacements)
    .values({
      workspaceId,
      requestKey: key,
      requestDigest: hash,
      draftPayload,
      createdBy: creator,
    })
    .returning({ id: publishingPlacements.id });
  if (!created) throw new Error("Publishing draft was not persisted.");
  const result: DraftEditResult = {
    id: created.id,
    state: "draft",
    revision: 1,
  };
  await record(tx, context, key, hash, result);
  return result;
}

export async function createLinkedDraft(
  tx: AppTx,
  context: WorkspaceContext,
  raw: LinkedDraftInput,
  creative: Pick<CreativePort, "loadReadyVersion">,
): Promise<DraftEditResult> {
  const input = normalize(raw),
    hash = digest(context, "create", input);
  const prior = await replay(tx, context, input.requestKey, hash);
  if (prior) return prior;
  const [collision] = await tx
    .select({ id: publishingPlacements.id })
    .from(publishingPlacements)
    .where(
      and(
        eq(publishingPlacements.workspaceId, context.workspaceId),
        eq(publishingPlacements.requestKey, input.requestKey),
      ),
    )
    .limit(1);
  if (collision) return conflict();
  const source = await validateLinkedDraftSource(tx, context, input, creative);
  const [placement] = await tx
    .insert(publishingPlacements)
    .values({
      workspaceId: context.workspaceId,
      requestKey: input.requestKey,
      requestDigest: hash,
      createdBy: context.actor.userId,
      draftPayload: {
        protocol: input.distributionRevisionId
          ? "publishing.linked-content-draft.v1"
          : "publishing.linked-generated-draft.v1",
        ...(input.distributionRevisionId
          ? {
              distributionRevisionId: input.distributionRevisionId,
              distributionContentDigest:
                source.distributionRevision!.contentDigest,
            }
          : {}),
        caption: input.caption,
        creativeVersionId: input.creativeVersionId,
        mediaId: input.mediaId,
        assetVersion: input.assetVersion,
      } satisfies LinkedDraftPayload,
    })
    .returning({ id: publishingPlacements.id });
  if (!placement) return conflict();
  const result: DraftEditResult = {
    id: placement.id,
    state: "draft",
    revision: 1,
  };
  await record(tx, context, input.requestKey, hash, result);
  return result;
}
export async function editLinkedDraft(
  tx: AppTx,
  context: WorkspaceContext,
  id: string,
  expectedRevision: number,
  raw: LinkedDraftInput,
  creative: Pick<CreativePort, "loadReadyVersion">,
): Promise<DraftEditResult> {
  const input = normalize(raw),
    edit = { id: id.toLowerCase(), expectedRevision },
    hash = digest(context, "edit", input, edit);
  const prior = await replay(tx, context, input.requestKey, hash, edit);
  if (prior) return prior;
  await lockDraftForSourceEdit(tx, context, edit.id, expectedRevision);
  const source = await validateLinkedDraftSource(tx, context, input, creative);
  const [updated] = await tx
    .update(publishingPlacements)
    .set({
      draftPayload: {
        protocol: input.distributionRevisionId
          ? "publishing.linked-content-draft.v1"
          : "publishing.linked-generated-draft.v1",
        ...(input.distributionRevisionId
          ? {
              distributionRevisionId: input.distributionRevisionId,
              distributionContentDigest:
                source.distributionRevision!.contentDigest,
            }
          : {}),
        caption: input.caption,
        creativeVersionId: input.creativeVersionId,
        mediaId: input.mediaId,
        assetVersion: input.assetVersion,
      } satisfies LinkedDraftPayload,
      currentRevision: expectedRevision + 1,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(publishingPlacements.workspaceId, context.workspaceId),
        eq(publishingPlacements.id, edit.id),
        eq(publishingPlacements.currentRevision, expectedRevision),
        eq(publishingPlacements.state, "draft"),
      ),
    )
    .returning({ id: publishingPlacements.id });
  if (!updated) return conflict();
  const result: DraftEditResult = {
    id: edit.id,
    state: "draft",
    revision: expectedRevision + 1,
  };
  await record(tx, context, input.requestKey, hash, result);
  return result;
}
