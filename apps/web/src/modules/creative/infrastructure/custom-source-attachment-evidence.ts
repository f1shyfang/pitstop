import "server-only";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import {
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "@/modules/billing/domain/pilot-policy";
import { resolveReadyMediaReference } from "../application/ready-media";
import { creativeSqlRows, creativeSqlStatement } from "./drizzle-sql-bridge";
import { creativeStorageBindingHash } from "./media/pilot-storage-evidence";

export type CustomSourceAttachmentEvidence = Readonly<{
  workspaceId: string;
  mediaId: string;
  version: number;
  kind: "image" | "video";
  context: "library" | "composer" | "custom";
  sourceUploaderId: string;
  reservationId: string;
  allocationId: string;
  storageEffectId: string;
  bytes: number;
  mime: string;
  checksumSha256: string;
  objectKey: string;
  objectVersion: string;
  width: number;
  height: number;
  durationMs: number | null;
}>;

/**
 * Caller supplies Identity's authorized, workspace-locked AppTx. Call before
 * locking Creative parents/variants: Billing prefix -> source -> allocation.
 * This reads the producer's original upload allocation; it never impersonates
 * its uploader to call the uploader-scoped request quota API. No write/effect,
 * rights determination or assertion about synthetic-media provenance occurs.
 */
export async function resolveCustomSourceAttachmentEvidence(
  tx: AppTx,
  input: {
    workspaceId: string;
    mediaId: string;
    version: number;
    kind: "image" | "video";
  },
): Promise<CustomSourceAttachmentEvidence | null> {
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (
    !uuid.test(input.workspaceId) ||
    !uuid.test(input.mediaId) ||
    !Number.isSafeInteger(input.version) ||
    input.version < 1 ||
    !["image", "video"].includes(input.kind)
  )
    return null;
  const [grant] = creativeSqlRows<{
    id: string;
    state: string;
    revoked_at: unknown;
    policy_hash: string;
    policy_version: string;
  }>(
    await tx.execute(
      sql`SELECT id,state,revoked_at,policy_hash,policy_version FROM billing_pilot_grants WHERE workspace_id=${input.workspaceId} FOR SHARE`,
    ),
  );
  if (
    grant?.state !== "active" ||
    grant.revoked_at !== null ||
    grant.policy_hash !== PILOT_POLICY_HASH ||
    grant.policy_version !== PILOT_POLICY_VERSION
  )
    return null;
  const usage = creativeSqlRows<{
    meter: string;
    meter_limit: string;
    totals_state: string;
  }>(
    await tx.execute(
      sql`SELECT meter,meter_limit::text,totals_state FROM billing_pilot_usage WHERE workspace_id=${input.workspaceId} AND grant_id=${grant.id} ORDER BY meter FOR SHARE`,
    ),
  );
  const storage = usage.find((row) => row.meter === "storage.bytes");
  if (
    storage?.totals_state !== "verified" ||
    storage.meter_limit !== "1073741824"
  )
    return null;
  const [source] = creativeSqlRows<{
    id: string;
    workspace_id: string;
    created_by: string;
    version: number;
    context: string;
    status: string;
    upload_state: string;
    quota_state: string;
    quota_ledger_family: string | null;
    source_job_id: string | null;
    declared_bytes: string;
    byte_size: string | null;
    object_key: string;
    storage_version: string | null;
    checksum_sha256: string | null;
    reservation_id: string | null;
    derived: boolean;
  }>(
    await tx.execute(sql`SELECT m.id,m.workspace_id,m.created_by,m.version,m.context,m.status,m.upload_state,m.quota_state,m.quota_ledger_family,m.source_job_id,m.declared_bytes::text,m.byte_size::text,m.object_key,m.storage_version,m.checksum_sha256,m.reservation_id,
    (EXISTS(SELECT 1 FROM creative_instagram_copy_preparations p WHERE p.workspace_id=m.workspace_id AND p.output_media_id=m.id)
     OR EXISTS(SELECT 1 FROM creative_instagram_technical_receipts r WHERE r.workspace_id=m.workspace_id AND r.media_id=m.id)
     OR EXISTS(SELECT 1 FROM creative_instagram_copy_approvals a WHERE a.workspace_id=m.workspace_id AND a.media_id=m.id)) AS derived
    FROM creative_media m WHERE m.workspace_id=${input.workspaceId} AND m.id=${input.mediaId} AND m.version=${input.version} FOR SHARE OF m`),
  );
  if (
    !source ||
    source.workspace_id !== input.workspaceId ||
    source.id !== input.mediaId ||
    Number(source.version) !== input.version ||
    source.derived !== false ||
    source.source_job_id !== null ||
    source.quota_ledger_family !== "pilot" ||
    !["library", "composer", "custom"].includes(source.context) ||
    source.status !== "ready" ||
    source.upload_state !== "complete" ||
    source.quota_state !== "committed" ||
    !source.reservation_id ||
    !uuid.test(source.created_by) ||
    source.object_key !==
      `creative/private/${input.workspaceId}/uploads/${input.mediaId}` ||
    source.byte_size !== source.declared_bytes ||
    !/^[1-9][0-9]*$/.test(source.declared_bytes) ||
    !source.storage_version ||
    !source.checksum_sha256 ||
    !/^[0-9a-f]{64}$/.test(source.checksum_sha256)
  )
    return null;
  const [allocation] = creativeSqlRows<{
    id: string;
    reservation_id: string;
    state: string;
    quantity: string;
    storage_effect_id: string;
    actor_id: string;
    binding_hash: string;
    kind: string;
    object_version: string;
    checksum_sha256: string;
  }>(
    await tx.execute(sql`SELECT a.id,g.reservation_id,g.state,g.quantity::text,e.id AS storage_effect_id,e.actor_id,e.binding_hash,e.kind,e.object_version,e.checksum_sha256
    FROM billing_pilot_resource_allocations a
    JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation AND g.workspace_id=a.workspace_id AND g.grant_id=a.grant_id AND g.meter=a.meter
    JOIN billing_pilot_storage_effects e ON e.id=g.current_storage_effect_id AND e.allocation_id=a.id AND e.generation=g.generation AND e.workspace_id=a.workspace_id AND e.grant_id=a.grant_id AND e.media_id=a.resource_id AND e.meter=a.meter AND e.producer=a.producer
    WHERE a.workspace_id=${input.workspaceId} AND a.grant_id=${grant.id} AND a.meter='storage.bytes' AND a.producer='creative' AND a.resource_kind='creative_media' AND a.resource_id=${input.mediaId}
    FOR SHARE OF a,g,e`),
  );
  if (
    allocation?.state !== "used" ||
    allocation.kind !== "capture" ||
    allocation.reservation_id !== source.reservation_id ||
    allocation.quantity !== source.declared_bytes ||
    allocation.actor_id !== source.created_by ||
    allocation.binding_hash !==
      creativeStorageBindingHash({
        workspaceId: source.workspace_id,
        mediaId: source.id,
        actorId: source.created_by,
        declaredBytes: source.declared_bytes,
        objectKey: source.object_key,
      }) ||
    allocation.object_version !== source.storage_version ||
    allocation.checksum_sha256 !== source.checksum_sha256
  )
    return null;
  const ready = await resolveReadyMediaReference(
    {
      unsafe: async <T extends Record<string, unknown>>(
        query: string,
        values: readonly unknown[] = [],
      ) =>
        creativeSqlRows<T>(
          await tx.execute(creativeSqlStatement(query, values)),
        ),
    },
    {
      workspaceId: input.workspaceId,
      mediaId: input.mediaId,
      version: input.version,
      purpose: input.kind,
    },
  );
  if (
    !ready ||
    ready.width === null ||
    ready.height === null ||
    ready.objectKey !== source.object_key ||
    ready.objectVersion !== source.storage_version ||
    ready.checksumSha256 !== source.checksum_sha256 ||
    String(ready.bytes) !== source.byte_size
  )
    return null;
  return Object.freeze({
    workspaceId: input.workspaceId,
    mediaId: source.id,
    version: input.version,
    kind: input.kind,
    context: source.context as "library" | "composer" | "custom",
    sourceUploaderId: source.created_by,
    reservationId: source.reservation_id,
    allocationId: allocation.id,
    storageEffectId: allocation.storage_effect_id,
    bytes: ready.bytes,
    mime: ready.mime,
    checksumSha256: ready.checksumSha256,
    objectKey: ready.objectKey,
    objectVersion: ready.objectVersion,
    width: ready.width,
    height: ready.height,
    durationMs: ready.durationMs,
  });
}
