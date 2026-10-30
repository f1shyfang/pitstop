import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type {
  PilotOpeningCollector,
  PilotOpeningSourceKind,
  PilotOpeningSourceObservation,
} from "@/modules/billing/application/pilot-ports";
import {
  assertPilotOpeningScanPermit,
  runPilotOpeningScanInTransaction,
} from "@/modules/billing/infrastructure/pilot-repository";
import { mediaDeleteBindingSha256 } from "./media-quota-evidence";
import sourceManifest from "./pilot-storage-opening-source.json";

const stages = new Set<PilotOpeningSourceKind>([
  "creative_media",
  "creative_media_effect",
  "creative_job",
]);
const sourceHash = sourceManifest.sha256;
function rows<T>(value: unknown): T[] {
  return Array.isArray(value) ? value : ((value as { rows?: T[] }).rows ?? []);
}
function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** All source rows participate. Supporting effects never count a logical object twice. */
export function createCreativePilotStorageOpeningCollector(): PilotOpeningCollector {
  const collector: PilotOpeningCollector = {
    id: "creative.storage.v1",
    meter: "storage.bytes",
    sourceHash,
    async readPageInTransaction(tx, permit, stage, afterSourceId, limit) {
      assertPilotOpeningScanPermit(tx, permit, {
        collectorId: collector.id,
        meter: collector.meter,
        collectorSourceHash: sourceHash,
      });
      if (!stages.has(stage) || limit !== 200)
        throw new Error("Creative storage scan escaped its fixed sources.");
      type Source = {
        id: string;
        media_id: string | null;
        payload: Record<string, unknown>;
        media: Record<string, unknown> | null;
        confirmed_delete: boolean;
        delete_receipt?: Record<string, unknown> | null;
      };
      const result =
        stage === "creative_media"
          ? await tx.execute(sql`SELECT m.id,m.id AS media_id,to_jsonb(m) AS payload,to_jsonb(m) AS media,
          (SELECT to_jsonb(e) FROM creative_media_effects e WHERE e.workspace_id=m.workspace_id AND e.media_id=m.id AND e.effect_kind='delete' AND e.outcome='deleted' AND e.provider_request_id IS NOT NULL AND e.actor_id=m.created_by AND e.reservation_key='creative:upload:'||m.id::text AND e.object_key=m.object_key AND e.object_version IS NOT DISTINCT FROM m.storage_version AND e.multipart_upload_id IS NOT DISTINCT FROM m.multipart_upload_id) AS delete_receipt
          FROM creative_media m WHERE m.workspace_id=${permit.workspaceId} AND (${afterSourceId}::uuid IS NULL OR m.id>${afterSourceId}::uuid) ORDER BY m.id LIMIT 201`)
          : stage === "creative_media_effect"
            ? await tx.execute(
                sql`SELECT e.id,e.media_id,to_jsonb(e) AS payload,to_jsonb(m) AS media,false AS confirmed_delete FROM creative_media_effects e LEFT JOIN creative_media m ON m.workspace_id=e.workspace_id AND m.id=e.media_id WHERE e.workspace_id=${permit.workspaceId} AND (${afterSourceId}::uuid IS NULL OR e.id>${afterSourceId}::uuid) ORDER BY e.id LIMIT 201`,
              )
            : await tx.execute(
                sql`SELECT j.id,NULL::uuid AS media_id,to_jsonb(j) AS payload,NULL::jsonb AS media,false AS confirmed_delete FROM creative_jobs j WHERE j.workspace_id=${permit.workspaceId} AND (j.output_quota_state<>'none' OR j.output_quota_reservation_id IS NOT NULL OR j.result_manifest IS NOT NULL OR j.materialization_intents<>'{}'::jsonb) AND (${afterSourceId}::uuid IS NULL OR j.id>${afterSourceId}::uuid) ORDER BY j.id LIMIT 201`,
              );
      const source = rows<Source>(result);
      const entries: PilotOpeningSourceObservation[] = source
        .slice(0, 200)
        .map((row) => {
          const m = row.media;
          const p = row.payload;
          const resource = row.media_id
            ? { kind: "creative_media" as const, id: row.media_id }
            : null;
          const base = {
            sourceKind: stage,
            sourceId: row.id,
            sourceFingerprint: fingerprint(row),
            sourceVersion: String(p.version ?? p.updated_at ?? p.created_at),
            resource,
            knownUsedLowerBound: "0",
            knownHeldLowerBound: "0",
            domainReceiptId: null,
          };
          const expectedKey =
            m && `creative/private/${permit.workspaceId}/uploads/${m.id}`;
          const validMedia =
            m &&
            m.workspace_id === permit.workspaceId &&
            m.object_key === expectedKey &&
            m.context !== "generated_output";
          if (
            stage === "creative_media" &&
            validMedia &&
            row.delete_receipt &&
            row.delete_receipt.command_binding_sha256 ===
              mediaDeleteBindingSha256({
                workspaceId: permit.workspaceId,
                uploadId: String(m.id),
                actorId: String(m.created_by),
                reservationKey: `creative:upload:${m.id}`,
                objectKey: String(m.object_key),
                objectVersion:
                  m.storage_version === null ? null : String(m.storage_version),
                multipartUploadId:
                  m.multipart_upload_id === null
                    ? null
                    : String(m.multipart_upload_id),
              }) &&
            m.quota_state === "deleted" &&
            m.upload_state === "complete" &&
            ["rejected", "archived"].includes(String(m.status))
          )
            return {
              ...base,
              classification: "released" as const,
              quantity: String(m.declared_bytes),
            };
          if (
            stage === "creative_media_effect" &&
            validMedia &&
            p.actor_id === m.created_by &&
            p.reservation_key === `creative:upload:${m.id}` &&
            p.object_key === expectedKey &&
            p.effect_kind === "delete" &&
            p.object_version === m.storage_version &&
            p.multipart_upload_id === m.multipart_upload_id &&
            p.outcome === "deleted" &&
            p.command_binding_sha256 ===
              mediaDeleteBindingSha256({
                workspaceId: permit.workspaceId,
                uploadId: String(m.id),
                actorId: String(m.created_by),
                reservationKey: `creative:upload:${m.id}`,
                objectKey: String(m.object_key),
                objectVersion:
                  m.storage_version === null ? null : String(m.storage_version),
                multipartUploadId:
                  m.multipart_upload_id === null
                    ? null
                    : String(m.multipart_upload_id),
              }) &&
            p.provider_request_id &&
            m.quota_state === "deleted"
          )
            return {
              ...base,
              classification: "released" as const,
              quantity: String(m.declared_bytes),
            };
          return {
            ...base,
            classification: "unresolved" as const,
            quantity: null,
          };
        });
      return {
        sourceStage: stage,
        sourceExhausted: source.length <= 200,
        entries,
      };
    },
    collectInTransaction(tx, permit) {
      return runPilotOpeningScanInTransaction(tx, permit, collector);
    },
  };
  return collector;
}
