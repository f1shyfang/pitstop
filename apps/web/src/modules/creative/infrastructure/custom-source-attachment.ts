import "server-only";
import { randomUUID } from "node:crypto";
import { appendAuditReturningId } from "@/lib/audit";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { hashCreativeInput } from "../application/creative-service";
import {
  type CustomSourceAttachmentCommand,
  CustomSourceAttachmentError,
  type CustomSourceAttachmentProjection,
  parseSavedCustomAttachmentSource,
} from "../application/custom-source-attachment";
import { registerCreativeAuditActions } from "./audit";
import { resolveCustomSourceAttachmentEvidence } from "./custom-source-attachment-evidence";
import { creativeSqlRows, creativeSqlStatement } from "./drizzle-sql-bridge";

type AttachmentRow = {
  id: string;
  workspace_id: string;
  creative_id: string;
  variant_id: string;
  created_by: string;
  request_key: string;
  request_digest: string;
  creative_version: number;
  variant_version: number;
  draft_input_hash: string;
  media_id: string;
  media_version: number;
  source_uploader_id: string;
  reservation_id: string;
  object_key: string;
  object_version: string;
  checksum_sha256: string;
  byte_size: string | number;
  mime: string;
  kind: "image" | "video";
  width: number;
  height: number;
  duration_ms: number | null;
  created_at: Date | string;
};
async function query<T>(
  tx: AppTx,
  statement: string,
  values: readonly unknown[] = [],
) {
  return creativeSqlRows<T>(
    await tx.execute(creativeSqlStatement(statement, values)),
  );
}
function project(row: AttachmentRow): CustomSourceAttachmentProjection {
  return {
    id: row.id,
    protocol: "creative_custom_attachment_v1",
    creativeId: row.creative_id,
    variantId: row.variant_id,
    source: {
      assetId: row.media_id,
      version: Number(row.media_version),
      kind: row.kind,
      mime: row.mime,
      bytes: Number(row.byte_size),
      width: row.width,
      height: row.height,
      durationMs: row.duration_ms,
    },
    attachedAt: new Date(row.created_at).toISOString(),
    distributionEligible: false,
  };
}
const conflict = () =>
  new CustomSourceAttachmentError(
    "CONFLICT",
    "The saved Custom draft or source changed. Reload before attaching.",
  );
const unavailable = () =>
  new CustomSourceAttachmentError(
    "PROVIDER_UNAVAILABLE",
    "This exact direct uploaded source is unavailable for attachment.",
  );
type Parent = {
  id: string;
  version: number;
  format_key: string;
  mode_key: string;
  archived_at: Date | null;
};
type Variant = {
  id: string;
  version: number;
  draft_input: Record<string, unknown>;
  draft_input_hash: string;
  lifecycle: string;
  submitted_input: unknown;
  input_hash: string | null;
  result_manifest: Record<string, unknown> | null;
  has_jobs: boolean;
};
async function parent(
  tx: AppTx,
  workspaceId: string,
  creativeId: string,
  lock = false,
) {
  const [row] = await query<Parent>(
    tx,
    `SELECT id,version,format_key,mode_key,archived_at FROM creative_creatives WHERE workspace_id=$1 AND id=$2${lock ? " FOR UPDATE" : ""}`,
    [workspaceId, creativeId],
  );
  if (!row)
    throw new CustomSourceAttachmentError("NOT_FOUND", "Creative not found.");
  return row;
}
async function variant(
  tx: AppTx,
  workspaceId: string,
  creativeId: string,
  variantId: string,
  lock = false,
) {
  const [row] = await query<Variant>(
    tx,
    `SELECT v.id,v.version,v.draft_input,v.draft_input_hash,v.lifecycle,v.submitted_input,v.input_hash,v.result_manifest,
    EXISTS(SELECT 1 FROM creative_jobs j WHERE j.workspace_id=v.workspace_id AND j.input_snapshot->>'variantId'=v.id::text) AS has_jobs
    FROM creative_variants v WHERE v.workspace_id=$1 AND v.creative_id=$2 AND v.id=$3${lock ? " FOR UPDATE OF v" : ""}`,
    [workspaceId, creativeId, variantId],
  );
  if (!row)
    throw new CustomSourceAttachmentError("NOT_FOUND", "Variant not found.");
  return row;
}
function validateDraft(
  c: Parent,
  v: Variant,
  command: CustomSourceAttachmentCommand,
) {
  if (
    c.archived_at ||
    c.format_key !== "custom" ||
    !["image", "video"].includes(c.mode_key) ||
    Number(c.version) !== command.expectedCreativeVersion ||
    Number(v.version) !== command.expectedVariantVersion ||
    v.lifecycle !== "draft" ||
    v.submitted_input !== null ||
    v.input_hash !== null ||
    v.result_manifest !== null ||
    v.has_jobs ||
    !/^[0-9a-f]{64}$/.test(v.draft_input_hash)
  )
    throw conflict();
  const source = parseSavedCustomAttachmentSource(v.draft_input);
  if (source.kind !== c.mode_key) throw conflict();
  return source;
}
export async function attachCustomSource(
  tx: AppTx,
  context: WorkspaceContext,
  creativeId: string,
  variantId: string,
  command: CustomSourceAttachmentCommand,
) {
  const workspaceId = context.workspaceId;
  const actorId = context.actor.userId;
  const digest = hashCreativeInput({ creativeId, variantId, ...command });
  const [receipt] = await query<AttachmentRow>(
    tx,
    `SELECT * FROM creative_custom_source_attachments WHERE workspace_id=$1 AND created_by=$2 AND request_key=$3`,
    [workspaceId, actorId, command.requestKey],
  );
  if (receipt) {
    if (
      receipt.request_digest !== digest ||
      receipt.creative_id !== creativeId ||
      receipt.variant_id !== variantId
    )
      throw conflict();
    return { customAttachment: project(receipt), replayed: true };
  }
  const initialParent = await parent(tx, workspaceId, creativeId);
  const initialVariant = await variant(tx, workspaceId, creativeId, variantId);
  const source = validateDraft(initialParent, initialVariant, command);
  // Source authority owns Billing-prefix/source lock order; parent locks follow it.
  const evidence = await resolveCustomSourceAttachmentEvidence(tx, {
    workspaceId,
    ...source,
  });
  if (
    !evidence ||
    evidence.workspaceId !== workspaceId ||
    evidence.mediaId !== source.mediaId ||
    evidence.version !== source.version ||
    evidence.kind !== source.kind ||
    (source.kind === "image" && evidence.durationMs !== null)
  )
    throw unavailable();
  const c = await parent(tx, workspaceId, creativeId, true);
  const v = await variant(tx, workspaceId, creativeId, variantId, true);
  const currentSource = validateDraft(c, v, command);
  if (
    v.draft_input_hash !== initialVariant.draft_input_hash ||
    hashCreativeInput(v.draft_input) !==
      hashCreativeInput(initialVariant.draft_input) ||
    hashCreativeInput(currentSource) !== hashCreativeInput(source)
  )
    throw conflict();
  const [existing] = await query<{ id: string }>(
    tx,
    `SELECT id FROM creative_custom_source_attachments WHERE workspace_id=$1 AND variant_id=$2`,
    [workspaceId, variantId],
  );
  if (existing) throw conflict();
  const id = randomUUID();
  registerCreativeAuditActions();
  const auditId = await appendAuditReturningId(tx, {
    workspaceId,
    actorUserId: actorId,
    actorKind: "user",
    action: "creative.custom_attachment.created",
    targetType: "creative_custom_attachment",
    targetId: id,
    metadata: {},
  });
  const [saved] = await query<AttachmentRow>(
    tx,
    `INSERT INTO creative_custom_source_attachments
    (id,workspace_id,creative_id,variant_id,created_by,request_key,request_digest,creative_version,variant_version,draft_input_hash,
      media_id,media_version,source_uploader_id,reservation_id,object_key,object_version,checksum_sha256,byte_size,mime,kind,width,height,duration_ms,rights_policy_version,birth_audit_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,1,$24) RETURNING *`,
    [
      id,
      workspaceId,
      creativeId,
      variantId,
      actorId,
      command.requestKey,
      digest,
      c.version,
      v.version,
      v.draft_input_hash,
      source.mediaId,
      source.version,
      evidence.sourceUploaderId,
      evidence.reservationId,
      evidence.objectKey,
      evidence.objectVersion,
      evidence.checksumSha256,
      evidence.bytes,
      evidence.mime,
      source.kind,
      evidence.width,
      evidence.height,
      evidence.durationMs,
      auditId,
    ],
  );
  if (!saved) throw conflict();
  const updated = await query<{ id: string }>(
    tx,
    `UPDATE creative_variants SET submitted_input=draft_input,input_hash=draft_input_hash,
    result_manifest=$4::jsonb,lifecycle='ready',version=version+1,updated_at=now()
    WHERE workspace_id=$1 AND creative_id=$2 AND id=$3 AND version=$5 AND lifecycle='draft' AND draft_input_hash=$6
      AND submitted_input IS NULL AND input_hash IS NULL RETURNING id`,
    [
      workspaceId,
      creativeId,
      variantId,
      JSON.stringify({ kind: "custom_attachment", attachmentId: id }),
      command.expectedVariantVersion,
      v.draft_input_hash,
    ],
  );
  if (updated.length !== 1) throw conflict();
  const updatedParent = await query<{ id: string }>(
    tx,
    `UPDATE creative_creatives SET version=version+1,updated_at=now(),updated_by=$3
    WHERE workspace_id=$1 AND id=$2 AND version=$4 AND archived_at IS NULL RETURNING id`,
    [workspaceId, creativeId, actorId, command.expectedCreativeVersion],
  );
  if (updatedParent.length !== 1) throw conflict();
  return { customAttachment: project(saved), replayed: false };
}
export async function readCustomSourceAttachment(
  tx: AppTx,
  context: WorkspaceContext,
  creativeId: string,
  variantId: string,
) {
  const workspaceId = context.workspaceId;
  const c = await parent(tx, workspaceId, creativeId);
  const v = await variant(tx, workspaceId, creativeId, variantId);
  const [row] = await query<AttachmentRow & { source_available: boolean }>(
    tx,
    `SELECT r.*,creative_csa_check_source(r) AS source_available FROM creative_custom_source_attachments r WHERE workspace_id=$1 AND creative_id=$2 AND variant_id=$3`,
    [workspaceId, creativeId, variantId],
  );
  if (!row)
    throw new CustomSourceAttachmentError(
      "NOT_FOUND",
      "Custom attachment not found.",
    );
  if (
    c.archived_at ||
    c.format_key !== "custom" ||
    v.lifecycle !== "ready" ||
    v.result_manifest?.kind !== "custom_attachment" ||
    v.result_manifest.attachmentId !== row.id ||
    v.input_hash !== row.draft_input_hash ||
    v.draft_input_hash !== row.draft_input_hash ||
    hashCreativeInput(v.submitted_input) !== hashCreativeInput(v.draft_input) ||
    !row.source_available
  )
    throw unavailable();
  const source = parseSavedCustomAttachmentSource(v.submitted_input);
  if (
    source.mediaId !== row.media_id ||
    source.version !== Number(row.media_version) ||
    source.kind !== row.kind ||
    c.mode_key !== row.kind
  )
    throw unavailable();
  // Retained reads verify exact original occupancy independently of the
  // current grant's authoring readiness. This never creates a read capability.
  return { customAttachment: project(row) };
}
