import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { AppDb } from "@/lib/db";
import {
  requireServiceWorkspaceInTransaction,
  type ServiceCapability,
  type ServiceWorkspaceContext,
} from "@/lib/jobs/service";
import { providerFetchConfiguration } from "@/modules/creative/infrastructure/provider-fetch-configuration";
import { sealProviderFetchToken } from "@/modules/creative/infrastructure/provider-fetch-token";
import { createPublishingMediaPort } from "@/modules/creative/infrastructure/publishing-media";
import { loadTikTokDistributionDurationInTransaction } from "@/modules/creative/infrastructure/tiktok-distribution-media";
import {
  assertPublicationBudget,
  type PublicationBudget,
  PublicationBudgetError,
} from "../application/pilot-publication-contract";
import type { PublicationLocator } from "../application/pilot-publication-worker";
import {
  type TikTokCreatorInfo,
  tiktokCreatorInfoSchema,
} from "../application/tiktok-publication-contract";
import {
  type TikTokPublicationOutcome,
  type TikTokPublicationPhase,
  tiktokPublicationOutcomeSchema,
} from "../application/tiktok-publication-outcome";
import { writePostOutcomeInTransaction } from "./pilot-publication-outcome";
import {
  loadPostOperation,
  loadPostSnapshot,
  type PostOperation,
} from "./pilot-publication-repository";
import { performTikTokDirectPhase } from "./providers/tiktok-publication";
import { publicationCardinalityAnomaly } from "./publication-cardinality";
import { budgeted, settleKnownOriginal } from "./publication-runtime-budget";
import {
  createDurableCredentialVault,
  publishingKeyringFromEnvironment,
} from "./secrets";
import { tiktokDirectReviewConfiguration } from "./tiktok-publication-configuration";
import { approvedTikTokContext } from "./tiktok-publication-context";
import {
  openTikTokPublicationLocator,
  sealTikTokPublicationLocator,
} from "./tiktok-publication-secret";
import {
  createProviderTransport,
  ProviderRequestNotStartedError,
} from "./transport";

type Keyring = NonNullable<ReturnType<typeof publishingKeyringFromEnvironment>>;
type SourceGrant = Awaited<ReturnType<typeof sealProviderFetchToken>>;
type Claim = {
  closed: false;
  operation: PostOperation;
  phase: { id: string; kind: TikTokPublicationPhase; fence: number };
  context: ServiceWorkspaceContext;
  snapshot: Awaited<ReturnType<typeof loadPostSnapshot>>;
  token?: string;
  keyring: Keyring | null;
  keyId?: string;
  sourceGrant?: SourceGrant;
  freshCreator?: TikTokCreatorInfo;
  late?: TikTokPublicationOutcome;
  manualRead: boolean;
};
type Closed = {
  closed: true;
  state?: "advanced" | "attention";
  settlement?: {
    workspaceId: string;
    jobId: string;
    operationId: string;
    outcomeId: string;
  };
};
function binding(op: PostOperation) {
  return {
    workspaceId: op.workspace_id,
    operationId: op.id,
    snapshotDigest: op.snapshot_digest,
  };
}
function parseLate(raw: unknown) {
  const object = z.record(z.string(), z.unknown()).parse(raw),
    outcome = z.record(z.string(), z.unknown()).parse(object.outcome);
  return tiktokPublicationOutcomeSchema.parse(
    outcome.kind === "session"
      ? {
          ...outcome,
          sealedSession: Buffer.from(String(outcome.sealedSession), "hex"),
        }
      : outcome,
  );
}
export async function runTikTokPublicationOperation(
  db: AppDb,
  cap: ServiceCapability,
  locator: PublicationLocator,
  budget: PublicationBudget,
): Promise<"advanced" | "unchanged" | "attention"> {
  const claimed = await budgeted<Claim | Closed | null>(
    db,
    cap,
    budget,
    async (tx) => {
      await tx.execute(
        sql`SELECT id FROM identity_workspaces WHERE id=${locator.workspaceId}::uuid FOR UPDATE`,
      );
      assertPublicationBudget(budget);
      const [located] = await tx.execute(
        sql`SELECT job_id FROM publishing_pilot_post_operations WHERE workspace_id=${locator.workspaceId}::uuid AND id=${locator.operationId}::uuid AND protocol='pilot_publishing_post_v2'`,
      );
      if (!located) return null;
      const [job] = await tx.execute(
          sql`SELECT *,fence::text,lease_until>clock_timestamp() AS live,execution_deadline<=clock_timestamp() AS overdue,not_before<=clock_timestamp() AS due FROM publishing_jobs WHERE workspace_id=${locator.workspaceId}::uuid AND id=${located.job_id}::uuid FOR UPDATE`,
        ),
        op = await loadPostOperation(
          tx,
          locator.workspaceId,
          locator.operationId,
        );
      if (!op || op.protocol !== "pilot_publishing_post_v2") return null;
      if (op.final_outcome_id)
        return {
          closed: true,
          state: "advanced",
          settlement: {
            workspaceId: op.workspace_id,
            jobId: op.job_id,
            operationId: op.id,
            outcomeId: op.final_outcome_id,
          },
        };
      if (
        !job ||
        !job.due ||
        !["ready", "waiting", "leased", "attention"].includes(
          String(job.status),
        ) ||
        (job.status === "leased" && job.live)
      )
        return null;
      const [facts] = await tx.execute(
        sql`SELECT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=${op.workspace_id}::uuid AND user_id=${op.initiator_user_id}::uuid) AS member,(SELECT owner_user_id FROM identity_workspaces WHERE id=${op.workspace_id}::uuid) AS owner,(SELECT state FROM billing_pilot_grants WHERE id=${op.grant_id}::uuid) AS grant_state,NOT EXISTS(SELECT 1 FROM publishing_pilot_post_phases WHERE operation_id=${op.id}::uuid AND kind<>'creator_check') AS only_creator`,
      );
      const unused =
        !op.provider_operation_id &&
        !op.sealed_session &&
        !op.remote_id &&
        facts?.only_creator === true;
      if (
        unused &&
        (!facts?.member || facts.grant_state !== "active" || job.overdue)
      ) {
        const reason = !facts?.member
          ? "authority_revoked"
          : facts.grant_state !== "active"
            ? "grant_revoked"
            : "schedule_overdue";
        await tx.execute(
          sql`UPDATE publishing_jobs SET status='complete',reason=${reason},lease_until=NULL WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid`,
        );
        const result = await writePostOutcomeInTransaction(tx, cap, op, null, {
          kind: "unsent",
          reason,
        });
        if (!result.outcomeId) throw new Error("tiktok_unused_proof_missing");
        await tx.execute(
          sql`UPDATE publishing_placements SET state='failed',reason=${reason},updated_at=clock_timestamp() WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.placement_id}::uuid AND current_revision=${op.placement_revision}`,
        );
        return {
          closed: true,
          state: "advanced",
          settlement: {
            workspaceId: op.workspace_id,
            jobId: op.job_id,
            operationId: op.id,
            outcomeId: result.outcomeId,
          },
        };
      }
      const [late] = await tx.execute(
        sql`SELECT e.id,e.redacted_evidence FROM publishing_evidence_inbox e JOIN publishing_pilot_post_phases p ON p.workspace_id=e.workspace_id AND p.id::text=e.redacted_evidence->>'phaseId' AND p.operation_id=${op.id}::uuid WHERE e.workspace_id=${op.workspace_id}::uuid AND e.job_id=${op.job_id}::uuid AND e.redacted_evidence->>'protocol'='pilot_publication_late_v2' AND e.redacted_evidence->>'operationId'=${op.id} AND e.fence=p.job_fence AND NOT EXISTS(SELECT 1 FROM publishing_pilot_post_phases used WHERE used.recovery_evidence_id=e.id) AND ((e.redacted_evidence->'outcome'->>'kind'='session' AND ${!op.provider_operation_id && !op.sealed_session && !op.remote_id}) OR (e.redacted_evidence->'outcome'->>'kind' IN ('public','unknown') AND e.redacted_evidence->'outcome'->'providerReceipt'->>'publishId'=${op.provider_operation_id ?? null})) ORDER BY e.recorded_at,e.id LIMIT 1`,
      );
      const [previous] = await tx.execute(
        sql`SELECT p.kind,r.kind AS outcome_kind,r.provider_receipt,r.created_at>clock_timestamp()-interval '5 minutes' AS fresh,(SELECT count(*)::int FROM publishing_pilot_post_phases WHERE operation_id=${op.id}::uuid AND kind='creator_check') AS creator_checks FROM publishing_pilot_post_phases p LEFT JOIN publishing_pilot_post_outcomes r ON r.workspace_id=p.workspace_id AND r.phase_id=p.id WHERE p.workspace_id=${op.workspace_id}::uuid AND p.id=${op.current_phase_id}::uuid`,
      );
      const kind: TikTokPublicationPhase | null = late
        ? "recover"
        : op.provider_operation_id
          ? "verify"
          : unused
            ? previous?.outcome_kind === "creator" &&
              previous.fresh === true &&
              (previous.provider_receipt as { eligible?: boolean } | null)
                ?.eligible === true &&
              op.state === "ready"
              ? "initialize"
              : "creator_check"
            : null;
      const manualRead = job.reason === "read_only_recheck";
      if (
        !kind ||
        (kind === "creator_check" &&
          Number(previous?.creator_checks ?? 0) >= 3) ||
        (kind === "initialize" &&
          (await publicationCardinalityAnomaly(tx, op.workspace_id))) ||
        (kind === "verify" &&
          !manualRead &&
          (await publicationCardinalityAnomaly(tx, op.workspace_id, op.id)))
      ) {
        const reason = !kind
          ? "unknown_create_no_safe_lookup"
          : kind === "creator_check"
            ? "creator_read_budget_exhausted"
            : "public_cardinality_unavailable";
        await tx.execute(
          sql`UPDATE publishing_jobs SET status='attention',reason=${reason},lease_until=NULL WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid`,
        );
        return { closed: true, state: "attention" };
      }
      const observeOnly = kind === "verify" || kind === "recover",
        actor =
          observeOnly &&
          op.observer_user_id &&
          op.observer_user_id === facts?.owner
            ? op.observer_user_id
            : op.initiator_user_id;
      let context: ServiceWorkspaceContext;
      try {
        context = await requireServiceWorkspaceInTransaction(
          tx,
          cap,
          { workspaceId: op.workspace_id, initiatorUserId: actor },
          op.observer_user_id === actor ? "owner" : "member",
        );
      } catch {
        await tx.execute(
          sql`UPDATE publishing_jobs SET status='attention',reason='attention_authority_required',lease_until=NULL WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid`,
        );
        return { closed: true, state: "attention" };
      }
      if (observeOnly && kind !== "recover") {
        const [counts] = await tx.execute(
          sql`SELECT (SELECT count(*)::int FROM publishing_pilot_post_phases WHERE operation_id=${op.id}::uuid AND kind IN ('probe','verify')) AS n,clock_timestamp()<(SELECT min(created_at) FROM publishing_pilot_post_phases WHERE operation_id=${op.id}::uuid AND kind='initialize')+interval '24 hours' AS live,(SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${op.workspace_id}::uuid AND action='publishing.post.rechecked' AND target_type='publication_operation' AND target_id=${op.id}) AS extras,(SELECT min(created_at)>clock_timestamp()-interval '1 hour' FROM identity_audit_events WHERE workspace_id=${op.workspace_id}::uuid AND action='publishing.post.rechecked' AND target_type='publication_operation' AND target_id=${op.id}) AS extra_live,(SELECT count(*)::int FROM publishing_pilot_post_phases WHERE operation_id=${op.id}::uuid AND kind IN ('probe','verify') AND created_at>=(SELECT min(created_at) FROM identity_audit_events WHERE workspace_id=${op.workspace_id}::uuid AND action='publishing.post.rechecked' AND target_type='publication_operation' AND target_id=${op.id})) AS extra_used`,
        );
        if (
          !(!manualRead && Number(counts?.n) < 12 && counts?.live === true) &&
          !(
            Number(counts?.extras) > 0 &&
            Number(counts?.extras) <= 3 &&
            counts?.extra_live === true &&
            Number(counts?.extra_used) < Number(counts?.extras)
          )
        ) {
          await tx.execute(
            sql`UPDATE publishing_jobs SET status='attention',reason='observation_budget_exhausted',lease_until=NULL WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid`,
          );
          return { closed: true, state: "attention" };
        }
      }
      const snapshot = await loadPostSnapshot(tx, op),
        approved = approvedTikTokContext(snapshot),
        keyring = publishingKeyringFromEnvironment();
      const config = tiktokDirectReviewConfiguration(),
        fetchConfig = providerFetchConfiguration();
      if (
        !observeOnly &&
        (!config ||
          !fetchConfig ||
          config.auditRevision !== approved.auditRevision ||
          config.schedulingRevision !== approved.schedulingRevision ||
          config.urlPropertyRevision !== approved.urlPropertyRevision)
      ) {
        await tx.execute(
          sql`UPDATE publishing_jobs SET status='attention',reason='configuration_unavailable',lease_until=NULL WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid`,
        );
        return { closed: true, state: "attention" };
      }
      let token: string | undefined, keyId: string | undefined;
      if (kind !== "recover") {
        if (!keyring) throw new Error("tiktok_original_key_unavailable");
        const credential = await createDurableCredentialVault(keyring).load(
          tx,
          {
            workspaceId: op.workspace_id,
            provider: "tiktok",
            purpose: "publishing",
            subjectRef: op.account_id,
          },
          op.credential_id,
          { actorUserId: null, actorKind: "system" },
        );
        if (
          !credential?.payload.accessToken ||
          !credential.payload.scopes.includes("video.publish")
        )
          throw new Error("tiktok_original_credential_unavailable");
        token = credential.payload.accessToken;
        if (op.provider_operation_id) {
          if (!op.sealed_session || !op.session_key_id)
            throw new Error("tiktok_original_locator_unavailable");
          const original = await openTikTokPublicationLocator(
            keyring,
            op.session_key_id,
            binding(op),
            op.sealed_session,
          );
          if (original.publishId !== op.provider_operation_id)
            throw new Error("tiktok_original_locator_mismatch");
        }
        if (kind === "initialize") {
          keyId = process.env.PUBLISHING_KEYRING_ACTIVE_ID;
          if (!keyId || (await keyring.getKey(keyId))?.byteLength !== 32)
            throw new Error("tiktok_session_key_unavailable");
        }
      }
      const [claimed] = await tx.execute(
          sql`UPDATE publishing_jobs SET status='leased',fence=fence+1,attempts=attempts+1,lease_until=clock_timestamp()+interval '60 seconds',effect_started_at=coalesce(effect_started_at,clock_timestamp()),reason=NULL WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid RETURNING fence::text`,
        ),
        fence = Number(claimed?.fence);
      if (!Number.isSafeInteger(fence))
        throw new Error("tiktok_fence_unavailable");
      if (!observeOnly) {
        const creative = createPublishingMediaPort();
        if (!creative || !snapshot.assetVersion)
          throw new Error("tiktok_media_unavailable");
        const owner = {
            kind: "service" as const,
            capability: cap,
            workspace: context,
            persistedJob: { jobId: op.job_id, fence },
          },
          current = await creative.loadReadyVersion(tx, owner, {
            creativeVersionId: snapshot.creativeVersionId,
            assetId: snapshot.mediaId,
            assetVersion: snapshot.assetVersion,
            requiredUsage: "publishing_video",
          });
        const duration = await loadTikTokDistributionDurationInTransaction(
          tx,
          owner,
          {
            creativeVersionId: snapshot.creativeVersionId,
            assetId: snapshot.mediaId,
            assetVersion: snapshot.assetVersion,
          },
        );
        if (
          current.sha256 !== snapshot.mediaSha256 ||
          current.immutableObjectVersion !== snapshot.immutableObjectVersion ||
          current.executionApprovalId !== snapshot.executionApprovalId ||
          current.provenance.approvalDigest !==
            snapshot.provenanceApprovalDigest ||
          current.sourceRevision !== snapshot.sourceRevision ||
          current.disclosurePolicyRevision !==
            snapshot.disclosurePolicyRevision ||
          current.mandatoryDisclosures.some(
            (value) => !snapshot.disclosures.includes(value),
          ) ||
          duration !== approved.durationMs
        )
          throw new Error("tiktok_media_approval_changed");
      }
      if (kind !== "recover" && assertPublicationBudget(budget) < 6000)
        throw new PublicationBudgetError();
      assertPublicationBudget(budget);
      const phaseId = randomUUID(),
        version = String(BigInt(op.version) + BigInt(1));
      let sourceGrant: SourceGrant | undefined;
      if (kind === "initialize") {
        if (
          !keyring ||
          !keyId ||
          !fetchConfig ||
          !snapshot.immutableObjectVersion ||
          !snapshot.assetVersion
        )
          throw new Error("tiktok_pull_capability_unavailable");
        const [clock] = await tx.execute(
            sql`SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS ms`,
          ),
          issuedAtMs = Number(clock?.ms);
        sourceGrant = await sealProviderFetchToken(keyring, keyId, {
          protocol: "creative_provider_fetch_v1",
          provider: "tiktok_direct",
          workspaceId: op.workspace_id,
          operationId: op.id,
          phaseId,
          jobId: op.job_id,
          jobFence: String(fence),
          placementId: op.placement_id,
          placementRevision: op.placement_revision,
          mediaId: snapshot.mediaId,
          assetVersion: snapshot.assetVersion,
          objectVersionDigest: createHash("sha256")
            .update(snapshot.immutableObjectVersion)
            .digest("hex"),
          checksumSha256: snapshot.mediaSha256,
          byteSize: snapshot.mediaBytes,
          issuedAtMs,
          expiresAtMs: issuedAtMs + 900000,
          origin: fetchConfig.origin,
          urlPropertyRevision: approved.urlPropertyRevision,
        });
      }
      assertPublicationBudget(budget);
      const [ordinal] = await tx.execute(
        sql`SELECT coalesce(max(ordinal),0)+1 AS n FROM publishing_pilot_post_phases WHERE operation_id=${op.id}::uuid`,
      );
      await tx.execute(
        sql`INSERT INTO publishing_pilot_post_phases(id,workspace_id,protocol,operation_id,ordinal,operation_version,job_fence,kind,request_digest,start_offset,actor_user_id,recovery_evidence_id,fetch_token_hash,fetch_expires_at,created_at) VALUES(${phaseId}::uuid,${op.workspace_id}::uuid,'pilot_publishing_post_v2',${op.id}::uuid,${ordinal?.n},${version}::bigint,${fence},${kind},${"0".repeat(64)},0,${actor}::uuid,${kind === "recover" ? String(late?.id) : null}::uuid,${sourceGrant?.tokenDigest ?? null},${sourceGrant ? new Date(sourceGrant.expiresAtMs).toISOString() : null}::timestamptz,coalesce(${sourceGrant ? new Date(sourceGrant.expiresAtMs - 900000).toISOString() : null}::timestamptz,clock_timestamp()))`,
      );
      await tx.execute(
        sql`UPDATE publishing_pilot_post_operations SET version=version+1,state='dispatched',current_phase_id=${phaseId}::uuid,updated_at=clock_timestamp() WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.id}::uuid AND version=${op.version}::bigint`,
      );
      if (kind === "initialize")
        await tx.execute(
          sql`UPDATE publishing_placements SET state='dispatching',reason=NULL,updated_at=clock_timestamp() WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.placement_id}::uuid AND current_revision=${op.placement_revision} AND state='scheduled'`,
        );
      return {
        closed: false,
        operation: {
          ...op,
          version,
          state: "dispatched",
          current_phase_id: phaseId,
        },
        phase: { id: phaseId, kind, fence },
        context,
        snapshot,
        token,
        keyring,
        keyId,
        sourceGrant,
        freshCreator:
          kind === "initialize"
            ? tiktokCreatorInfoSchema.parse(
                (previous?.provider_receipt as { creator?: unknown })?.creator,
              )
            : undefined,
        late:
          kind === "recover" ? parseLate(late?.redacted_evidence) : undefined,
        manualRead,
      };
    },
  ).catch(async (error) => {
    if (error instanceof PublicationBudgetError) throw error;
    await budgeted(db, cap, { deadlineAtMs: Date.now() + 2000 }, async (tx) => {
      await tx.execute(
        sql`SELECT id FROM identity_workspaces WHERE id=${locator.workspaceId}::uuid FOR UPDATE`,
      );
      await tx.execute(
        sql`UPDATE publishing_jobs j SET status=CASE WHEN j.fence=0 THEN 'ready' ELSE 'waiting' END,lease_until=NULL,not_before=clock_timestamp()+interval '30 seconds',reason=CASE WHEN j.reason='read_only_recheck' THEN j.reason ELSE 'preflight_unavailable' END FROM publishing_pilot_post_operations o WHERE o.workspace_id=${locator.workspaceId}::uuid AND o.id=${locator.operationId}::uuid AND o.final_outcome_id IS NULL AND j.workspace_id=o.workspace_id AND j.id=o.job_id AND (j.status IN ('ready','waiting') OR (j.status='leased' AND j.lease_until<=clock_timestamp()))`,
      );
    });
    return { closed: true, state: "attention" } as Closed;
  });
  if (!claimed) return "unchanged";
  if (claimed.closed) {
    if (
      claimed.settlement &&
      !(await settleKnownOriginal(db, cap, claimed.settlement))
    )
      return "attention";
    return claimed.state ?? "attention";
  }
  let result: TikTokPublicationOutcome;
  if (claimed.late) result = claimed.late;
  else
    try {
      const remaining = budget.deadlineAtMs - Date.now(),
        timeout = Math.min(10000, remaining - 5000);
      if (budget.signal?.aborted || timeout < 1000)
        throw new ProviderRequestNotStartedError();
      const transport = createProviderTransport(fetch, {
          deadlineAtMs: budget.deadlineAtMs,
          callerAbortSignal: budget.signal,
        }),
        bounded = {
          request: (
            provider: Parameters<typeof transport.request>[0],
            input: Parameters<typeof transport.request>[1],
          ) => {
            const live = Math.min(
              timeout,
              budget.deadlineAtMs - Date.now() - 5000,
            );
            if (budget.signal?.aborted || live < 1000)
              throw new ProviderRequestNotStartedError();
            return transport.request(provider, { ...input, timeoutMs: live });
          },
        };
      const approved = approvedTikTokContext(claimed.snapshot);
      if (!claimed.token || claimed.phase.kind === "recover")
        throw new ProviderRequestNotStartedError();
      const raw = await performTikTokDirectPhase(bounded, {
        phase: claimed.phase.kind,
        token: claimed.token,
        caption: claimed.snapshot.caption,
        disclosures: claimed.snapshot.disclosures,
        creator: claimed.freshCreator ?? approved.creator,
        consent: approved.consent,
        durationMs: approved.durationMs,
        mediaBytes: claimed.snapshot.mediaBytes,
        publishId: claimed.operation.provider_operation_id ?? undefined,
        sourceUrl: claimed.sourceGrant?.url,
        sourcePrefix: claimed.sourceGrant
          ? new URL(claimed.sourceGrant.url).origin +
            "/api/creative/provider-media"
          : undefined,
      });
      if (raw.kind === "creator")
        result = {
          kind: "creator",
          providerReceipt: {
            protocol: "tiktok_creator_check_v1",
            creator: raw.creator,
            eligible: raw.eligible,
          },
        };
      else if (raw.kind === "session") {
        if (!claimed.keyring || !claimed.keyId || !claimed.sourceGrant)
          throw new Error("original_tiktok_pull_key_missing_after_ack");
        const original = {
          publishId: raw.publishId,
          sourceTokenDigest: claimed.sourceGrant.tokenDigest,
          sourceExpiresAtMs: claimed.sourceGrant.expiresAtMs,
        };
        result = {
          kind: "session",
          sessionKeyId: claimed.keyId,
          sealedSession: await sealTikTokPublicationLocator(
            claimed.keyring,
            claimed.keyId,
            binding(claimed.operation),
            original,
          ),
          providerReceipt: {
            protocol: "tiktok_direct_session_v1",
            ...original,
          },
        };
      } else if (raw.kind === "processing")
        result = { kind: "processing", providerReceipt: raw.receipt };
      else if (raw.kind === "public")
        result = {
          kind: "public",
          remoteId: raw.remoteId,
          evidenceHash: raw.evidenceHash,
          providerReceipt: raw.receipt,
        };
      else
        result = {
          kind: "unknown",
          reason: raw.reason,
          ...(raw.reason === "public_cardinality_unavailable"
            ? { providerReceipt: raw.receipt }
            : {}),
        };
    } catch (error) {
      result =
        error instanceof ProviderRequestNotStartedError
          ? { kind: "nonsubmitted", reason: "deadline_before_dispatch" }
          : { kind: "unknown", reason: "request_uncertain" };
    }
  const completed = await budgeted(
    db,
    cap,
    { deadlineAtMs: Date.now() + 2000 },
    async (tx) => {
      const op = claimed.operation;
      await tx.execute(
        sql`SELECT id FROM identity_workspaces WHERE id=${op.workspace_id}::uuid FOR UPDATE`,
      );
      const applied = await writePostOutcomeInTransaction(
        tx,
        cap,
        op,
        claimed.phase,
        result,
      );
      if (!applied.applied) return;
      const anomaly = await publicationCardinalityAnomaly(
          tx,
          op.workspace_id,
          op.id,
        ),
        noLocator = !op.provider_operation_id && result.kind !== "session",
        attention =
          anomaly ||
          (claimed.manualRead && result.kind !== "public") ||
          (result.kind === "unknown" && noLocator);
      const reason = anomaly
        ? "public_cardinality_unavailable"
        : claimed.manualRead
          ? "read_only_recheck_complete"
          : "reason" in result
            ? result.reason
            : null;
      await tx.execute(
        sql`UPDATE publishing_jobs SET status=${applied.terminal ? "complete" : attention ? "attention" : "waiting"},lease_until=NULL,reason=${reason},not_before=clock_timestamp()+make_interval(secs=>LEAST(7200,30*power(2,(SELECT count(*)::int FROM publishing_pilot_post_phases WHERE operation_id=${op.id}::uuid AND kind IN ('probe','verify'))))) WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid AND fence=${claimed.phase.fence}`,
      );
      await tx.execute(
        sql`UPDATE publishing_placements SET state=${result.kind === "public" ? "published" : applied.terminal ? "failed" : claimed.phase.kind === "creator_check" ? "scheduled" : result.kind === "unknown" ? "outcome_unknown" : "processing"},reason=${reason},updated_at=clock_timestamp() WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.placement_id}::uuid AND current_revision=${op.placement_revision}`,
      );
      return applied;
    },
  );
  if (completed?.terminal && completed.outcomeId)
    await settleKnownOriginal(db, cap, {
      workspaceId: claimed.operation.workspace_id,
      jobId: claimed.operation.job_id,
      operationId: claimed.operation.id,
      outcomeId: completed.outcomeId,
    });
  return result.kind === "unknown" ? "attention" : "advanced";
}
