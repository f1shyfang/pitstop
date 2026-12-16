import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
  type ServiceCapability,
} from "@/lib/jobs/service";
import type {
  InstagramPreflightStage,
  InstagramPublicationPhase,
} from "../application/instagram-publication-contract";
import {
  assertPublicationBudget,
  type PublicationBudget,
} from "../application/pilot-publication-contract";
import type { InstagramPostOperation } from "./instagram-publication-types";
import {
  loadPostOperation,
  loadPostSnapshot,
} from "./pilot-publication-repository";

const uuid = z.uuid(),
  numeric = z.string().regex(/^[1-9][0-9]{0,15}$/u),
  sha = z.string().regex(/^[a-f0-9]{64}$/u);
const operationSchema = z.object({
  id: uuid,
  workspace_id: uuid,
  protocol: z.literal("pilot_publishing_post_v3"),
  provider: z.literal("instagram"),
  policy_hash: sha,
  instagram_review_id: uuid,
  provider_operation_id: z.string().nullable(),
  instagram_container_outcome_id: uuid.nullable(),
  instagram_media_outcome_id: uuid.nullable(),
  placement_id: uuid,
  placement_revision: z.number().int().positive(),
  job_id: uuid,
  initiator_user_id: uuid,
  account_id: uuid,
  account_revision: numeric,
  provider_subject: z.string(),
  credential_id: uuid,
  snapshot_digest: sha,
  reservation_id: uuid,
  grant_id: uuid,
  intent_hash: sha,
  version: numeric,
  state: z.string(),
  next_offset: z.union([z.literal(0), z.literal("0")]).transform(() => 0),
  current_phase_id: uuid.nullable(),
  final_outcome_id: uuid.nullable(),
  remote_id: z.string().nullable(),
  sealed_session: z.null(),
  session_key_id: z.null(),
  observer_user_id: uuid.nullable(),
});
export type InstagramCandidate = Awaited<
  ReturnType<typeof loadInstagramCandidateInTransaction>
>;
/** Persisted IDs remain locators. This only selects an actual bounded phase;
 * it cannot mint a prepared/committed capability or expose a User token. */
export async function loadInstagramCandidateInTransaction(
  tx: AppTx,
  capability: ServiceCapability,
  locator: { workspaceId: string; operationId: string },
  budget: PublicationBudget,
  phaseSlotsRemaining = 4,
) {
  assertServiceCapability(capability, "publishing.jobs.run");
  assertPublicationBudget(budget);
  await tx.execute(
    sql`SELECT id FROM identity_workspaces WHERE id=${locator.workspaceId}::uuid FOR UPDATE`,
  );
  const [located] = await tx.execute(
    sql`SELECT job_id FROM publishing_pilot_post_operations WHERE workspace_id=${locator.workspaceId}::uuid AND id=${locator.operationId}::uuid AND protocol='pilot_publishing_post_v3'`,
  );
  if (!located) return null;
  const [job] = await tx.execute(
    sql`SELECT *,fence::text,not_before<=clock_timestamp() AS due,lease_until>clock_timestamp() AS live,execution_deadline<=clock_timestamp() AS overdue FROM publishing_jobs WHERE workspace_id=${locator.workspaceId}::uuid AND id=${String(located.job_id)}::uuid FOR UPDATE`,
  );
  const base = await loadPostOperation(
    tx,
    locator.workspaceId,
    locator.operationId,
  );
  if (!base || base.protocol !== "pilot_publishing_post_v3") return null;
  const operation: InstagramPostOperation = operationSchema.parse(base);
  // One actual database clock sample after the original workspace/job locks.
  // Future persisted anchors fail closed after wall-clock corrections.
  const [wall] = await tx.execute(sql`SELECT clock_timestamp()::text AS at`);
  if (!wall?.at) throw new Error("instagram_current_database_time_unavailable");
  const nowAt = String(wall.at);
  if (operation.final_outcome_id)
    return { kind: "terminal" as const, operation };
  if (
    !job ||
    !job.due ||
    !["ready", "waiting", "leased", "attention"].includes(String(job.status)) ||
    (job.status === "leased" && job.live)
  )
    return null;
  const [facts] = await tx.execute(
    sql`SELECT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=${operation.workspace_id}::uuid AND user_id=${operation.initiator_user_id}::uuid) AS member,(SELECT owner_user_id FROM identity_workspaces WHERE id=${operation.workspace_id}::uuid) AS current_owner,(SELECT state FROM billing_pilot_grants WHERE id=${operation.grant_id}::uuid) AS grant_state,NOT EXISTS(SELECT 1 FROM publishing_pilot_post_phases WHERE workspace_id=${operation.workspace_id}::uuid AND operation_id=${operation.id}::uuid AND kind IN ('initialize','publish')) AS no_content`,
  );
  if (
    facts?.no_content &&
    !operation.provider_operation_id &&
    !operation.remote_id &&
    (!facts.member || facts.grant_state !== "active" || job.overdue)
  )
    return {
      kind: "unused" as const,
      operation,
      reason: !facts.member
        ? ("authority_revoked" as const)
        : facts.grant_state !== "active"
          ? ("grant_revoked" as const)
          : ("schedule_overdue" as const),
    };
  const [bound] = await tx.execute(
    sql`SELECT publishing_post_v3_assert_bound(${operation.workspace_id}::uuid,${operation.id}::uuid) AS valid`,
  );
  if (bound?.valid !== true)
    throw new Error("instagram_original_binding_unavailable");
  const snapshot = await loadPostSnapshot(tx, operation);
  const [review] = await tx.execute(
    sql`SELECT r.*,r.account_revision::text,r.credential_revision::text FROM publishing_instagram_review_receipts r WHERE r.workspace_id=${operation.workspace_id}::uuid AND r.id=${operation.instagram_review_id}::uuid AND r.result_hash=publishing_instagram_review_receipt_hash(r)`,
  );
  if (!review) throw new Error("instagram_original_review_unavailable");
  const [late] =
    await tx.execute(sql`SELECT e.id,e.redacted_evidence FROM publishing_evidence_inbox e JOIN publishing_pilot_post_phases p ON p.workspace_id=e.workspace_id AND p.operation_id=${operation.id}::uuid AND p.id::text=e.redacted_evidence->>'phaseId' AND p.job_fence=e.fence AND p.kind=e.redacted_evidence->>'sourceKind' AND p.request_digest=e.redacted_evidence->>'sourceRequestDigest'
 WHERE e.workspace_id=${operation.workspace_id}::uuid AND e.job_id=${operation.job_id}::uuid AND e.redacted_evidence->>'protocol'='pilot_publication_late_v3' AND e.redacted_evidence->>'operationId'=${operation.id}
 AND NOT EXISTS(SELECT 1 FROM publishing_pilot_post_phases used WHERE used.workspace_id=e.workspace_id AND used.recovery_evidence_id=e.id) ORDER BY e.recorded_at,e.id LIMIT 1`);
  const [prior] = await tx.execute(sql`SELECT
 (SELECT count(*)::int FROM publishing_pilot_post_phases p WHERE p.workspace_id=${operation.workspace_id}::uuid AND p.operation_id=${operation.id}::uuid AND p.kind='initialize') AS initializes,
 (SELECT count(*)::int FROM publishing_pilot_post_phases p WHERE p.workspace_id=${operation.workspace_id}::uuid AND p.operation_id=${operation.id}::uuid AND p.kind='publish') AS publishes,
 EXISTS(SELECT 1 FROM publishing_pilot_post_phases p LEFT JOIN publishing_pilot_post_outcomes r ON r.workspace_id=p.workspace_id AND r.phase_id=p.id WHERE p.workspace_id=${operation.workspace_id}::uuid AND p.operation_id=${operation.id}::uuid AND p.kind='publish' AND (r.id IS NULL OR r.kind<>'nonsubmitted')) AS possible_publish,
 ((SELECT CASE WHEN p.created_at<=${nowAt}::timestamptz AND r.created_at<=${nowAt}::timestamptz THEN r.provider_receipt->>'status' END FROM publishing_pilot_post_phases p JOIN publishing_pilot_post_outcomes r ON r.workspace_id=p.workspace_id AND r.phase_id=p.id AND r.operation_id=p.operation_id AND r.job_fence=p.job_fence WHERE p.workspace_id=${operation.workspace_id}::uuid AND p.operation_id=${operation.id}::uuid AND p.kind='probe' AND r.kind='container_status' AND r.protocol='pilot_publishing_post_v3' AND r.result_hash=publishing_post_outcome_hash(r) AND r.provider_receipt->>'containerId'=${operation.provider_operation_id} ORDER BY p.ordinal DESC LIMIT 1)='FINISHED' AND ${nowAt}::timestamptz>=(SELECT min(created_at) FROM publishing_pilot_post_phases WHERE workspace_id=${operation.workspace_id}::uuid AND operation_id=${operation.id}::uuid AND kind='initialize') AND ${nowAt}::timestamptz<(SELECT min(created_at) FROM publishing_pilot_post_phases WHERE workspace_id=${operation.workspace_id}::uuid AND operation_id=${operation.id}::uuid AND kind='initialize')+interval '5 minutes') AS finished,
 (SELECT max(r.created_at) FROM publishing_pilot_post_phases p JOIN publishing_pilot_post_outcomes r ON r.workspace_id=p.workspace_id AND r.phase_id=p.id WHERE p.workspace_id=${operation.workspace_id}::uuid AND p.operation_id=${operation.id}::uuid AND p.kind='probe' AND r.kind='container_status') AS last_probe`);
  const readOnly =
    operation.observer_user_id !== null ||
    job.reason === "read_only_recheck" ||
    job.reason === "read_only_recheck_complete";
  let phase: InstagramPublicationPhase | null = null,
    stage: InstagramPreflightStage | undefined;
  if (late) phase = "recover";
  else if (operation.remote_id) phase = "verify";
  else if (!operation.provider_operation_id) {
    if (Number(prior?.initializes) === 0 && !readOnly) {
      phase = "preflight";
      stage = "before_initialize";
    }
  } else if (
    !readOnly &&
    prior?.finished === true &&
    prior.possible_publish !== true &&
    Number(prior.publishes) < 3
  ) {
    phase = "preflight";
    stage = "before_publish";
  } else phase = "probe";
  if (phase === "preflight") {
    const [preflight] =
      await tx.execute(sql`SELECT EXISTS(SELECT 1 FROM publishing_pilot_post_phases p JOIN publishing_pilot_post_outcomes r ON r.workspace_id=p.workspace_id AND r.phase_id=p.id WHERE p.workspace_id=${operation.workspace_id}::uuid AND p.operation_id=${operation.id}::uuid AND p.id=${operation.current_phase_id}::uuid AND p.kind='preflight' AND p.instagram_intent_stage=${stage ?? null} AND r.kind='prerequisites' AND r.created_at>${nowAt}::timestamptz-interval '60 seconds' AND r.created_at<=${nowAt}::timestamptz AND (r.provider_receipt->>'observedAt')::timestamptz>${nowAt}::timestamptz-interval '60 seconds' AND (r.provider_receipt->>'observedAt')::timestamptz<=${nowAt}::timestamptz AND r.provider_receipt->>'credentialFingerprint'=p.observed_credential_fingerprint) AS fresh,
   (SELECT count(*)::int FROM publishing_pilot_post_phases p WHERE p.workspace_id=${operation.workspace_id}::uuid AND p.operation_id=${operation.id}::uuid AND p.kind='preflight' AND p.instagram_intent_stage=${stage ?? null}) AS n`);
    if (preflight?.fresh === true) {
      phase = stage === "before_initialize" ? "initialize" : "publish";
      stage = undefined;
    } else if (Number(preflight?.n) >= 3) phase = null;
  }
  if (
    phase === "preflight" &&
    (phaseSlotsRemaining < 2 || assertPublicationBudget(budget) < 12000)
  )
    return { kind: "yielded" as const, operation };
  const observeOnly =
    phase === "probe" || phase === "verify" || phase === "recover";
  const actorId =
    observeOnly &&
    operation.observer_user_id !== null &&
    operation.observer_user_id === facts?.current_owner
      ? operation.observer_user_id
      : operation.initiator_user_id;
  let context:
    | Awaited<ReturnType<typeof requireServiceWorkspaceInTransaction>>
    | undefined;
  try {
    context = await requireServiceWorkspaceInTransaction(
      tx,
      capability,
      { workspaceId: operation.workspace_id, initiatorUserId: actorId },
      operation.observer_user_id === actorId ? "owner" : "member",
    );
  } catch {
    phase = null;
  }
  if (!phase || !context) {
    await tx.execute(
      sql`UPDATE publishing_jobs SET status='attention',lease_until=NULL,reason='attention_authority_or_lookup_required' WHERE workspace_id=${operation.workspace_id}::uuid AND id=${operation.job_id}::uuid`,
    );
    return { kind: "blocked" as const, operation };
  }
  if (
    !observeOnly &&
    (facts?.grant_state !== "active" || job.overdue || readOnly)
  ) {
    await tx.execute(
      sql`UPDATE publishing_jobs SET status='attention',lease_until=NULL,reason='content_authority_unavailable' WHERE workspace_id=${operation.workspace_id}::uuid AND id=${operation.job_id}::uuid`,
    );
    return { kind: "blocked" as const, operation };
  }
  if (
    (phase === "preflight" || phase === "initialize" || phase === "publish") &&
    (
      await tx.execute(
        sql`SELECT publishing_post_has_cardinality_anomaly(${operation.workspace_id}::uuid) AS anomaly`,
      )
    )[0]?.anomaly
  ) {
    await tx.execute(
      sql`UPDATE publishing_jobs SET status='attention',lease_until=NULL,reason='workspace_public_cardinality_unavailable' WHERE workspace_id=${operation.workspace_id}::uuid AND id=${operation.job_id}::uuid`,
    );
    return { kind: "blocked" as const, operation };
  }
  if (phase === "probe" || phase === "verify") {
    const [counts] =
      await tx.execute(sql`SELECT (SELECT count(*)::int FROM publishing_pilot_post_phases WHERE operation_id=${operation.id}::uuid AND kind IN ('probe','verify')) AS n,
   ${nowAt}::timestamptz>=(SELECT min(created_at) FROM publishing_pilot_post_phases WHERE operation_id=${operation.id}::uuid) AND ${nowAt}::timestamptz<(SELECT min(created_at) FROM publishing_pilot_post_phases WHERE operation_id=${operation.id}::uuid)+interval '24 hours' AS original_live,
   (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${operation.workspace_id}::uuid AND action='publishing.post.rechecked' AND target_type='publication_operation' AND target_id=${operation.id}) AS extras,
   (SELECT min(created_at)>${nowAt}::timestamptz-interval '1 hour' AND min(created_at)<=${nowAt}::timestamptz FROM identity_audit_events WHERE workspace_id=${operation.workspace_id}::uuid AND action='publishing.post.rechecked' AND target_type='publication_operation' AND target_id=${operation.id}) AS extra_live,
   (SELECT count(*)::int FROM publishing_pilot_post_phases WHERE operation_id=${operation.id}::uuid AND kind IN ('probe','verify') AND created_at>=(SELECT min(created_at) FROM identity_audit_events WHERE workspace_id=${operation.workspace_id}::uuid AND action='publishing.post.rechecked' AND target_type='publication_operation' AND target_id=${operation.id})) AS extra_used,
   (SELECT count(*)::int FROM publishing_pilot_post_phases WHERE operation_id=${operation.id}::uuid AND kind='probe') AS probes,
   ${nowAt}::timestamptz>=(SELECT min(created_at) FROM publishing_pilot_post_phases WHERE operation_id=${operation.id}::uuid AND kind='initialize') AND ${nowAt}::timestamptz<(SELECT min(created_at) FROM publishing_pilot_post_phases WHERE operation_id=${operation.id}::uuid AND kind='initialize')+interval '5 minutes' AS processing_live`);
    const allowed =
      (!readOnly && Number(counts?.n) < 12 && counts?.original_live === true) ||
      (Number(counts?.extras) > 0 &&
        Number(counts?.extras) <= 3 &&
        counts?.extra_live === true &&
        Number(counts?.extra_used) < Number(counts?.extras));
    if (
      !allowed ||
      (phase === "probe" &&
        (Number(counts?.probes) >= 5 || counts?.processing_live !== true))
    ) {
      await tx.execute(
        sql`UPDATE publishing_jobs SET status='attention',lease_until=NULL,reason='observation_budget_exhausted' WHERE workspace_id=${operation.workspace_id}::uuid AND id=${operation.job_id}::uuid`,
      );
      return { kind: "blocked" as const, operation };
    }
    if (phase === "probe") {
      const [next] = await tx.execute(
        sql`SELECT max(r.created_at)+interval '60 seconds'>clock_timestamp() AS wait,to_char((max(r.created_at)+interval '60 seconds') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at FROM publishing_pilot_post_phases p JOIN publishing_pilot_post_outcomes r ON r.workspace_id=p.workspace_id AND r.phase_id=p.id WHERE p.workspace_id=${operation.workspace_id}::uuid AND p.operation_id=${operation.id}::uuid AND p.kind='probe'`,
      );
      if (next?.wait === true) {
        await tx.execute(
          sql`UPDATE publishing_jobs SET status='waiting',lease_until=NULL,not_before=${String(next.at)}::timestamptz WHERE workspace_id=${operation.workspace_id}::uuid AND id=${operation.job_id}::uuid`,
        );
        return { kind: "blocked" as const, operation };
      }
    }
  }
  assertPublicationBudget(budget);
  return {
    kind: "candidate" as const,
    operation,
    job,
    snapshot,
    review,
    phase,
    stage,
    observeOnly,
    readOnly,
    context,
    recoveryEvidence: phase === "recover" ? late : null,
  };
}
