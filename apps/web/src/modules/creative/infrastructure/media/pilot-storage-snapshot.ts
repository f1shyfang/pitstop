import "server-only";

import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type {
  PilotOpeningCollector,
  PilotOpeningCollectorId,
  PilotOpeningCursor,
  PilotOpeningEntry,
  PilotOpeningMeterResult,
  PilotOpeningScanPermit,
  PilotOpeningSourceKind,
} from "@/modules/billing/application/pilot-ports";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import {
  assertPilotOpeningScanPermit,
  createPilotOpeningCursor,
  PilotOpeningScanError,
  readPilotOpeningCursor,
} from "@/modules/billing/infrastructure/pilot-repository";
import { mediaDeleteBindingSha256 } from "./media-quota-evidence";

const COLLECTOR_ID =
  "creative.storage.v1" as const satisfies PilotOpeningCollectorId;
const METER = "storage.bytes" as const;
const PAGE_SIZE = 200;
const MAX_ENTRIES = 10_000;
type Stage = Extract<
  PilotOpeningSourceKind,
  "creative_media" | "creative_media_effect" | "creative_job"
>;
type DbResult<T> = { rows?: T[] } | T[];
const unresolvedLowerBoundKinds = new WeakMap<object, "used" | "held">();

type MediaRow = {
  id: string;
  workspace_id: string;
  created_by: string;
  object_key: string;
  source_job_id: string | null;
  reservation_id: string | null;
  context: string;
  declared_bytes: string;
  byte_size: string | null;
  storage_version: string | null;
  multipart_state: string;
  media_version: number;
  recovery_fence: string;
  recovery_lease_until: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
  status: string;
  upload_state: string;
  quota_state: string;
  legacy_id: string | null;
  legacy_actor_id: string | null;
  legacy_upload_id: string | null;
  legacy_reservation_key: string | null;
  legacy_account_id: string | null;
  requested_bytes: string | null;
  actual_bytes: string | null;
  legacy_state: string | null;
  deletion_id: string | null;
  deleted_bytes: string | null;
  deletion_evidence_id: string | null;
  delete_effect_id: string | null;
  delete_actor_id: string | null;
  delete_reservation_key: string | null;
  delete_object_key: string | null;
  delete_object_version: string | null;
  delete_multipart_upload_id: string | null;
  delete_provider_request_id: string | null;
  delete_command_binding_sha256: string | null;
  delete_outcome: string | null;
  delete_legacy_actor_id: string | null;
  delete_legacy_reservation_key: string | null;
  delete_audit_id: string | null;
  source_job_output_state: string | null;
  source_job_output_bytes: string | null;
  source_job_output_reservation_id: string | null;
};
type EffectRow = {
  id: string;
  workspace_id: string;
  media_created_by: string;
  media_object_key: string;
  media_id: string;
  actor_id: string;
  effect_kind: string;
  reservation_key: string;
  object_key: string;
  object_version: string | null;
  multipart_upload_id: string | null;
  provider_request_id: string | null;
  command_binding_sha256: string;
  outcome: string;
  recovery_fence: string;
  lease_until: string | null;
  confirmed_at: string | null;
  created_at: string;
  updated_at: string;
  media_storage_version: string | null;
  media_byte_size: string | null;
  media_status: string;
  media_upload_state: string;
  media_quota_state: string;
  legacy_id: string | null;
  legacy_actor_id: string | null;
  legacy_upload_id: string | null;
  legacy_reservation_key: string | null;
  legacy_account_id: string | null;
  legacy_state: string | null;
  requested_bytes: string | null;
  actual_bytes: string | null;
  deletion_evidence_id: string | null;
  deletion_bytes: string | null;
  delete_audit_id: string | null;
  delete_legacy_actor_id: string | null;
  delete_legacy_reservation_key: string | null;
};
type JobRow = {
  id: string;
  operation: string;
  execution_state: string;
  settlement_state: string;
  output_quota_reservation_id: string | null;
  output_quota_key: string | null;
  output_quota_bytes: string | null;
  output_quota_state: string;
  legacy_id: string | null;
  legacy_actor_id: string | null;
  legacy_upload_id: string | null;
  legacy_reservation_key: string | null;
  legacy_account_id: string | null;
  legacy_requested_bytes: string | null;
  legacy_actual_bytes: string | null;
  legacy_state: string | null;
  output_media_count: string;
  output_media_id: string | null;
  job_version: number;
  created_at: string;
  updated_at: string;
};

function rows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  const returned = (result as DbResult<T> | null)?.rows;
  return Array.isArray(returned) ? returned : [];
}

function sha256(value: unknown): string {
  return createHash("sha256")
    .update(canonicalJson(value), "utf8")
    .digest("hex");
}

function hashEntries(entries: readonly PilotOpeningEntry[]): string {
  return createHash("sha256")
    .update(
      entries
        .map((entry) => `${entry.ordinal}:${entry.backingHash}`)
        .join("\n"),
      "utf8",
    )
    .digest("hex");
}

function hashSourceSummary(entries: readonly PilotOpeningEntry[]): string {
  const sourceRows = entries.map((entry) =>
    [
      entry.sourceKind,
      entry.sourceId,
      entry.sourceFingerprint,
      entry.sourceVersion,
    ]
      .map((value) => `${Buffer.byteLength(value, "utf8")}:${value}`)
      .join(""),
  );
  return createHash("sha256")
    .update(sourceRows.join("\n"), "utf8")
    .digest("hex");
}

function makeEntry(input: {
  ordinal: number;
  sourceKind: Stage;
  sourceId: string;
  source: unknown;
  backing: unknown;
  classification: "used" | "held" | "released" | "unresolved";
  resourceId: string | null;
  quantity: string | null;
  knownLowerBound: string;
  lowerBoundKind?: "used" | "held";
}): PilotOpeningEntry {
  const base = {
    ordinal: input.ordinal,
    sourceKind: input.sourceKind,
    sourceId: input.sourceId,
    sourceFingerprint: sha256(input.source),
    sourceVersion: sha256(input.source),
    backingHash: sha256(input.backing),
  };
  if (input.classification === "unresolved") {
    const entry: PilotOpeningEntry = {
      ...base,
      classification: "unresolved",
      resource: input.resourceId
        ? { kind: "creative_media", id: input.resourceId }
        : null,
      quantity: null,
      knownLowerBound: input.knownLowerBound,
    };
    if (input.lowerBoundKind && BigInt(input.knownLowerBound) > 0n)
      unresolvedLowerBoundKinds.set(entry, input.lowerBoundKind);
    return entry;
  }
  if (!input.resourceId || input.quantity === null)
    throw new Error(
      "A counted Creative capacity entry needs a real media identity and quantity.",
    );
  return {
    ...base,
    classification: input.classification,
    resource: { kind: "creative_media", id: input.resourceId },
    quantity: input.quantity,
    knownLowerBound: input.knownLowerBound,
  };
}

async function readMediaPage(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  afterId: string | null,
  limit: number,
) {
  return rows<MediaRow>(
    await tx.execute(sql`
    SELECT m.id, m.workspace_id, m.created_by, m.object_key, m.source_job_id, m.reservation_id, m.context,
      m.declared_bytes::text, m.byte_size::text, m.storage_version, m.multipart_state,
      m.version AS media_version, m.recovery_fence::text,
      m.recovery_lease_until::text AS recovery_lease_until,
      m.expires_at::text AS expires_at, m.created_at::text AS created_at,
      m.updated_at::text AS updated_at,
      m.status, m.upload_state, m.quota_state,
      q.id::text AS legacy_id, q.actor_id AS legacy_actor_id,
      q.upload_id AS legacy_upload_id, q.reservation_key AS legacy_reservation_key,
      q.account_id::text AS legacy_account_id,
      q.requested_bytes::text, q.actual_bytes::text, q.state AS legacy_state,
      d.id::text AS deletion_id, d.deleted_bytes::text, d.evidence_id AS deletion_evidence_id,
      de.id::text AS delete_effect_id, de.actor_id AS delete_actor_id,
      de.reservation_key AS delete_reservation_key, de.object_key AS delete_object_key,
      de.object_version AS delete_object_version, de.multipart_upload_id AS delete_multipart_upload_id,
      de.provider_request_id AS delete_provider_request_id,
      de.command_binding_sha256 AS delete_command_binding_sha256,
      de.outcome AS delete_outcome,
      de.recovery_lease_until::text AS delete_lease_until,
      de.confirmed_at::text AS delete_confirmed_at,
      de.created_at::text AS delete_created_at, de.updated_at::text AS delete_updated_at,
      q.actor_id AS delete_legacy_actor_id, q.reservation_key AS delete_legacy_reservation_key,
      (SELECT a.id::text FROM identity_audit_events a
        WHERE a.workspace_id=m.workspace_id AND a.actor_user_id IS NULL
          AND a.actor_kind='system' AND a.action='creative.media.quota_terminal'
          AND a.target_type='media' AND a.target_id=m.id::text
          AND a.metadata->>'operation_id'=de.id::text
          AND a.metadata->>'evidence_id'=d.evidence_id
          AND a.metadata->>'initiator_id'=m.created_by::text
          AND a.metadata->>'outcome'='deleted'
        ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS delete_audit_id,
      j.output_quota_state AS source_job_output_state,
      j.output_quota_bytes::text AS source_job_output_bytes,
      j.output_quota_reservation_id AS source_job_output_reservation_id
    FROM creative_media m
    LEFT JOIN billing_media_quota_reservations q
      ON q.workspace_id=m.workspace_id AND q.id::text=m.reservation_id
    LEFT JOIN billing_media_quota_deletions d
      ON d.workspace_id=q.workspace_id AND d.reservation_id=q.id
    LEFT JOIN creative_media_effects de
      ON de.workspace_id=m.workspace_id AND de.media_id=m.id AND de.id::text=d.evidence_id
      AND de.effect_kind='delete' AND de.outcome='deleted'
    LEFT JOIN creative_jobs j
      ON j.workspace_id=m.workspace_id AND j.id=m.source_job_id
    WHERE m.workspace_id=${permit.workspaceId}
      AND (${afterId}::uuid IS NULL OR m.id > ${afterId}::uuid)
    ORDER BY m.id ASC LIMIT ${limit}
  `),
  );
}

async function readEffectPage(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  afterId: string | null,
  limit: number,
) {
  return rows<EffectRow>(
    await tx.execute(sql`
    SELECT e.id, e.workspace_id, m.created_by AS media_created_by, m.object_key AS media_object_key,
      e.media_id, e.actor_id, e.effect_kind, e.reservation_key,
      e.object_key, e.object_version, e.multipart_upload_id, e.provider_request_id,
      e.command_binding_sha256, e.outcome, e.recovery_fence::text,
      e.recovery_lease_until::text AS lease_until,
      e.confirmed_at::text AS confirmed_at,
      e.created_at::text AS created_at, e.updated_at::text AS updated_at,
      m.storage_version AS media_storage_version, m.byte_size::text AS media_byte_size,
      m.status AS media_status, m.upload_state AS media_upload_state, m.quota_state AS media_quota_state,
      q.id::text AS legacy_id, q.actor_id AS legacy_actor_id,
      q.upload_id AS legacy_upload_id, q.reservation_key AS legacy_reservation_key,
      q.account_id::text AS legacy_account_id,
      q.state AS legacy_state, q.requested_bytes::text, q.actual_bytes::text,
      q.actor_id AS delete_legacy_actor_id, q.reservation_key AS delete_legacy_reservation_key,
      d.evidence_id AS deletion_evidence_id, d.deleted_bytes::text AS deletion_bytes,
      (SELECT a.id::text FROM identity_audit_events a
        WHERE a.workspace_id=m.workspace_id AND a.actor_user_id IS NULL
          AND a.actor_kind='system' AND a.action='creative.media.quota_terminal'
          AND a.target_type='media' AND a.target_id=m.id::text
          AND a.metadata->>'operation_id'=e.id::text
          AND a.metadata->>'evidence_id'=e.id::text
          AND a.metadata->>'initiator_id'=m.created_by::text
          AND a.metadata->>'outcome'='deleted'
        ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS delete_audit_id
    FROM creative_media_effects e
    JOIN creative_media m ON m.workspace_id=e.workspace_id AND m.id=e.media_id
    LEFT JOIN billing_media_quota_reservations q
      ON q.workspace_id=m.workspace_id AND q.id::text=m.reservation_id
    LEFT JOIN billing_media_quota_deletions d
      ON d.workspace_id=q.workspace_id AND d.reservation_id=q.id
      AND d.evidence_id=e.id::text
    WHERE e.workspace_id=${permit.workspaceId}
      AND (${afterId}::uuid IS NULL OR e.id > ${afterId}::uuid)
    ORDER BY e.id ASC LIMIT ${limit}
  `),
  );
}

async function readJobPage(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  afterId: string | null,
  limit: number,
) {
  return rows<JobRow>(
    await tx.execute(sql`
    SELECT j.id, j.operation, j.execution_state, j.settlement_state,
      j.output_quota_reservation_id, j.output_quota_key,
      j.output_quota_bytes::text, j.output_quota_state,
      q.id::text AS legacy_id, q.actor_id AS legacy_actor_id,
      q.upload_id AS legacy_upload_id, q.reservation_key AS legacy_reservation_key,
      q.account_id::text AS legacy_account_id,
      q.requested_bytes::text AS legacy_requested_bytes,
      q.actual_bytes::text AS legacy_actual_bytes, q.state AS legacy_state,
      (SELECT count(*)::text FROM creative_media m
        WHERE m.workspace_id=j.workspace_id AND m.source_job_id=j.id) AS output_media_count,
      (SELECT min(m.id::text) FROM creative_media m
        WHERE m.workspace_id=j.workspace_id AND m.source_job_id=j.id) AS output_media_id
      , j.version AS job_version, j.created_at::text AS created_at, j.updated_at::text AS updated_at
    FROM creative_jobs j
    LEFT JOIN billing_media_quota_reservations q
      ON q.workspace_id=j.workspace_id AND q.id::text=j.output_quota_reservation_id
    WHERE j.workspace_id=${permit.workspaceId} AND j.output_quota_state <> 'none'
      AND (${afterId}::uuid IS NULL OR j.id > ${afterId}::uuid)
    ORDER BY j.id ASC LIMIT ${limit}
  `),
  );
}

function mediaEntry(row: MediaRow, ordinal: number): PilotOpeningEntry {
  const measured =
    row.storage_version !== null &&
    row.byte_size !== null &&
    /^\d+$/.test(row.byte_size) &&
    row.upload_state === "complete";
  const bytes = measured && row.byte_size !== null ? BigInt(row.byte_size) : 0n;
  const jobProof =
    row.source_job_output_state === "committed" &&
    row.source_job_output_reservation_id === row.reservation_id &&
    row.source_job_output_bytes === row.byte_size &&
    row.legacy_id === row.reservation_id &&
    row.legacy_state === "committed" &&
    row.actual_bytes === row.byte_size;
  const deleteProof = Boolean(
    row.deletion_id &&
      row.deletion_evidence_id === row.delete_effect_id &&
      row.delete_effect_id &&
      row.delete_actor_id &&
      row.delete_actor_id === row.created_by &&
      row.delete_legacy_actor_id === row.delete_actor_id &&
      row.delete_reservation_key &&
      row.delete_legacy_reservation_key === row.delete_reservation_key &&
      row.delete_object_key === row.object_key &&
      row.delete_object_version &&
      row.delete_provider_request_id &&
      row.delete_command_binding_sha256 &&
      row.delete_outcome === "deleted" &&
      row.delete_audit_id &&
      row.delete_object_version === row.storage_version &&
      row.deleted_bytes === row.actual_bytes &&
      row.legacy_state === "committed" &&
      row.actual_bytes === row.byte_size &&
      row.delete_command_binding_sha256 ===
        mediaDeleteBindingSha256({
          workspaceId: row.workspace_id,
          uploadId: row.id,
          actorId: row.delete_actor_id,
          reservationKey: row.delete_reservation_key,
          objectKey: row.delete_object_key,
          objectVersion: row.delete_object_version,
          multipartUploadId: row.delete_multipart_upload_id,
        }),
  );
  const consistentBacking =
    (row.legacy_state === "committed" && row.actual_bytes === row.byte_size) ||
    jobProof;
  const source = {
    id: row.id,
    createdBy: row.created_by,
    objectKey: row.object_key,
    sourceJobId: row.source_job_id,
    reservationId: row.reservation_id,
    context: row.context,
    declaredBytes: row.declared_bytes,
    byteSize: row.byte_size,
    storageVersion: row.storage_version,
    multipartState: row.multipart_state,
    version: row.media_version,
    recoveryFence: row.recovery_fence,
    recoveryLeaseUntil: row.recovery_lease_until,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    status: row.status,
    uploadState: row.upload_state,
    quotaState: row.quota_state,
  };
  const backing = {
    legacyReservationId: row.legacy_id,
    legacyActorId: row.legacy_actor_id,
    legacyUploadId: row.legacy_upload_id,
    legacyReservationKey: row.legacy_reservation_key,
    legacyAccountId: row.legacy_account_id,
    requestedBytes: row.requested_bytes,
    actualBytes: row.actual_bytes,
    legacyState: row.legacy_state,
    deletionId: row.deletion_id,
    deletionEvidenceId: row.deletion_evidence_id,
    deleteEffectId: row.delete_effect_id,
    deleteAuditId: row.delete_audit_id,
    deleteLeaseUntil: row.delete_lease_until,
    deleteConfirmedAt: row.delete_confirmed_at,
    deleteCreatedAt: row.delete_created_at,
    deleteUpdatedAt: row.delete_updated_at,
    sourceJobOutputState: row.source_job_output_state,
    sourceJobOutputBytes: row.source_job_output_bytes,
    sourceJobOutputReservationId: row.source_job_output_reservation_id,
  };
  if (deleteProof && row.actual_bytes && BigInt(row.actual_bytes) > 0n)
    return makeEntry({
      ordinal,
      sourceKind: "creative_media",
      sourceId: row.id,
      source,
      backing,
      classification: "released",
      resourceId: row.id,
      quantity: row.actual_bytes,
      knownLowerBound: "0",
    });
  if (measured && consistentBacking)
    return makeEntry({
      ordinal,
      sourceKind: "creative_media",
      sourceId: row.id,
      source,
      backing,
      classification: "used",
      resourceId: row.id,
      quantity: bytes.toString(),
      knownLowerBound: bytes.toString(),
    });
  if (
    !measured &&
    row.legacy_state === "held" &&
    row.requested_bytes &&
    BigInt(row.requested_bytes) > 0n &&
    [
      "reserve_pending",
      "reserved",
      "commit_pending",
      "release_pending",
    ].includes(row.quota_state)
  )
    return makeEntry({
      ordinal,
      sourceKind: "creative_media",
      sourceId: row.id,
      source,
      backing,
      classification: "held",
      resourceId: row.id,
      quantity: row.requested_bytes,
      knownLowerBound: row.requested_bytes,
    });
  return makeEntry({
    ordinal,
    sourceKind: "creative_media",
    sourceId: row.id,
    source,
    backing,
    classification: "unresolved",
    resourceId: row.id,
    quantity: null,
    knownLowerBound: measured ? bytes.toString() : "0",
    lowerBoundKind: measured ? "used" : undefined,
  });
}

function effectEntry(row: EffectRow, ordinal: number): PilotOpeningEntry {
  const deletionMatches =
    row.effect_kind === "delete" &&
    row.outcome === "deleted" &&
    row.deletion_evidence_id !== null &&
    row.deletion_evidence_id === row.id &&
    row.delete_audit_id !== null &&
    row.object_version === row.media_storage_version &&
    row.deletion_bytes === row.actual_bytes &&
    row.actor_id === row.media_created_by &&
    row.delete_legacy_actor_id === row.actor_id &&
    row.delete_legacy_reservation_key === row.reservation_key &&
    row.object_key === row.media_object_key &&
    row.legacy_state === "committed" &&
    row.actual_bytes === row.media_byte_size &&
    row.object_version !== null &&
    row.command_binding_sha256 ===
      mediaDeleteBindingSha256({
        workspaceId: row.workspace_id,
        uploadId: row.media_id,
        actorId: row.actor_id,
        reservationKey: row.reservation_key,
        objectKey: row.object_key,
        objectVersion: row.object_version,
        multipartUploadId: row.multipart_upload_id,
      });
  const source = {
    id: row.id,
    mediaId: row.media_id,
    mediaCreatedBy: row.media_created_by,
    mediaObjectKey: row.media_object_key,
    actorId: row.actor_id,
    effectKind: row.effect_kind,
    reservationKey: row.reservation_key,
    objectKey: row.object_key,
    objectVersion: row.object_version,
    providerRequestId: row.provider_request_id,
    commandBindingSha256: row.command_binding_sha256,
    outcome: row.outcome,
    recoveryFence: row.recovery_fence,
    leaseUntil: row.lease_until,
    confirmedAt: row.confirmed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  const backing = {
    mediaStorageVersion: row.media_storage_version,
    mediaByteSize: row.media_byte_size,
    mediaStatus: row.media_status,
    mediaUploadState: row.media_upload_state,
    mediaQuotaState: row.media_quota_state,
    legacyId: row.legacy_id,
    legacyActorId: row.legacy_actor_id,
    legacyUploadId: row.legacy_upload_id,
    legacyReservationKey: row.legacy_reservation_key,
    legacyAccountId: row.legacy_account_id,
    legacyState: row.legacy_state,
    requestedBytes: row.requested_bytes,
    actualBytes: row.actual_bytes,
    deletionEvidenceId: row.deletion_evidence_id,
    deletionBytes: row.deletion_bytes,
    deleteAuditId: row.delete_audit_id,
  };
  const historicalUnits = row.actual_bytes ?? row.requested_bytes;
  if (
    row.outcome === "unknown" ||
    row.outcome === "intent" ||
    (row.effect_kind === "delete" && !deletionMatches) ||
    historicalUnits === null ||
    BigInt(historicalUnits) <= 0n
  )
    return makeEntry({
      ordinal,
      sourceKind: "creative_media_effect",
      sourceId: row.id,
      source,
      backing,
      classification: "unresolved",
      resourceId: row.media_id,
      quantity: null,
      knownLowerBound: "0",
    });
  return makeEntry({
    ordinal,
    sourceKind: "creative_media_effect",
    sourceId: row.id,
    source,
    backing,
    classification: "released",
    resourceId: row.media_id,
    quantity: historicalUnits,
    knownLowerBound: "0",
  });
}

function jobEntry(row: JobRow, ordinal: number): PilotOpeningEntry {
  const source = {
    id: row.id,
    operation: row.operation,
    executionState: row.execution_state,
    settlementState: row.settlement_state,
    version: row.job_version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    outputQuotaReservationId: row.output_quota_reservation_id,
    outputQuotaKey: row.output_quota_key,
    outputQuotaBytes: row.output_quota_bytes,
    outputQuotaState: row.output_quota_state,
  };
  const backing = {
    outputMediaCount: row.output_media_count,
    outputMediaId: row.output_media_id,
    legacyReservationId: row.legacy_id,
    legacyActorId: row.legacy_actor_id,
    legacyUploadId: row.legacy_upload_id,
    legacyReservationKey: row.legacy_reservation_key,
    legacyAccountId: row.legacy_account_id,
    legacyRequestedBytes: row.legacy_requested_bytes,
    legacyActualBytes: row.legacy_actual_bytes,
    legacyState: row.legacy_state,
  };
  const outputs = BigInt(row.output_media_count);
  if (
    outputs === 1n &&
    row.output_media_id &&
    row.output_quota_bytes !== null &&
    BigInt(row.output_quota_bytes) > 0n
  )
    return makeEntry({
      ordinal,
      sourceKind: "creative_job",
      sourceId: row.id,
      source,
      backing,
      classification: "released",
      resourceId: row.output_media_id,
      quantity: row.output_quota_bytes,
      knownLowerBound: "0",
    });
  if (outputs > 1n)
    return makeEntry({
      ordinal,
      sourceKind: "creative_job",
      sourceId: row.id,
      source,
      backing,
      classification: "unresolved",
      resourceId: null,
      quantity: null,
      knownLowerBound: "0",
    });
  const exactHeld =
    ["reserved", "commit_pending", "release_pending", "unknown"].includes(
      row.output_quota_state,
    ) &&
    row.output_quota_reservation_id &&
    row.legacy_id === row.output_quota_reservation_id &&
    row.legacy_state === "held" &&
    row.legacy_requested_bytes === row.output_quota_bytes;
  const exactCommitted =
    row.output_quota_state === "committed" &&
    row.output_quota_reservation_id &&
    row.legacy_id === row.output_quota_reservation_id &&
    row.legacy_state === "committed" &&
    row.legacy_actual_bytes !== null;
  const confirmedBytes = exactHeld
    ? (row.legacy_requested_bytes ?? "0")
    : exactCommitted
      ? (row.legacy_actual_bytes ?? "0")
      : "0";
  return makeEntry({
    ordinal,
    sourceKind: "creative_job",
    sourceId: row.id,
    source,
    backing: {
      ...backing,
    },
    classification: "unresolved",
    resourceId: null,
    quantity: null,
    knownLowerBound: confirmedBytes,
    lowerBoundKind: exactHeld ? "held" : exactCommitted ? "used" : undefined,
  });
}

async function readLegacyOccupancy(tx: AppTx, workspaceId: string) {
  const occupancy =
    rows<{ used: string; reserved: string }>(
      await tx.execute(sql`
    SELECT used::text, reserved::text FROM billing_occupancy
    WHERE workspace_id=${workspaceId} AND meter='storage_bytes'
    LIMIT 1
  `),
    )[0] ?? null;
  const legacyReservations =
    rows<{
      used: string;
      held: string;
      orphaned: string;
    }>(
      await tx.execute(sql`
    SELECT
      COALESCE(sum(CASE WHEN q.state='committed' AND d.id IS NULL THEN q.actual_bytes ELSE 0 END),0)::text AS used,
      COALESCE(sum(CASE WHEN q.state='held' THEN q.requested_bytes ELSE 0 END),0)::text AS held,
      count(*) FILTER (WHERE NOT EXISTS (
        SELECT 1 FROM creative_media m
        WHERE m.workspace_id=q.workspace_id
          AND (m.reservation_id=q.id::text OR m.id::text=q.upload_id)
      ) AND NOT EXISTS (
        SELECT 1 FROM creative_jobs j
        WHERE j.workspace_id=q.workspace_id AND j.output_quota_reservation_id=q.id::text
      ))::text AS orphaned
    FROM billing_media_quota_reservations q
    LEFT JOIN billing_media_quota_deletions d
      ON d.workspace_id=q.workspace_id AND d.reservation_id=q.id
    WHERE q.workspace_id=${workspaceId}
  `),
    )[0] ?? null;
  return { occupancy, legacyReservations };
}

async function readStagePage(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  stage: Stage,
  afterId: string | null,
  limit: number,
) {
  if (stage === "creative_media")
    return readMediaPage(tx, permit, afterId, limit);
  if (stage === "creative_media_effect")
    return readEffectPage(tx, permit, afterId, limit);
  return readJobPage(tx, permit, afterId, limit);
}

function entryFor(
  stage: Stage,
  row: unknown,
  ordinal: number,
): PilotOpeningEntry {
  if (stage === "creative_media") return mediaEntry(row as MediaRow, ordinal);
  if (stage === "creative_media_effect")
    return effectEntry(row as EffectRow, ordinal);
  return jobEntry(row as JobRow, ordinal);
}

function count(entries: readonly PilotOpeningEntry[]) {
  let used = 0n;
  let held = 0n;
  let unresolved = false;
  for (const entry of entries) {
    if (entry.classification === "unresolved") {
      unresolved = true;
      const kind = unresolvedLowerBoundKinds.get(entry as object);
      if (kind === "used") used += BigInt(entry.knownLowerBound);
      if (kind === "held") held += BigInt(entry.knownLowerBound);
    } else if (entry.classification === "used") used += BigInt(entry.quantity);
    else if (entry.classification === "held") held += BigInt(entry.quantity);
  }
  return { used, held, unresolved };
}

function totalsFor(
  entries: readonly PilotOpeningEntry[],
  forcedReason?: PilotOpeningMeterResult["totals"] extends infer T
    ? T extends { state: "unavailable"; reason: infer R }
      ? R
      : never
    : never,
): PilotOpeningMeterResult["totals"] {
  const sum = count(entries);
  if (forcedReason || sum.unresolved) {
    return {
      state: "unavailable",
      used: null,
      held: null,
      knownUsedLowerBound: sum.used.toString(),
      knownHeldLowerBound: sum.held.toString(),
      reason: forcedReason ?? "reconciliation_required",
    };
  }
  return {
    state: "verified",
    used: sum.used.toString(),
    held: sum.held.toString(),
    knownUsedLowerBound: sum.used.toString(),
    knownHeldLowerBound: sum.held.toString(),
  };
}

export function createPilotStorageSnapshotCollector(
  sourceHash: string,
): PilotOpeningCollector {
  const stages = [
    "creative_media",
    "creative_media_effect",
    "creative_job",
  ] as const;
  return {
    id: COLLECTOR_ID,
    meter: METER,
    sourceHash,

    async readPageInTransaction(tx, permit, cursor) {
      assertPilotOpeningScanPermit(tx, permit, {
        collectorId: COLLECTOR_ID,
        meter: METER,
        collectorSourceHash: sourceHash,
      });
      const prior = readPilotOpeningCursor(tx, permit, cursor);
      const startStage = (prior?.sourceStage ?? stages[0]) as Stage;
      const priorEmitted = prior?.emitted ?? 0;
      let stageIndex = stages.indexOf(startStage);
      let lastId: string | null = prior?.lastSourceId ?? null;
      if (priorEmitted >= MAX_ENTRIES) {
        for (let index = stageIndex; index < stages.length; index += 1) {
          const found = await readStagePage(
            tx,
            permit,
            stages[index],
            index === stageIndex ? lastId : null,
            1,
          );
          if (found.length)
            throw new PilotOpeningScanError("inventory_limit_exceeded");
        }
        return { entries: [], nextCursor: null };
      }
      const capacity = Math.min(
        PAGE_SIZE,
        permit.pageSize,
        MAX_ENTRIES - priorEmitted,
      );
      const entries: PilotOpeningEntry[] = [];
      while (stageIndex < stages.length && entries.length < capacity) {
        const stage = stages[stageIndex];
        const allowance = capacity - entries.length;
        const found = await readStagePage(
          tx,
          permit,
          stage,
          stage === startStage ? lastId : null,
          allowance,
        );
        const visible = found.slice(0, allowance);
        for (const row of visible)
          entries.push(entryFor(stage, row, priorEmitted + entries.length));
        stageIndex += 1;
        lastId = null;
      }
      if (entries.length === capacity) {
        const last = entries.at(-1);
        if (last) {
          const stage = last.sourceKind as Stage;
          const nextCursor = createPilotOpeningCursor(tx, permit, {
            protocol: "mvp-opening-cursor-v1",
            scanRunId: permit.scanRunId,
            workspaceId: permit.workspaceId,
            grantId: permit.grantId,
            headerId: permit.headerId,
            meter: METER,
            collectorId: COLLECTOR_ID,
            collectorSourceHash: sourceHash,
            sourceStage: stage,
            lastSourceId: last.sourceId,
            emitted: priorEmitted + entries.length,
          });
          return { entries, nextCursor };
        }
      }
      return { entries, nextCursor: null };
    },

    async collectInTransaction(tx, permit) {
      assertPilotOpeningScanPermit(tx, permit, {
        collectorId: COLLECTOR_ID,
        meter: METER,
        collectorSourceHash: sourceHash,
      });
      const entries: PilotOpeningEntry[] = [];
      let cursor: PilotOpeningCursor | null = null;
      let exceeded = false;
      while (true) {
        try {
          const page = await this.readPageInTransaction(tx, permit, cursor);
          entries.push(...page.entries);
          cursor = page.nextCursor;
        } catch (error) {
          if (
            error instanceof PilotOpeningScanError &&
            error.reason === "inventory_limit_exceeded"
          ) {
            exceeded = true;
            break;
          }
          throw error;
        }
        if (!cursor) break;
        if (entries.length >= MAX_ENTRIES) {
          try {
            await this.readPageInTransaction(tx, permit, cursor);
          } catch (error) {
            if (
              error instanceof PilotOpeningScanError &&
              error.reason === "inventory_limit_exceeded"
            ) {
              exceeded = true;
              break;
            }
            throw error;
          }
          cursor = null;
          break;
        }
      }
      const legacy = await readLegacyOccupancy(tx, permit.workspaceId);
      const sum = count(entries);
      const reason = exceeded
        ? "inventory_limit_exceeded"
        : sum.unresolved
          ? "reconciliation_required"
          : legacy.occupancy &&
              (legacy.occupancy.used !== sum.used.toString() ||
                legacy.occupancy.reserved !== sum.held.toString())
            ? "legacy_quota_mismatch"
            : !legacy.occupancy && (sum.used > 0n || sum.held > 0n)
              ? "legacy_quota_mismatch"
              : legacy.legacyReservations &&
                  (legacy.legacyReservations.orphaned !== "0" ||
                    legacy.legacyReservations.used !== sum.used.toString() ||
                    legacy.legacyReservations.held !== sum.held.toString())
                ? "legacy_quota_mismatch"
                : undefined;
      const totals = totalsFor(entries, reason);
      return {
        protocol: "mvp-opening-v1",
        inventoryOnly: true,
        scanRunId: permit.scanRunId,
        headerId: permit.headerId,
        workspaceId: permit.workspaceId,
        grantId: permit.grantId,
        meter: METER,
        collectorId: COLLECTOR_ID,
        collectorSourceHash: sourceHash,
        cutoverAt: permit.cutoverAt,
        totals,
        entries,
        entryCount: entries.length,
        entryHash: hashEntries(entries),
        sourceSummaryHash: hashSourceSummary(entries),
      };
    },
  };
}
