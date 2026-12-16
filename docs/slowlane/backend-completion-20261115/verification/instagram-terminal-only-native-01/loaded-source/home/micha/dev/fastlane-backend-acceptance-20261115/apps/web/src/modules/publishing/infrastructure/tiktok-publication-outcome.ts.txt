import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { appendAuditReturningId } from "@/lib/audit";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { type UserId, workspaceId } from "@/modules/identity/domain/ids";
import {
  assertTikTokPhaseOutcome,
  type TikTokPublicationOutcome,
  type TikTokPublicationPhase,
  tiktokPublicationOutcomeSchema,
} from "../application/tiktok-publication-outcome";
import {
  loadPostOperation,
  type PostOperation,
} from "./pilot-publication-repository";
import { publicationCardinalityAnomaly } from "./publication-cardinality";
import { PublishingRepository } from "./repository";

/** V2 implementation of the sole public completion entry. Original current
 * phase/fence and immutable receipt remain mandatory; a late known response is
 * an inbox observation, never permission for another initialization. */
export async function writeTikTokPostOutcomeInTransaction(
  tx: AppTx,
  cap: ServiceCapability,
  operation: PostOperation,
  phase: { id: string; kind: TikTokPublicationPhase; fence: number } | null,
  raw: TikTokPublicationOutcome,
  actorId: UserId | null = null,
) {
  assertServiceCapability(cap, "publishing.jobs.run");
  let result = tiktokPublicationOutcomeSchema.parse(raw);
  assertTikTokPhaseOutcome(phase?.kind ?? null, result);
  if (
    result.kind === "public" &&
    (await publicationCardinalityAnomaly(
      tx,
      operation.workspace_id,
      operation.id,
    ))
  )
    result = {
      kind: "unknown",
      reason: "public_cardinality_unavailable",
      providerReceipt: result.providerReceipt,
    };
  if (result.kind === "public") {
    const [hash] = await tx.execute(
      sql`SELECT encode(digest(convert_to(${JSON.stringify(result.providerReceipt)}::jsonb::text,'UTF8'),'sha256'),'hex') AS hash`,
    );
    result = { ...result, evidenceHash: String(hash?.hash) };
  }
  const current = await loadPostOperation(
    tx,
    operation.workspace_id,
    operation.id,
  );
  if (current) {
    for (const key of [
      "id",
      "workspace_id",
      "protocol",
      "placement_id",
      "placement_revision",
      "job_id",
      "initiator_user_id",
      "account_id",
      "account_revision",
      "provider_subject",
      "credential_id",
      "snapshot_digest",
      "reservation_id",
      "grant_id",
      "intent_hash",
      "creator_receipt_id",
    ] as const)
      if (current[key] !== operation[key])
        throw new Error("tiktok_original_binding_mismatch");
  }
  const [job] = await tx.execute(
    sql`SELECT fence::text,status,lease_until>clock_timestamp() AS live FROM publishing_jobs WHERE workspace_id=${operation.workspace_id}::uuid AND id=${current?.job_id ?? operation.job_id}::uuid FOR UPDATE`,
  );
  if (
    !current ||
    current.protocol !== "pilot_publishing_post_v2" ||
    current.version !== operation.version ||
    (phase && current.current_phase_id !== phase.id) ||
    current.final_outcome_id ||
    (phase &&
      (job?.fence !== String(phase.fence) ||
        job.status !== "leased" ||
        job.live !== true))
  ) {
    if (
      phase &&
      (result.kind === "session" ||
        result.kind === "public" ||
        (result.kind === "unknown" &&
          result.reason === "public_cardinality_unavailable"))
    ) {
      const envelope = {
        protocol: "pilot_publication_late_v2",
        operationId: operation.id,
        phaseId: phase.id,
        outcome:
          result.kind === "session"
            ? {
                ...result,
                sealedSession: Buffer.from(result.sealedSession).toString(
                  "hex",
                ),
              }
            : result,
      };
      await tx.execute(
        sql`INSERT INTO publishing_evidence_inbox(workspace_id,job_id,fence,evidence_digest,redacted_evidence) VALUES(${operation.workspace_id}::uuid,${operation.job_id}::uuid,${phase.fence},${"0".repeat(64)},${JSON.stringify(envelope)}::jsonb) ON CONFLICT DO NOTHING`,
      );
    }
    return { applied: false, terminal: false, outcomeId: null };
  }
  const terminal =
    result.kind === "public" ||
    result.kind === "cancelled" ||
    result.kind === "unsent" ||
    (result.kind === "creator" && !result.providerReceipt.eligible) ||
    (result.kind === "nonsubmitted" && phase?.kind === "initialize");
  const state =
    result.kind === "public"
      ? "published"
      : result.kind === "cancelled"
        ? "cancelled"
        : terminal
          ? "failed"
          : ["session", "creator", "processing"].includes(result.kind)
            ? "ready"
            : "unknown";
  const id = randomUUID(),
    audit = await appendAuditReturningId(tx, {
      workspaceId: workspaceId(operation.workspace_id),
      actorUserId: actorId,
      actorKind: actorId ? "user" : "system",
      action: "publishing.post.observed",
      targetType: "publication_outcome",
      targetId: id,
      metadata: { kind: result.kind },
    }),
    providerReceipt =
      "providerReceipt" in result ? result.providerReceipt : null;
  const [persisted] =
    await tx.execute(sql`INSERT INTO publishing_pilot_post_outcomes(id,workspace_id,protocol,operation_id,phase_id,producer_version,job_fence,kind,reason,remote_id,next_offset,sealed_session,session_key_id,evidence_hash,provider_receipt,actor_user_id,audit_id,result_hash)
 VALUES(${id}::uuid,${operation.workspace_id}::uuid,'pilot_publishing_post_v2',${operation.id}::uuid,${phase?.id ?? null}::uuid,${String(BigInt(operation.version) + BigInt(1))}::bigint,${phase?.fence ?? Number(job?.fence)},${result.kind},${"reason" in result ? result.reason : null},${"remoteId" in result ? result.remoteId : null},NULL,${"sealedSession" in result ? Buffer.from(result.sealedSession) : null},${"sessionKeyId" in result ? result.sessionKeyId : null},${"evidenceHash" in result ? result.evidenceHash : null},${providerReceipt ? JSON.stringify(providerReceipt) : null}::jsonb,${actorId}::uuid,${audit}::uuid,${"0".repeat(64)}) RETURNING result_hash`);
  const changed = await tx.execute(
    sql`UPDATE publishing_pilot_post_operations SET version=version+1,state=${state},final_outcome_id=${terminal ? id : null}::uuid,remote_id=${result.kind === "public" ? result.remoteId : current.remote_id},provider_operation_id=${result.kind === "session" ? result.providerReceipt.publishId : (current as PostOperation & { provider_operation_id: string | null }).provider_operation_id},sealed_session=${result.kind === "session" ? Buffer.from(result.sealedSession) : current.sealed_session},session_key_id=${result.kind === "session" ? result.sessionKeyId : current.session_key_id},updated_at=clock_timestamp() WHERE workspace_id=${operation.workspace_id}::uuid AND id=${operation.id}::uuid AND version=${operation.version}::bigint RETURNING id`,
  );
  if (changed.length !== 1) throw new Error("tiktok_outcome_cas_lost");
  if (
    phase?.kind !== "creator_check" &&
    !["cancelled", "unsent", "nonsubmitted"].includes(result.kind)
  ) {
    const anomaly =
      result.kind === "unknown" &&
      result.reason === "public_cardinality_unavailable";
    await new PublishingRepository(
      tx,
      operation.workspace_id,
    ).appendObservation({
      operationKey: operation.id,
      placementId: operation.placement_id,
      bindingDigest: operation.snapshot_digest,
      observationDigest: String(persisted?.result_hash),
      visibility:
        result.kind === "public" || anomaly
          ? "public"
          : result.kind === "unknown"
            ? "unknown"
            : "processing",
      externalId:
        result.kind === "public"
          ? result.remoteId
          : result.kind === "unknown" &&
              result.reason === "public_cardinality_unavailable"
            ? (result.providerReceipt?.publicIds[0] ?? null)
            : null,
      providerObservedAt: null,
      reason: "reason" in result ? result.reason : null,
    });
  }
  return { applied: true, terminal, outcomeId: id };
}
