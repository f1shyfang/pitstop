import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { appendAuditReturningId, registerAuditActions } from "@/lib/audit";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { type UserId, workspaceId } from "@/modules/identity/domain/ids";
import {
  assertInstagramPhaseOutcome,
  type InstagramPublicationOutcome,
  instagramLateReceiptSchema,
  instagramPublicationOutcomeSchema,
} from "../application/instagram-publication-contract";
import {
  readInstagramDispatchObservation,
  readInstagramPublicObservation,
} from "./instagram-publication-authority";
import type {
  InstagramDispatchObservation,
  InstagramPostOperation,
  InstagramPostPhase,
  InstagramPublicObservation,
} from "./instagram-publication-types";
import { loadPostOperation } from "./pilot-publication-repository";
import { PublishingRepository } from "./repository";
import "./pilot-publication-admission";

registerAuditActions("publishing", {
  "instagram.public_observed": {
    targetType: "instagram_public_receipt",
    metadata: {},
  },
});

const providerId = z.string().regex(/^[1-9][0-9]{0,63}$/u);
const publicFactSchema = z.strictObject({
  containerId: providerId,
  mediaId: providerId,
  ownerId: providerId,
  hashtagId: providerId,
  mediaType: z.literal("VIDEO"),
  mediaProductType: z.literal("REELS"),
  isAiGenerated: z.literal(true),
  pageOrdinal: z.number().int().min(1).max(3),
  observedAt: z.iso.datetime({ offset: true }),
});
const locatorIdsSchema = z.strictObject({
  containerIds: z.array(providerId).max(100),
  mediaIds: z.array(providerId).max(100),
  marked: z.boolean(),
});
function originalSnapshot(
  operation: InstagramPostOperation,
): InstagramPostOperation {
  const nextOffset: unknown = operation.next_offset;
  if (
    operation.protocol !== "pilot_publishing_post_v3" ||
    operation.provider !== "instagram" ||
    operation.sealed_session !== null ||
    operation.session_key_id !== null ||
    (nextOffset !== 0 && nextOffset !== "0")
  )
    throw new Error("instagram_original_binding_mismatch");
  return Object.freeze({ ...operation, next_offset: 0 });
}
function sourceSnapshot(phase: InstagramPostPhase): InstagramPostPhase {
  return Object.freeze({
    id: phase.id,
    kind: phase.kind,
    fence: phase.fence,
    requestDigest: phase.requestDigest,
    ...(phase.preflightStage ? { preflightStage: phase.preflightStage } : {}),
  });
}
function assertOriginalBinding(
  original: InstagramPostOperation,
  current: InstagramPostOperation,
) {
  for (const key of [
    "id",
    "workspace_id",
    "protocol",
    "provider",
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
    "policy_hash",
    "instagram_review_id",
  ] as const)
    if (current[key] !== original[key])
      throw new Error("instagram_original_binding_mismatch");
}
async function requireOriginalSource(
  tx: AppTx,
  operation: InstagramPostOperation,
  phase: InstagramPostPhase,
) {
  const [source] = await tx.execute(
    sql`SELECT kind,job_fence::text AS fence,request_digest FROM publishing_pilot_post_phases WHERE workspace_id=${operation.workspace_id}::uuid AND operation_id=${operation.id}::uuid AND id=${phase.id}::uuid AND protocol='pilot_publishing_post_v3'`,
  );
  if (
    !source ||
    source.kind !== phase.kind ||
    source.fence !== String(phase.fence) ||
    source.request_digest !== phase.requestDigest
  )
    throw new Error("instagram_original_source_mismatch");
}

/** A private closed-executor observation is required before any SQL. A caller's
 * public:true/scalar object, clone or other original phase never mints a fact.
 * Already obtained original facts remain recordable after fence/member loss. */
export async function writeInstagramPublicReceiptInTransaction(
  tx: AppTx,
  capability: ServiceCapability,
  operation: InstagramPostOperation,
  sourcePhase: InstagramPostPhase,
  observation: InstagramPublicObservation,
): Promise<{ receiptId: string; evidenceHash: string }> {
  assertServiceCapability(capability, "publishing.jobs.run");
  const original = originalSnapshot(operation),
    source = sourceSnapshot(sourcePhase);
  const fact = publicFactSchema.parse(
    readInstagramPublicObservation(capability, original, source, observation),
  );
  if (source.kind !== "verify")
    throw new Error("instagram_public_source_mismatch");
  const current = (await loadPostOperation(
    tx,
    original.workspace_id,
    original.id,
    false,
  )) as InstagramPostOperation | undefined;
  if (!current) throw new Error("instagram_original_binding_unavailable");
  assertOriginalBinding(original, current);
  await requireOriginalSource(tx, original, source);
  const [parent] =
    await tx.execute(sql`SELECT r.id AS review_id,r.app_id,r.graph_version,r.hashtag_id,r.required_disclosures,r.resolution_id,r.use_manifest_hash,r.contract_revision,p.observed_credential_fingerprint AS credential_fingerprint,a.id AS attempt_id
 FROM publishing_pilot_post_operations o JOIN publishing_instagram_review_receipts r ON r.workspace_id=o.workspace_id AND r.id=o.instagram_review_id
 JOIN publishing_pilot_post_phases p ON p.workspace_id=o.workspace_id AND p.operation_id=o.id AND p.id=${source.id}::uuid AND p.kind='verify' AND p.job_fence=${source.fence} AND p.request_digest=${source.requestDigest}
 JOIN publishing_instagram_hashtag_attempts a ON a.workspace_id=o.workspace_id AND a.operation_id=o.id AND a.phase_id=p.id AND a.job_fence=p.job_fence AND a.origin_kind='phase' AND a.request_digest=p.request_digest AND a.known_hashtag_id=r.hashtag_id
 WHERE o.workspace_id=${original.workspace_id}::uuid AND o.id=${original.id}::uuid AND o.protocol='pilot_publishing_post_v3' AND o.provider_operation_id=${fact.containerId} AND o.remote_id=${fact.mediaId} AND o.provider_subject=${fact.ownerId} AND r.hashtag_id=${fact.hashtagId}`);
  if (!parent) throw new Error("instagram_public_original_parents_unavailable");
  // Drizzle interpolates an ordinary JS array as a SQL row, not a PostgreSQL
  // text[] parameter. Own and validate the actual DB disclosure tuple before
  // constructing a parameterized ARRAY expression.
  const requiredDisclosures = z
    .tuple([z.literal("synthetic_media")])
    .parse(parent.required_disclosures);
  const disclosureArray = sql`ARRAY[${sql.join(
    requiredDisclosures.map((value) => sql`${value}`),
    sql`, `,
  )}]::text[]`;
  const [existing] = await tx.execute(
    sql`SELECT id,result_hash FROM publishing_instagram_public_receipts r WHERE workspace_id=${original.workspace_id}::uuid AND phase_id=${source.id}::uuid AND operation_id=${original.id}::uuid AND job_fence=${source.fence} AND request_digest=${source.requestDigest} AND result_hash=publishing_instagram_public_receipt_hash(r) AND original_container_id=${fact.containerId} AND original_media_id=${fact.mediaId} AND original_owner_id=${fact.ownerId} AND hashtag_id=${fact.hashtagId} AND page_ordinal=${fact.pageOrdinal} AND observed_at=${fact.observedAt}::timestamptz`,
  );
  if (existing)
    return {
      receiptId: String(existing.id),
      evidenceHash: String(existing.result_hash),
    };
  const id = randomUUID(),
    audit = await appendAuditReturningId(tx, {
      workspaceId: workspaceId(original.workspace_id),
      actorUserId: null,
      actorKind: "system",
      action: "publishing.instagram.public_observed",
      targetType: "instagram_public_receipt",
      targetId: id,
      metadata: {},
    });
  const [persisted] =
    await tx.execute(sql`INSERT INTO publishing_instagram_public_receipts(id,workspace_id,operation_id,phase_id,job_fence,protocol,request_digest,review_receipt_id,tag_attempt_id,hashtag_resolution_id,original_container_id,original_media_id,original_owner_id,app_id,graph_version,hashtag_id,media_type,media_product_type,required_disclosures,is_ai_generated,source_edge,matched_media_id,page_ordinal,identity_fact_hash,original_public_fact_hash,credential_fingerprint,use_manifest_hash,contract_revision,observed_at,audit_id,result_hash)
 VALUES(${id}::uuid,${original.workspace_id}::uuid,${original.id}::uuid,${source.id}::uuid,${source.fence},'instagram_original_top_media_public_v1',${source.requestDigest},${parent.review_id}::uuid,${parent.attempt_id}::uuid,${parent.resolution_id}::uuid,${fact.containerId},${fact.mediaId},${fact.ownerId},${parent.app_id},${parent.graph_version},${fact.hashtagId},'VIDEO','REELS',${disclosureArray},true,'ig_hashtag.top_media',${fact.mediaId},${fact.pageOrdinal},${"0".repeat(64)},${"0".repeat(64)},${parent.credential_fingerprint},${parent.use_manifest_hash},${parent.contract_revision},${fact.observedAt}::timestamptz,${audit}::uuid,${"0".repeat(64)}) RETURNING id,result_hash`);
  if (!persisted) throw new Error("instagram_public_receipt_missing");
  return {
    receiptId: String(persisted.id),
    evidenceHash: String(persisted.result_hash),
  };
}

async function appendLateOriginal(
  tx: AppTx,
  original: InstagramPostOperation,
  source: InstagramPostPhase,
  result: InstagramPublicationOutcome,
) {
  const known =
    (source.kind === "initialize" && result.kind === "container") ||
    (source.kind === "publish" && result.kind === "media") ||
    (source.kind === "verify" &&
      (result.kind === "public" ||
        (result.kind === "unknown" &&
          result.reason === "original_locator_conflict")));
  if (!known) return;
  const envelope = instagramLateReceiptSchema.parse({
    protocol: "pilot_publication_late_v3",
    operationId: original.id,
    phaseId: source.id,
    sourceKind: source.kind,
    sourceRequestDigest: source.requestDigest,
    outcome: result,
  });
  await tx.execute(
    sql`INSERT INTO publishing_evidence_inbox(workspace_id,job_id,fence,evidence_digest,redacted_evidence) VALUES(${original.workspace_id}::uuid,${original.job_id}::uuid,${source.fence},${"0".repeat(64)},${JSON.stringify(envelope)}::jsonb) ON CONFLICT DO NOTHING`,
  );
}

/** Sole V3 completion branch. It records exact original facts, never dispatches
 * provider HTTP or directly settles Billing. The existing private terminal
 * factory verifies any returned terminal original on the caller's same AppTx. */
export async function writeInstagramPostOutcomeInTransaction(
  tx: AppTx,
  capability: ServiceCapability,
  operation: InstagramPostOperation,
  phase: InstagramPostPhase | null,
  raw: InstagramPublicationOutcome | InstagramDispatchObservation,
  actorId: UserId | null = null,
) {
  assertServiceCapability(capability, "publishing.jobs.run");
  const original = originalSnapshot(operation),
    source = phase ? sourceSnapshot(phase) : null;
  let result: InstagramPublicationOutcome | undefined;
  let publicObservation: InstagramPublicObservation | undefined;
  if (source && source.kind !== "recover") {
    const observed = readInstagramDispatchObservation(
      capability,
      original,
      source,
      raw as InstagramDispatchObservation,
    );
    if (observed.kind === "public_observation")
      publicObservation = observed.observation;
    else result = instagramPublicationOutcomeSchema.parse(observed.outcome);
  } else result = instagramPublicationOutcomeSchema.parse(raw);
  if (result) assertInstagramPhaseOutcome(source?.kind ?? null, result);
  const current = (await loadPostOperation(
    tx,
    original.workspace_id,
    original.id,
  )) as InstagramPostOperation | undefined;
  if (current) assertOriginalBinding(original, current);
  if (source) await requireOriginalSource(tx, original, source);
  if (publicObservation) {
    if (!source || source.kind !== "verify" || !current?.remote_id)
      throw new Error("instagram_public_original_locator_unavailable");
    const receipt = await writeInstagramPublicReceiptInTransaction(
      tx,
      capability,
      original,
      source,
      publicObservation,
    );
    result = instagramPublicationOutcomeSchema.parse({
      kind: "public",
      remoteId: current.remote_id,
      evidenceHash: receipt.evidenceHash,
      publicReceiptId: receipt.receiptId,
      providerReceipt: {
        protocol: "instagram_public_v1",
        receiptId: receipt.receiptId,
      },
    });
  }
  if (!result) throw new Error("instagram_original_observation_unavailable");
  assertInstagramPhaseOutcome(source?.kind ?? null, result);
  // Lock first, then evaluate the DB clock in a separate statement. A blocked
  // lock cannot preserve an earlier live-lease answer past its real expiry.
  await tx.execute(
    sql`SELECT id FROM publishing_jobs WHERE workspace_id=${original.workspace_id}::uuid AND id=${original.job_id}::uuid FOR UPDATE`,
  );
  const [job] = await tx.execute(
    sql`SELECT fence::text,status,lease_until>clock_timestamp() AS live FROM publishing_jobs WHERE workspace_id=${original.workspace_id}::uuid AND id=${original.job_id}::uuid`,
  );
  if (result.kind === "public") {
    const [receipt] = await tx.execute(
      sql`SELECT r.id FROM publishing_instagram_public_receipts r WHERE r.workspace_id=${original.workspace_id}::uuid AND r.operation_id=${original.id}::uuid AND r.id=${result.publicReceiptId}::uuid AND r.original_media_id=${result.remoteId} AND r.result_hash=${result.evidenceHash} AND r.result_hash=publishing_instagram_public_receipt_hash(r)`,
    );
    if (!receipt)
      throw new Error("instagram_public_original_receipt_unavailable");
    const [row] = await tx.execute(
      sql`SELECT publishing_post_v3_original_locator_ids(${original.workspace_id}::uuid,${original.id}::uuid) AS ids`,
    );
    const ids = locatorIdsSchema.parse(row?.ids);
    if (ids.marked || ids.containerIds.length > 1 || ids.mediaIds.length > 1)
      result = instagramPublicationOutcomeSchema.parse({
        kind: "unknown",
        reason: "original_locator_conflict",
        providerReceipt: {
          protocol: "instagram_locator_conflict_v1",
          containerIds: ids.containerIds,
          mediaIds: ids.mediaIds,
        },
      });
  }
  if (
    !current ||
    current.version !== original.version ||
    current.final_outcome_id ||
    (source &&
      (current.current_phase_id !== source.id ||
        job?.fence !== String(source.fence) ||
        job.status !== "leased" ||
        job.live !== true))
  ) {
    if (source) await appendLateOriginal(tx, original, source, result);
    return { applied: false, terminal: false, outcomeId: null };
  }
  const terminal =
    result.kind === "public" ||
    result.kind === "cancelled" ||
    result.kind === "unsent" ||
    (result.kind === "nonsubmitted" && source?.kind === "initialize");
  const state =
    result.kind === "public"
      ? "published"
      : result.kind === "cancelled"
        ? "cancelled"
        : terminal
          ? "failed"
          : [
                "prerequisites",
                "container",
                "container_status",
                "media",
              ].includes(result.kind)
            ? "ready"
            : "unknown";
  const id = randomUUID(),
    audit = await appendAuditReturningId(tx, {
      workspaceId: workspaceId(original.workspace_id),
      actorUserId: actorId,
      actorKind: actorId ? "user" : "system",
      action: "publishing.post.observed",
      targetType: "publication_outcome",
      targetId: id,
      metadata: { kind: result.kind },
    });
  const [persisted] =
    await tx.execute(sql`INSERT INTO publishing_pilot_post_outcomes(id,workspace_id,protocol,operation_id,phase_id,producer_version,job_fence,kind,reason,remote_id,next_offset,sealed_session,session_key_id,evidence_hash,provider_receipt,instagram_public_receipt_id,actor_user_id,audit_id,result_hash)
 VALUES(${id}::uuid,${original.workspace_id}::uuid,'pilot_publishing_post_v3',${original.id}::uuid,${source?.id ?? null}::uuid,${String(BigInt(original.version) + BigInt(1))}::bigint,${source?.fence ?? Number(job?.fence)},${result.kind},${"reason" in result ? result.reason : null},${"remoteId" in result ? result.remoteId : null},NULL,NULL,NULL,${"evidenceHash" in result ? result.evidenceHash : null},${"providerReceipt" in result ? JSON.stringify(result.providerReceipt) : null}::jsonb,${result.kind === "public" ? result.publicReceiptId : null}::uuid,${actorId}::uuid,${audit}::uuid,${"0".repeat(64)}) RETURNING result_hash`);
  const changed = await tx.execute(
    sql`UPDATE publishing_pilot_post_operations SET version=version+1,state=${state},final_outcome_id=${terminal ? id : null}::uuid,remote_id=${result.kind === "media" ? result.remoteId : current.remote_id},provider_operation_id=${result.kind === "container" ? result.providerReceipt.containerId : current.provider_operation_id},instagram_container_outcome_id=${result.kind === "container" ? id : current.instagram_container_outcome_id}::uuid,instagram_media_outcome_id=${result.kind === "media" ? id : current.instagram_media_outcome_id}::uuid,updated_at=clock_timestamp() WHERE workspace_id=${original.workspace_id}::uuid AND id=${original.id}::uuid AND version=${original.version}::bigint RETURNING id`,
  );
  if (changed.length !== 1) throw new Error("instagram_outcome_cas_lost");
  if (
    !["cancelled", "unsent", "nonsubmitted", "prerequisites"].includes(
      result.kind,
    )
  )
    await new PublishingRepository(tx, original.workspace_id).appendObservation(
      {
        operationKey: original.id,
        placementId: original.placement_id,
        bindingDigest: original.snapshot_digest,
        observationDigest: String(persisted?.result_hash),
        visibility:
          result.kind === "public"
            ? "public"
            : result.kind === "unknown"
              ? "unknown"
              : "processing",
        externalId: result.kind === "public" ? result.remoteId : null,
        providerObservedAt: null,
        reason: "reason" in result ? result.reason : null,
      },
    );
  return { applied: true, terminal, outcomeId: id };
}
