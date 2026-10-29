import "server-only";

import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type {
  PilotOpeningCollector,
  PilotOpeningCollectorId,
  PilotOpeningMeterResult,
  PilotOpeningScanPermit,
  PilotOpeningSourceKind,
  PilotOpeningSourceObservation,
  PilotOpeningSourcePage,
} from "@/modules/billing/application/pilot-ports";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import { runPilotOpeningScanInTransaction } from "@/modules/billing/infrastructure/pilot-repository";
import { mediaDeleteBindingSha256 } from "./media-quota-evidence";

const COLLECTOR_ID =
  "creative.storage.v1" as const satisfies PilotOpeningCollectorId;
const METER = "storage.bytes" as const;
const PAGE_SIZE = 200;

type SourceKind = Extract<
  PilotOpeningSourceKind,
  "creative_media" | "creative_media_effect" | "creative_job"
>;
type DbResult<T> = { rows?: T[] } | T[];

type MediaRow = {
  id: string;
  workspace_id: string;
  created_by: string;
  object_key: string;
  storage_version: string | null;
  source_job_id: string | null;
  multipart_state: string;
  part_size: number;
  expected_parts: number;
  reservation_id: string | null;
  context: string;
  declared_bytes: string;
  byte_size: string | null;
  mime: string | null;
  checksum_sha256: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  status: string;
  upload_state: string;
  quota_state: string;
  recovery_fence: string;
  recovery_lease_until: string | null;
  expires_at: string;
  version: number;
  created_at: string;
  updated_at: string;
  delete_effect_id: string | null;
  delete_effect_outcome: string | null;
  source_job_output_state: string | null;
  source_job_output_reservation_id: string | null;
  source_job_output_bytes: string | null;
  source_job_output_media_count: string;
  source_job_matching_media_count: string;
};

type EffectRow = {
  id: string;
  workspace_id: string;
  media_id: string;
  actor_id: string;
  effect_kind: string;
  reservation_key: string;
  object_key: string;
  multipart_upload_id: string | null;
  object_version: string | null;
  provider_request_id: string | null;
  command_binding_sha256: string;
  outcome: string;
  recovery_lease_until: string | null;
  recovery_fence: string;
  confirmed_at: string | null;
  created_at: string;
  updated_at: string;
  media_created_by: string;
  media_object_key: string;
  media_storage_version: string | null;
  media_byte_size: string | null;
  media_declared_bytes: string;
  media_status: string;
  media_upload_state: string;
  media_quota_state: string;
};

type JobRow = {
  id: string;
  workspace_id: string;
  operation: string;
  execution_state: string;
  settlement_state: string;
  output_quota_reservation_id: string | null;
  output_quota_key: string | null;
  output_quota_bytes: string | null;
  output_quota_state: string;
  version: number;
  created_at: string;
  updated_at: string;
  output_media_count: string;
  output_media_id: string | null;
  matching_media_count: string;
};

function rows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  const returned = (result as DbResult<T> | null)?.rows;
  return Array.isArray(returned) ? returned : [];
}

function fingerprint(value: unknown): string {
  return createHash("sha256")
    .update(canonicalJson(value), "utf8")
    .digest("hex");
}

function observation(input: {
  sourceKind: SourceKind;
  sourceId: string;
  source: unknown;
  sourceVersion?: string;
  resourceId: string | null;
  classification: "used" | "held" | "released" | "unresolved";
  quantity: string | null;
  knownUsedLowerBound: string;
  knownHeldLowerBound: string;
}): PilotOpeningSourceObservation {
  const sourceFingerprint = fingerprint(input.source);
  return {
    sourceKind: input.sourceKind,
    sourceId: input.sourceId,
    sourceFingerprint,
    sourceVersion: input.sourceVersion ?? sourceFingerprint,
    resource: input.resourceId
      ? { kind: "creative_media", id: input.resourceId }
      : null,
    classification: input.classification,
    quantity: input.quantity,
    knownUsedLowerBound: input.knownUsedLowerBound,
    knownHeldLowerBound: input.knownHeldLowerBound,
    domainReceiptId: null,
  };
}

async function queryMediaPage(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  afterSourceId: string | null,
  limit: typeof PAGE_SIZE,
): Promise<MediaRow[]> {
  return rows<MediaRow>(
    await tx.execute(sql`
      SELECT m.id::text AS id, m.workspace_id::text AS workspace_id,
        m.created_by::text AS created_by, m.object_key, m.storage_version,
        m.source_job_id::text AS source_job_id, m.multipart_state,
        m.part_size, m.expected_parts, m.reservation_id, m.context,
        m.declared_bytes::text AS declared_bytes, m.byte_size::text AS byte_size,
        m.mime, m.checksum_sha256, m.width, m.height, m.duration_ms,
        m.status, m.upload_state, m.quota_state, m.recovery_fence::text AS recovery_fence,
        m.recovery_lease_until::text AS recovery_lease_until,
        m.expires_at::text AS expires_at, m.version, m.created_at::text AS created_at,
        m.updated_at::text AS updated_at,
        de.id::text AS delete_effect_id, de.outcome AS delete_effect_outcome,
        j.output_quota_state AS source_job_output_state,
        j.output_quota_reservation_id AS source_job_output_reservation_id,
        j.output_quota_bytes::text AS source_job_output_bytes,
        (SELECT count(*)::text FROM creative_media jm
          WHERE jm.workspace_id=m.workspace_id AND jm.source_job_id=m.source_job_id
        ) AS source_job_output_media_count,
        (SELECT count(*)::text FROM creative_media jm
          WHERE jm.workspace_id=m.workspace_id AND jm.source_job_id=m.source_job_id
            AND jm.reservation_id=j.output_quota_reservation_id
            AND jm.byte_size::text=j.output_quota_bytes::text
            AND jm.upload_state='complete' AND jm.storage_version IS NOT NULL
        ) AS source_job_matching_media_count
      FROM creative_media m
      LEFT JOIN creative_media_effects de
        ON de.workspace_id=m.workspace_id AND de.media_id=m.id AND de.effect_kind='delete'
      LEFT JOIN creative_jobs j
        ON j.workspace_id=m.workspace_id AND j.id=m.source_job_id
      WHERE m.workspace_id=${permit.workspaceId}::uuid
        AND (${afterSourceId}::uuid IS NULL OR m.id > ${afterSourceId}::uuid)
      ORDER BY m.id ASC
      LIMIT ${limit + 1}
    `),
  );
}

async function queryEffectPage(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  afterSourceId: string | null,
  limit: typeof PAGE_SIZE,
): Promise<EffectRow[]> {
  return rows<EffectRow>(
    await tx.execute(sql`
      SELECT e.id::text AS id, e.workspace_id::text AS workspace_id,
        e.media_id::text AS media_id, e.actor_id::text AS actor_id,
        e.effect_kind, e.reservation_key, e.object_key, e.multipart_upload_id,
        e.object_version, e.provider_request_id, e.command_binding_sha256,
        e.outcome, e.recovery_lease_until::text AS recovery_lease_until,
        e.recovery_fence::text AS recovery_fence,
        e.confirmed_at::text AS confirmed_at, e.created_at::text AS created_at,
        e.updated_at::text AS updated_at, m.created_by::text AS media_created_by,
        m.object_key AS media_object_key, m.storage_version AS media_storage_version,
        m.byte_size::text AS media_byte_size, m.declared_bytes::text AS media_declared_bytes,
        m.status AS media_status, m.upload_state AS media_upload_state,
        m.quota_state AS media_quota_state
      FROM creative_media_effects e
      JOIN creative_media m ON m.workspace_id=e.workspace_id AND m.id=e.media_id
      WHERE e.workspace_id=${permit.workspaceId}::uuid
        AND (${afterSourceId}::uuid IS NULL OR e.id > ${afterSourceId}::uuid)
      ORDER BY e.id ASC
      LIMIT ${limit + 1}
    `),
  );
}

async function queryJobPage(
  tx: AppTx,
  permit: PilotOpeningScanPermit,
  afterSourceId: string | null,
  limit: typeof PAGE_SIZE,
): Promise<JobRow[]> {
  return rows<JobRow>(
    await tx.execute(sql`
      SELECT j.id::text AS id, j.workspace_id::text AS workspace_id,
        j.operation, j.execution_state, j.settlement_state,
        j.output_quota_reservation_id, j.output_quota_key,
        j.output_quota_bytes::text AS output_quota_bytes, j.output_quota_state,
        j.version, j.created_at::text AS created_at, j.updated_at::text AS updated_at,
        (SELECT count(*)::text FROM creative_media m
          WHERE m.workspace_id=j.workspace_id AND m.source_job_id=j.id
        ) AS output_media_count,
        (SELECT min(m.id::text) FROM creative_media m
          WHERE m.workspace_id=j.workspace_id AND m.source_job_id=j.id
        ) AS output_media_id,
        (SELECT count(*)::text FROM creative_media m
          WHERE m.workspace_id=j.workspace_id AND m.source_job_id=j.id
            AND m.reservation_id=j.output_quota_reservation_id
            AND m.byte_size::text=j.output_quota_bytes::text
            AND m.upload_state='complete' AND m.storage_version IS NOT NULL
        ) AS matching_media_count
      FROM creative_jobs j
      WHERE j.workspace_id=${permit.workspaceId}::uuid
        AND j.output_quota_state <> 'none'
        AND (${afterSourceId}::uuid IS NULL OR j.id > ${afterSourceId}::uuid)
      ORDER BY j.id ASC
      LIMIT ${limit + 1}
    `),
  );
}

function mediaObservation(row: MediaRow): PilotOpeningSourceObservation {
  const source = {
    id: row.id,
    workspaceId: row.workspace_id,
    createdBy: row.created_by,
    objectKey: row.object_key,
    storageVersion: row.storage_version,
    sourceJobId: row.source_job_id,
    multipartState: row.multipart_state,
    partSize: row.part_size,
    expectedParts: row.expected_parts,
    reservationId: row.reservation_id,
    context: row.context,
    declaredBytes: row.declared_bytes,
    byteSize: row.byte_size,
    mime: row.mime,
    checksumSha256: row.checksum_sha256,
    width: row.width,
    height: row.height,
    durationMs: row.duration_ms,
    status: row.status,
    uploadState: row.upload_state,
    quotaState: row.quota_state,
    recoveryFence: row.recovery_fence,
    recoveryLeaseUntil: row.recovery_lease_until,
    expiresAt: row.expires_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deleteEffectId: row.delete_effect_id,
    deleteEffectOutcome: row.delete_effect_outcome,
    sourceJobOutputState: row.source_job_output_state,
    sourceJobOutputReservationId: row.source_job_output_reservation_id,
    sourceJobOutputBytes: row.source_job_output_bytes,
    sourceJobOutputMediaCount: row.source_job_output_media_count,
    sourceJobMatchingMediaCount: row.source_job_matching_media_count,
  };
  const measured =
    row.storage_version !== null &&
    row.byte_size !== null &&
    /^\d+$/.test(row.byte_size) &&
    row.upload_state === "complete";
  const bytes = measured ? BigInt(row.byte_size ?? "0") : 0n;
  const jobBindingMatches =
    row.source_job_id === null ||
    (row.source_job_output_state === "committed" &&
      row.source_job_output_reservation_id === row.reservation_id &&
      row.source_job_output_bytes === row.byte_size &&
      row.source_job_output_media_count === "1" &&
      row.source_job_matching_media_count === "1");
  const retainedStatus = ["ready", "archived", "rejected"].includes(row.status);

  if (
    measured &&
    bytes > 0n &&
    retainedStatus &&
    row.delete_effect_id === null &&
    jobBindingMatches
  )
    return observation({
      sourceKind: "creative_media",
      sourceId: row.id,
      source,
      sourceVersion: String(row.version),
      resourceId: row.id,
      classification: "used",
      quantity: bytes.toString(),
      knownUsedLowerBound: bytes.toString(),
      knownHeldLowerBound: "0",
    });

  const originalReservationStillHeld =
    row.source_job_id === null &&
    row.reservation_id !== null &&
    row.delete_effect_id === null &&
    ["reserved", "commit_pending", "release_pending"].includes(
      row.quota_state,
    ) &&
    /^\d+$/.test(row.declared_bytes) &&
    BigInt(row.declared_bytes) > 0n;
  return observation({
    sourceKind: "creative_media",
    sourceId: row.id,
    source,
    sourceVersion: String(row.version),
    resourceId: row.id,
    classification: "unresolved",
    quantity: null,
    knownUsedLowerBound: "0",
    knownHeldLowerBound: originalReservationStillHeld
      ? row.declared_bytes
      : "0",
  });
}

function effectObservation(row: EffectRow): PilotOpeningSourceObservation {
  const source = {
    id: row.id,
    workspaceId: row.workspace_id,
    mediaId: row.media_id,
    actorId: row.actor_id,
    effectKind: row.effect_kind,
    reservationKey: row.reservation_key,
    objectKey: row.object_key,
    multipartUploadId: row.multipart_upload_id,
    objectVersion: row.object_version,
    providerRequestId: row.provider_request_id,
    commandBindingSha256: row.command_binding_sha256,
    outcome: row.outcome,
    recoveryLeaseUntil: row.recovery_lease_until,
    recoveryFence: row.recovery_fence,
    confirmedAt: row.confirmed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    mediaCreatedBy: row.media_created_by,
    mediaObjectKey: row.media_object_key,
    mediaStorageVersion: row.media_storage_version,
    mediaByteSize: row.media_byte_size,
    mediaDeclaredBytes: row.media_declared_bytes,
    mediaStatus: row.media_status,
    mediaUploadState: row.media_upload_state,
    mediaQuotaState: row.media_quota_state,
  };
  const bytes = row.media_byte_size;
  const deletionMatches =
    row.effect_kind === "delete" &&
    row.outcome === "deleted" &&
    row.actor_id === row.media_created_by &&
    row.object_key === row.media_object_key &&
    row.object_version !== null &&
    row.object_version === row.media_storage_version &&
    row.provider_request_id !== null &&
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
  if (
    deletionMatches &&
    bytes !== null &&
    /^\d+$/.test(bytes) &&
    BigInt(bytes) > 0n
  )
    return observation({
      sourceKind: "creative_media_effect",
      sourceId: row.id,
      source,
      resourceId: row.media_id,
      classification: "released",
      quantity: bytes,
      knownUsedLowerBound: "0",
      knownHeldLowerBound: "0",
    });
  return observation({
    sourceKind: "creative_media_effect",
    sourceId: row.id,
    source,
    resourceId: row.media_id,
    classification: "unresolved",
    quantity: null,
    knownUsedLowerBound: "0",
    knownHeldLowerBound: "0",
  });
}

function jobObservation(row: JobRow): PilotOpeningSourceObservation {
  const source = {
    id: row.id,
    workspaceId: row.workspace_id,
    operation: row.operation,
    executionState: row.execution_state,
    settlementState: row.settlement_state,
    outputQuotaReservationId: row.output_quota_reservation_id,
    outputQuotaKey: row.output_quota_key,
    outputQuotaBytes: row.output_quota_bytes,
    outputQuotaState: row.output_quota_state,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    outputMediaCount: row.output_media_count,
    outputMediaId: row.output_media_id,
    matchingMediaCount: row.matching_media_count,
  };
  const outputBytes = row.output_quota_bytes;
  const exactMaterialization =
    row.output_quota_state === "committed" &&
    row.output_quota_reservation_id !== null &&
    outputBytes !== null &&
    /^\d+$/.test(outputBytes) &&
    BigInt(outputBytes) > 0n &&
    row.output_media_count === "1" &&
    row.matching_media_count === "1" &&
    row.output_media_id !== null;
  if (exactMaterialization)
    return observation({
      sourceKind: "creative_job",
      sourceId: row.id,
      source,
      sourceVersion: String(row.version),
      resourceId: row.output_media_id,
      classification: "released",
      quantity: outputBytes,
      knownUsedLowerBound: "0",
      knownHeldLowerBound: "0",
    });

  const heldState = ["reserved", "commit_pending", "release_pending"].includes(
    row.output_quota_state,
  );
  const knownHeld =
    heldState &&
    row.output_quota_reservation_id !== null &&
    outputBytes !== null &&
    /^\d+$/.test(outputBytes) &&
    BigInt(outputBytes) > 0n &&
    row.output_media_count === "0"
      ? outputBytes
      : "0";
  return observation({
    sourceKind: "creative_job",
    sourceId: row.id,
    source,
    sourceVersion: String(row.version),
    resourceId: row.output_media_count === "1" ? row.output_media_id : null,
    classification: "unresolved",
    quantity: null,
    knownUsedLowerBound: "0",
    knownHeldLowerBound: knownHeld,
  });
}

export function createPilotStorageSnapshotCollector(
  sourceHash: string,
): PilotOpeningCollector {
  const stages = [
    "creative_media",
    "creative_media_effect",
    "creative_job",
  ] as const;
  const collector: PilotOpeningCollector = {
    id: COLLECTOR_ID,
    meter: METER,
    sourceHash,

    async readPageInTransaction(tx, permit, stage, afterSourceId, limit) {
      const validStage = stages.find((candidate) => candidate === stage);
      if (!validStage)
        throw new Error(
          "The Creative storage collector received an invalid source stage.",
        );
      let found: MediaRow[] | EffectRow[] | JobRow[];
      if (validStage === "creative_media")
        found = await queryMediaPage(tx, permit, afterSourceId, limit);
      else if (validStage === "creative_media_effect")
        found = await queryEffectPage(tx, permit, afterSourceId, limit);
      else found = await queryJobPage(tx, permit, afterSourceId, limit);

      const sourceExhausted = found.length <= limit;
      const visible = found.slice(0, limit);
      const entries = visible.map((row) => {
        if (validStage === "creative_media")
          return mediaObservation(row as MediaRow);
        if (validStage === "creative_media_effect")
          return effectObservation(row as EffectRow);
        return jobObservation(row as JobRow);
      });
      return {
        sourceStage: validStage,
        sourceExhausted,
        entries,
      } satisfies PilotOpeningSourcePage;
    },

    async collectInTransaction(tx, permit): Promise<PilotOpeningMeterResult> {
      return runPilotOpeningScanInTransaction(tx, permit, collector);
    },
  };
  return collector;
}
