import type { InstagramPublicationOutcome } from "../application/instagram-publication-contract";
import type {
  TikTokPublicationOutcome,
  TikTokPublicationPhase,
} from "../application/tiktok-publication-outcome";
import { writeInstagramPostOutcomeInTransaction } from "./instagram-publication-outcome";
import type {
  InstagramDispatchObservation,
  InstagramPostOperation,
  InstagramPostPhase,
} from "./instagram-publication-types";
import { writeTikTokPostOutcomeInTransaction } from "./tiktok-publication-outcome";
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
  assertPhaseOutcome,
  type PublicationOutcome,
  type PublicationPhase,
  publicationOutcomeSchema,
} from "../application/pilot-publication-contract";
import {
  loadPostOperation,
  type PostOperation,
} from "./pilot-publication-repository";
import { PublishingRepository } from "./repository";
import "./pilot-publication-admission";

/** Sole phase completion writer for runner and original unused cancellation.
 * Live phase fence gates application; stale observations go to the existing
 * evidence inbox and never change capacity or authorize another request. */
export async function writePostOutcomeInTransaction(
  tx: AppTx,
  capability: ServiceCapability,
  operation: PostOperation,
  phase:
    | {
        id: string;
        kind: PublicationPhase | TikTokPublicationPhase;
        fence: number;
      }
    | InstagramPostPhase
    | null,
  raw:
    | PublicationOutcome
    | TikTokPublicationOutcome
    | InstagramPublicationOutcome
    | InstagramDispatchObservation,
  actorId: UserId | null = null,
) {
  assertServiceCapability(capability, "publishing.jobs.run");
  if (operation.protocol === "pilot_publishing_post_v3") {
    if (phase && !("requestDigest" in phase))
      throw new Error("instagram_original_phase_digest_required");
    return writeInstagramPostOutcomeInTransaction(
      tx,
      capability,
      operation as InstagramPostOperation,
      phase as InstagramPostPhase | null,
      raw as InstagramPublicationOutcome | InstagramDispatchObservation,
      actorId,
    );
  }
  if (operation.protocol === "pilot_publishing_post_v2") {
    if (phase?.kind === "upload")
      throw new Error("publication_protocol_phase_mismatch");
    return writeTikTokPostOutcomeInTransaction(
      tx,
      capability,
      operation,
      phase as {
        id: string;
        kind: TikTokPublicationPhase;
        fence: number;
      } | null,
      raw as TikTokPublicationOutcome,
      actorId,
    );
  }
  if (phase?.kind === "creator_check")
    throw new Error("publication_protocol_phase_mismatch");
  const result = publicationOutcomeSchema.parse(raw);
  assertPhaseOutcome((phase?.kind ?? null) as PublicationPhase | null, result);
  const current = await loadPostOperation(
    tx,
    operation.workspace_id,
    operation.id,
  );
  const [job] = await tx.execute(
    sql`SELECT fence::text,status,lease_until>clock_timestamp() AS live FROM publishing_jobs WHERE workspace_id=${operation.workspace_id}::uuid AND id=${operation.job_id}::uuid FOR UPDATE`,
  );
  if (
    !current ||
    current.version !== operation.version ||
    (current.current_phase_id !== phase?.id &&
      !(phase === null && current.current_phase_id === null)) ||
    current.final_outcome_id ||
    (phase &&
      (job?.fence !== String(phase.fence) ||
        job.status !== "leased" ||
        job.live !== true))
  ) {
    if (phase && ["session", "video", "public"].includes(result.kind)) {
      const envelope = {
        protocol: "pilot_publication_late_v1",
        operationId: operation.id,
        phaseId: phase.id,
        outcome:
          result.kind === "session"
            ? {
                kind: result.kind,
                sealedSession: Buffer.from(result.sealedSession).toString(
                  "hex",
                ),
                sessionKeyId: result.sessionKeyId,
              }
            : result,
      };
      await tx.execute(
        sql`INSERT INTO publishing_evidence_inbox(workspace_id,job_id,fence,evidence_digest,redacted_evidence) VALUES(${operation.workspace_id}::uuid,${operation.job_id}::uuid,${phase.fence},encode(digest(${JSON.stringify(envelope)},'sha256'),'hex'),${JSON.stringify(envelope)}::jsonb) ON CONFLICT DO NOTHING`,
      );
    }
    return { applied: false, terminal: false, outcomeId: null };
  }
  const id = randomUUID(),
    audit = await appendAuditReturningId(tx, {
      workspaceId: workspaceId(operation.workspace_id),
      actorUserId: actorId,
      actorKind: actorId ? "user" : "system",
      action: "publishing.post.observed",
      targetType: "publication_outcome",
      targetId: id,
      metadata: { kind: result.kind },
    });
  const terminal =
    result.kind === "public" ||
    ["cancelled", "unsent"].includes(result.kind) ||
    (result.kind === "nonsubmitted" && phase?.kind === "initialize");
  const nextState =
    result.kind === "public"
      ? "published"
      : result.kind === "cancelled"
        ? "cancelled"
        : terminal
          ? "failed"
          : ["session", "progress", "video"].includes(result.kind)
            ? "ready"
            : "unknown";
  const [persisted] =
    await tx.execute(sql`INSERT INTO publishing_pilot_post_outcomes(id,workspace_id,operation_id,phase_id,producer_version,job_fence,kind,reason,remote_id,next_offset,sealed_session,session_key_id,evidence_hash,actor_user_id,audit_id,result_hash)
 VALUES(${id}::uuid,${operation.workspace_id}::uuid,${operation.id}::uuid,${phase?.id ?? null}::uuid,${String(BigInt(operation.version) + BigInt(1))}::bigint,${phase?.fence ?? 0},${result.kind},${"reason" in result ? result.reason : null},${"remoteId" in result ? result.remoteId : null},${"nextOffset" in result ? result.nextOffset : null},${"sealedSession" in result ? Buffer.from(result.sealedSession) : null},${"sessionKeyId" in result ? result.sessionKeyId : null},${"evidenceHash" in result ? result.evidenceHash : null},${actorId}::uuid,${audit}::uuid,${"0".repeat(64)}) RETURNING result_hash`);
  const changed =
    await tx.execute(sql`UPDATE publishing_pilot_post_operations SET version=version+1,state=${nextState},final_outcome_id=${terminal ? id : null}::uuid,
  sealed_session=${result.kind === "session" ? Buffer.from(result.sealedSession) : operation.sealed_session},session_key_id=${result.kind === "session" ? result.sessionKeyId : operation.session_key_id},next_offset=${result.kind === "progress" ? result.nextOffset : operation.next_offset},remote_id=${result.kind === "video" ? result.remoteId : operation.remote_id},updated_at=clock_timestamp()
  WHERE workspace_id=${operation.workspace_id}::uuid AND id=${operation.id}::uuid AND version=${operation.version}::bigint RETURNING id`);
  if (changed.length !== 1) throw new Error("publication_outcome_cas_lost");
  if (
    ["session", "progress", "video", "public", "unknown"].includes(result.kind)
  )
    await new PublishingRepository(
      tx,
      operation.workspace_id,
    ).appendObservation({
      operationKey: operation.id,
      placementId: operation.placement_id,
      bindingDigest: operation.snapshot_digest,
      observationDigest: String(persisted?.result_hash),
      visibility:
        result.kind === "public"
          ? "public"
          : result.kind === "unknown"
            ? "unknown"
            : "processing",
      externalId: "remoteId" in result ? result.remoteId : operation.remote_id,
      providerObservedAt: null,
      reason: "reason" in result ? result.reason : null,
    });
  return { applied: true, terminal, outcomeId: id };
}
