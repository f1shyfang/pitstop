import { runInstagramPublicationOperation } from "./instagram-publication-authority";
import { hasYouTubePublicationGrant } from "../domain/youtube-scopes";
import { publicationCardinalityAnomaly } from "./publication-cardinality";
import { budgeted, settleKnownOriginal } from "./publication-runtime-budget";
import { runTikTokPublicationOperation } from "./tiktok-publication-runtime";
import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { appendAuditReturningId } from "@/lib/audit";
import { type AppDb, getDb } from "@/lib/db";
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
  type ServiceCapability,
  type ServiceWorkspaceContext,
} from "@/lib/jobs/service";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import { createPublishingMediaPort } from "@/modules/creative/infrastructure/publishing-media";
import {
  assertPublicationBudget,
  type PublicationBatchInput,
  type PublicationBudget,
  PublicationBudgetError,
  type PublicationOutcome,
  type PublicationPhase,
} from "../application/pilot-publication-contract";
import { createPilotPublicationWorker } from "../application/pilot-publication-worker";
import type { PublishingOwnerContext } from "../application/ports";
import {
  openPublicationSession,
  sealPublicationSession,
} from "./pilot-publication-cryptography";
import { writePostOutcomeInTransaction } from "./pilot-publication-outcome";
import {
  loadPostOperation,
  loadPostSnapshot,
  nextPostPhase,
  type PostOperation,
} from "./pilot-publication-repository";
import {
  assertYouTubeSnapshot,
  performYouTubePublicationPhase,
} from "./providers/youtube-publication";
import {
  createDurableCredentialVault,
  publishingKeyringFromEnvironment,
} from "./secrets";
import {
  createProviderTransport,
  ProviderRequestNotStartedError,
} from "./transport";

function secretBinding(operation: PostOperation) {
  return {
    workspaceId: operation.workspace_id,
    operationId: operation.id,
    provider: "youtube" as const,
    snapshotDigest: operation.snapshot_digest,
  };
}
function parseLateOutcome(value: Record<string, unknown>): PublicationOutcome {
  const result = value.outcome as Record<string, unknown>;
  if (result?.kind === "session" && typeof result.sealedSession === "string")
    return {
      kind: "session",
      sealedSession: Buffer.from(result.sealedSession, "hex"),
      sessionKeyId: String(result.sessionKeyId),
    };
  if (result?.kind === "video")
    return { kind: "video", remoteId: String(result.remoteId) };
  if (result?.kind === "public")
    return {
      kind: "public",
      remoteId: String(result.remoteId),
      evidenceHash: String(result.evidenceHash),
    };
  throw new Error("original_late_receipt_unavailable");
}
export function createPilotPublicationRuntime(db: AppDb) {
  return createPilotPublicationWorker({
    discover: (cap, limit, budget) =>
      budgeted(db, cap, budget, async (tx) => {
        const [schema] = await tx.execute(
          sql`SELECT to_regclass('creative_instagram_copy_retentions') IS NOT NULL AS installed`,
        );
        const regular = sql`(o.final_outcome_id IS NULL AND (j.status IN ('ready','waiting') OR (j.status='leased' AND j.lease_until<=clock_timestamp()) OR (o.protocol IN ('pilot_publishing_post_v2','pilot_publishing_post_v3') AND j.status='attention' AND NOT EXISTS(SELECT 1 FROM publishing_pilot_post_phases p WHERE p.operation_id=o.id AND p.kind<>(CASE o.protocol WHEN 'pilot_publishing_post_v3' THEN 'preflight' ELSE 'creator_check' END)) AND (j.execution_deadline<=clock_timestamp() OR NOT EXISTS(SELECT 1 FROM identity_memberships m WHERE m.workspace_id=o.workspace_id AND m.user_id=o.initiator_user_id) OR EXISTS(SELECT 1 FROM billing_pilot_grants g WHERE g.id=o.grant_id AND g.state='revoked'))))) OR (o.final_outcome_id IS NOT NULL AND EXISTS(SELECT 1 FROM billing_pilot_reservations r WHERE r.id=o.reservation_id AND r.state='held'))`;
        const retained =
          schema?.installed === true
            ? sql` OR (o.protocol='pilot_publishing_post_v3' AND o.final_outcome_id IS NOT NULL AND EXISTS(SELECT 1 FROM billing_pilot_reservations r WHERE r.workspace_id=o.workspace_id AND r.id=o.reservation_id AND r.state IN ('captured','released')) AND EXISTS(SELECT 1 FROM creative_instagram_copy_retentions t WHERE t.workspace_id=o.workspace_id AND t.placement_id=o.placement_id AND t.placement_revision=o.placement_revision AND t.released_at IS NULL))`
            : sql``;
        // One due-order merge gives terminal cleanup the same bounded scheduling
        // opportunity as regular work. Locators never confer settlement rights.
        const rows = await tx.execute(
          sql`SELECT o.id,o.workspace_id FROM publishing_pilot_post_operations o JOIN publishing_jobs j ON j.workspace_id=o.workspace_id AND j.id=o.job_id WHERE j.not_before<=clock_timestamp() AND (${regular}${retained}) ORDER BY j.not_before,j.id LIMIT ${limit}`,
        );
        return rows.map((r) => ({
          workspaceId: String(r.workspace_id),
          operationId: String(r.id),
        }));
      }),
    runOne: async (cap, locator, budget) => {
      const [cohort] = await budgeted(db, cap, budget, (tx) =>
        tx.execute(
          sql`SELECT protocol FROM publishing_pilot_post_operations WHERE workspace_id=${locator.workspaceId}::uuid AND id=${locator.operationId}::uuid`,
        ),
      );
      if (cohort?.protocol === "pilot_publishing_post_v3")
        return runInstagramPublicationOperation(db, cap, locator, budget);
      if (cohort?.protocol === "pilot_publishing_post_v2")
        return runTikTokPublicationOperation(db, cap, locator, budget);
      const claimed = await budgeted(db, cap, budget, async (tx) => {
        // Persisted locator is not authority. Workspace lock precedes job/operation.
        await tx.execute(
          sql`SELECT id FROM identity_workspaces WHERE id=${locator.workspaceId}::uuid FOR UPDATE`,
        );
        const [located] = await tx.execute(
          sql`SELECT job_id FROM publishing_pilot_post_operations WHERE workspace_id=${locator.workspaceId}::uuid AND id=${locator.operationId}::uuid`,
        );
        if (!located) return null;
        const [job] = await tx.execute(
          sql`SELECT *,fence::text,lease_until>clock_timestamp() AS live,execution_deadline<=clock_timestamp() AS overdue,not_before<=clock_timestamp() AS due FROM publishing_jobs WHERE workspace_id=${locator.workspaceId}::uuid AND id=${located.job_id}::uuid FOR UPDATE`,
        );
        const op = await loadPostOperation(
          tx,
          locator.workspaceId,
          locator.operationId,
        );
        if (op?.final_outcome_id)
          return {
            closed: true as const,
            state: "advanced" as const,
            pendingSettlement: {
              workspaceId: op.workspace_id,
              jobId: op.job_id,
              operationId: op.id,
              outcomeId: op.final_outcome_id,
            },
          };
        if (
          !op ||
          op.final_outcome_id ||
          !job ||
          !job.due ||
          !["ready", "waiting", "leased"].includes(String(job.status)) ||
          (job.status === "leased" && job.live)
        )
          return null;
        const [authority] = await tx.execute(
          sql`SELECT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=${op.workspace_id}::uuid AND user_id=${op.initiator_user_id}::uuid) AS member,(SELECT owner_user_id FROM identity_workspaces WHERE id=${op.workspace_id}::uuid) AS current_owner,(SELECT state FROM billing_pilot_grants WHERE id=${op.grant_id}::uuid) AS grant_state`,
        );
        if (
          op.current_phase_id === null &&
          job.fence === "0" &&
          job.attempts === 0 &&
          job.effect_started_at === null &&
          (!authority?.member ||
            authority.grant_state !== "active" ||
            job.overdue)
        ) {
          const reason = !authority?.member
            ? "authority_revoked"
            : authority.grant_state !== "active"
              ? "grant_revoked"
              : "schedule_overdue";
          await tx.execute(
            sql`UPDATE publishing_jobs SET status='complete',reason=${reason} WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid`,
          );
          const unused = await writePostOutcomeInTransaction(
            tx,
            cap,
            op,
            null,
            {
              kind: "unsent",
              reason,
            },
          );
          await tx.execute(
            sql`UPDATE publishing_placements SET state='failed',reason=${reason},updated_at=clock_timestamp() WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.placement_id}::uuid AND current_revision=${op.placement_revision}`,
          );
          return {
            closed: true as const,
            state: "advanced" as const,
            pendingSettlement: {
              workspaceId: op.workspace_id,
              jobId: op.job_id,
              operationId: op.id,
              outcomeId: unused.outcomeId!,
            },
          };
        }
        const [late] =
          await tx.execute(sql`SELECT e.id,e.redacted_evidence FROM publishing_evidence_inbox e JOIN publishing_pilot_post_phases p ON p.workspace_id=e.workspace_id AND p.id::text=e.redacted_evidence->>'phaseId'
     WHERE e.workspace_id=${op.workspace_id}::uuid AND e.job_id=${op.job_id}::uuid AND e.redacted_evidence->>'protocol'='pilot_publication_late_v1' AND e.redacted_evidence->>'operationId'=${op.id}
     AND e.fence=p.job_fence
     AND ((e.redacted_evidence->'outcome'->>'kind'='session' AND ${op.sealed_session === null} AND ${op.remote_id === null} AND ${Number(op.next_offset)}=0)
       OR (e.redacted_evidence->'outcome'->>'kind'='video' AND (${op.remote_id}::text IS NULL OR e.redacted_evidence->'outcome'->>'remoteId'=${op.remote_id}))
       OR (e.redacted_evidence->'outcome'->>'kind'='public' AND e.redacted_evidence->'outcome'->>'remoteId'=${op.remote_id})) AND NOT EXISTS(SELECT 1 FROM publishing_pilot_post_phases used WHERE used.recovery_evidence_id=e.id) ORDER BY e.recorded_at,e.id LIMIT 1`);
        const readOnly =
          op.observer_user_id !== null ||
          job.reason === "read_only_recheck" ||
          job.reason === "read_only_recheck_complete";
        const proposed = nextPostPhase(op);
        const kind: PublicationPhase | null =
          late && ["ready", "unknown", "dispatched"].includes(op.state)
            ? "recover"
            : readOnly && proposed === "upload"
              ? "probe"
              : proposed;
        if (!kind) {
          await tx.execute(
            sql`UPDATE publishing_jobs SET status='attention',reason='unknown_create_no_safe_lookup',lease_until=NULL WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid`,
          );
          return { closed: true as const };
        }
        if (
          ["initialize", "upload"].includes(kind) &&
          (await publicationCardinalityAnomaly(tx, op.workspace_id))
        ) {
          await tx.execute(
            sql`UPDATE publishing_jobs SET status='attention',reason='workspace_public_cardinality_unavailable',lease_until=NULL WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid`,
          );
          return { closed: true as const, state: "attention" as const };
        }
        const observeOnly = ["probe", "verify", "recover"].includes(kind),
          actorId =
            observeOnly &&
            op.observer_user_id !== null &&
            op.observer_user_id === authority?.current_owner
              ? op.observer_user_id
              : op.initiator_user_id;
        let context: ServiceWorkspaceContext;
        try {
          context = await requireServiceWorkspaceInTransaction(
            tx,
            cap,
            { workspaceId: op.workspace_id, initiatorUserId: actorId },
            op.observer_user_id === actorId ? "owner" : "member",
          );
        } catch {
          await tx.execute(
            sql`UPDATE publishing_jobs SET status='attention',reason='attention_authority_required',lease_until=NULL WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid`,
          );
          return { closed: true as const };
        }
        const [observations] = await tx.execute(sql`SELECT
          (SELECT count(*)::int FROM publishing_pilot_post_phases WHERE operation_id=${op.id}::uuid AND kind IN ('probe','verify')) AS n,
          (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${op.workspace_id}::uuid AND action='publishing.post.rechecked' AND target_type='publication_operation' AND target_id=${op.id}) AS extras,
          (SELECT min(created_at)>clock_timestamp()-interval '1 hour' FROM identity_audit_events WHERE workspace_id=${op.workspace_id}::uuid AND action='publishing.post.rechecked' AND target_type='publication_operation' AND target_id=${op.id}) AS extra_live,
          (SELECT count(*)::int FROM publishing_pilot_post_phases WHERE operation_id=${op.id}::uuid AND kind IN ('probe','verify') AND created_at>=(SELECT min(created_at) FROM identity_audit_events WHERE workspace_id=${op.workspace_id}::uuid AND action='publishing.post.rechecked' AND target_type='publication_operation' AND target_id=${op.id})) AS extra_used,
          clock_timestamp()<(SELECT min(created_at) FROM publishing_pilot_post_phases WHERE operation_id=${op.id}::uuid)+interval '24 hours' AS original_live`);
        const originalBudget =
            !readOnly &&
            Number(observations?.n) < 12 &&
            observations?.original_live === true,
          extraBudget =
            Number(observations?.extras) > 0 &&
            Number(observations?.extras) <= 3 &&
            observations?.extra_live === true &&
            Number(observations?.extra_used) < Number(observations?.extras);
        if (
          observeOnly &&
          kind !== "recover" &&
          !originalBudget &&
          !extraBudget
        ) {
          await tx.execute(
            sql`UPDATE publishing_jobs SET status='attention',reason='observation_budget_exhausted',lease_until=NULL WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid`,
          );
          return { closed: true as const };
        }
        // Current optional prerequisites fail before a durable dispatch marker.
        const keyring = publishingKeyringFromEnvironment(),
          creative = createPublishingMediaPort();
        if (kind !== "recover" && (!keyring || (!observeOnly && !creative))) {
          await tx.execute(
            sql`UPDATE publishing_jobs SET status='ready',reason='configuration_unavailable',lease_until=NULL,not_before=clock_timestamp()+interval '30 seconds' WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid`,
          );
          return { closed: true as const };
        }
        const snapshot = await loadPostSnapshot(tx, op);
        assertYouTubeSnapshot(snapshot);
        let token: string | undefined, uploadUrl: string | undefined;
        if (kind !== "recover") {
          if (!keyring) throw new Error("publication_key_unavailable");
          const loaded = await createDurableCredentialVault(keyring).load(
            tx,
            {
              workspaceId: op.workspace_id,
              provider: "youtube",
              purpose: "publishing",
              subjectRef: op.account_id,
            },
            op.credential_id,
            { actorUserId: null, actorKind: "system" },
          );
          if (!loaded || !loaded.payload.accessToken) {
            await tx.execute(
              sql`UPDATE publishing_jobs SET status='attention',reason='original_credential_unavailable',lease_until=NULL WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid`,
            );
            return { closed: true as const };
          }
          if (!hasYouTubePublicationGrant(loaded.payload.scopes))
            throw new Error("original_youtube_read_write_grant_unavailable");
          token = loaded.payload.accessToken;
          if (op.sealed_session && op.session_key_id)
            uploadUrl = await openPublicationSession(
              keyring,
              op.session_key_id,
              secretBinding(op),
              op.sealed_session,
            );
        }
        const [claimed] = await tx.execute(
          sql`UPDATE publishing_jobs SET status='leased',fence=fence+1,attempts=attempts+1,lease_until=clock_timestamp()+interval '60 seconds',effect_started_at=coalesce(effect_started_at,clock_timestamp()),reason=NULL WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid RETURNING fence::text`,
        );
        const fence = Number(claimed?.fence);
        if (!Number.isSafeInteger(fence))
          throw new Error("publication_fence_unavailable");
        if (!observeOnly) {
          if (!creative) throw new Error("publication_media_unavailable");
          const serviceContext: PublishingOwnerContext = {
            kind: "service",
            capability: cap,
            workspace: context,
            persistedJob: { jobId: op.job_id, fence },
          };
          const current = await creative.loadReadyVersion(tx, serviceContext, {
            creativeVersionId: snapshot.creativeVersionId,
            assetId: snapshot.mediaId,
            assetVersion: snapshot.assetVersion!,
            requiredUsage: "publishing_video",
          });
          if (
            current.sha256 !== snapshot.mediaSha256 ||
            current.immutableObjectVersion !==
              snapshot.immutableObjectVersion ||
            current.executionApprovalId !== snapshot.executionApprovalId ||
            current.sourceRevision !== snapshot.sourceRevision ||
            current.disclosurePolicyRevision !==
              snapshot.disclosurePolicyRevision ||
            current.provenance.approvalDigest !==
              snapshot.provenanceApprovalDigest ||
            current.mandatoryDisclosures.some(
              (v) => !snapshot.disclosures.includes(v),
            )
          )
            throw new Error("publication_media_approval_changed");
        }
        if (kind !== "recover" && assertPublicationBudget(budget) < 6000)
          throw new PublicationBudgetError();
        assertPublicationBudget(budget);
        const id = randomUUID(),
          version = String(BigInt(op.version) + BigInt(1));
        const [ordinal] = await tx.execute(
          sql`SELECT coalesce(max(ordinal),0)+1 AS n FROM publishing_pilot_post_phases WHERE operation_id=${op.id}::uuid`,
        );
        const digest = createHash("sha256")
          .update(
            canonicalJson({
              protocol: op.protocol ?? "pilot_publishing_post_v1",
              operationId: op.id,
              snapshotDigest: op.snapshot_digest,
              kind,
              startOffset: Number(op.next_offset),
              remoteId: op.remote_id,
              sessionHash: op.sealed_session
                ? createHash("sha256").update(op.sealed_session).digest("hex")
                : null,
            }),
          )
          .digest("hex");
        await tx.execute(
          sql`INSERT INTO publishing_pilot_post_phases(id,workspace_id,operation_id,ordinal,operation_version,job_fence,kind,request_digest,start_offset,actor_user_id,recovery_evidence_id) VALUES(${id}::uuid,${op.workspace_id}::uuid,${op.id}::uuid,${ordinal?.n},${version}::bigint,${fence},${kind},${digest},${op.next_offset},${actorId}::uuid,${kind === "recover" ? String(late?.id) : null}::uuid)`,
        );
        await tx.execute(
          sql`UPDATE publishing_pilot_post_operations SET version=version+1,state='dispatched',current_phase_id=${id}::uuid,updated_at=clock_timestamp() WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.id}::uuid AND version=${op.version}::bigint`,
        );
        await tx.execute(
          sql`UPDATE publishing_placements SET state='dispatching',reason=NULL,updated_at=clock_timestamp() WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.placement_id}::uuid AND current_revision=${op.placement_revision} AND state='scheduled'`,
        );
        return {
          closed: false as const,
          operation: {
            ...op,
            state: "dispatched",
            current_phase_id: id,
            version,
          },
          phase: { id, kind, fence },
          context,
          snapshot,
          token,
          uploadUrl,
          readOnly,
          late:
            kind === "recover"
              ? parseLateOutcome(
                  late?.redacted_evidence as Record<string, unknown>,
                )
              : null,
        };
      }).catch(async (error) => {
        if (error instanceof PublicationBudgetError) throw error;
        await budgeted(
          db,
          cap,
          { deadlineAtMs: Date.now() + 2000 },
          async (tx) => {
            await tx.execute(
              sql`SELECT id FROM identity_workspaces WHERE id=${locator.workspaceId}::uuid FOR UPDATE`,
            );
            await tx.execute(sql`UPDATE publishing_jobs j SET status=CASE WHEN j.fence=0 AND j.attempts=0 AND j.effect_started_at IS NULL THEN 'ready' ELSE 'waiting' END,
            lease_until=NULL,not_before=clock_timestamp()+interval '30 seconds',reason=CASE WHEN j.reason IN ('read_only_recheck','read_only_recheck_complete') THEN j.reason ELSE 'preflight_unavailable' END
            FROM publishing_pilot_post_operations o WHERE o.workspace_id=${locator.workspaceId}::uuid AND o.id=${locator.operationId}::uuid AND o.final_outcome_id IS NULL AND j.workspace_id=o.workspace_id AND j.id=o.job_id
            AND (j.status IN ('ready','waiting') OR (j.status='leased' AND j.lease_until<=clock_timestamp()))`);
          },
        );
        return { closed: true as const, state: "attention" as const };
      });
      if (!claimed) return "unchanged";
      if (claimed.closed) {
        if (
          "pendingSettlement" in claimed &&
          claimed.pendingSettlement &&
          !(await settleKnownOriginal(db, cap, claimed.pendingSettlement))
        )
          return "attention";
        return "state" in claimed
          ? (claimed.state ?? "attention")
          : "attention";
      }
      const { operation, phase, snapshot, context } = claimed;
      let result: PublicationOutcome;
      if (claimed.late) result = claimed.late;
      else
        try {
          const remaining = Math.floor(budget.deadlineAtMs - Date.now()),
            timeout = Math.min(
              phase.kind === "upload" ? 15000 : 10000,
              remaining - 5000,
            );
          // Recheck AFTER the final blocking DB authorization and acknowledged commit.
          if (
            budget.signal?.aborted ||
            timeout < 1000 ||
            remaining < timeout + 5000
          )
            throw new ProviderRequestNotStartedError();
          const transport = createProviderTransport(fetch, {
            deadlineAtMs: budget.deadlineAtMs,
            callerAbortSignal: budget.signal,
          });
          const boundedTransport = {
            request: (
              provider: Parameters<typeof transport.request>[0],
              input: Parameters<typeof transport.request>[1],
            ) => {
              const remaining = budget.deadlineAtMs - Date.now(),
                liveTimeout = Math.min(timeout, remaining - 5000);
              if (budget.signal?.aborted || liveTimeout < 1000)
                throw new ProviderRequestNotStartedError();
              return transport.request(provider, {
                ...input,
                timeoutMs: liveTimeout,
              });
            },
          };
          const creative = createPublishingMediaPort();
          const raw = await performYouTubePublicationPhase(boundedTransport, {
            phase: phase.kind as Exclude<PublicationPhase, "recover">,
            snapshot,
            token: claimed.token!,
            originalChannelId: operation.provider_subject,
            uploadUrl: claimed.uploadUrl,
            nextOffset: Number(operation.next_offset),
            remoteId: operation.remote_id ?? undefined,
            readRange: async (start, endExclusive) => {
              if (!creative) throw new ProviderRequestNotStartedError();
              const media = await creative.openMediaRange(
                {
                  kind: "service",
                  capability: cap,
                  workspace: context,
                  persistedJob: { jobId: operation.job_id, fence: phase.fence },
                },
                {
                  assetId: snapshot.mediaId,
                  assetVersion: snapshot.assetVersion!,
                  start,
                  endExclusive,
                  budget: {
                    deadlineAtMs: budget.deadlineAtMs - 5000,
                    signal: budget.signal,
                  },
                },
              );
              assertPublicationBudget(budget);
              return media.bytes;
            },
          });
          if (raw.kind === "session") {
            const keyring = publishingKeyringFromEnvironment(),
              keyId = process.env.PUBLISHING_KEYRING_ACTIVE_ID;
            if (!keyring || !keyId)
              throw new Error("publication_session_key_unavailable_after_ack");
            result = {
              kind: "session",
              sessionKeyId: keyId,
              sealedSession: await sealPublicationSession(
                keyring,
                keyId,
                secretBinding(operation),
                raw.uploadUrl,
              ),
            };
          } else result = raw;
        } catch (error) {
          result =
            error instanceof ProviderRequestNotStartedError
              ? { kind: "nonsubmitted", reason: "deadline_before_dispatch" }
              : { kind: "unknown", reason: "request_uncertain" };
        }
      // Outcome/accounting may use a short, separately bounded cleanup window;
      // it never authorizes another dispatch after the caller budget ended.
      const cleanup = { deadlineAtMs: Date.now() + 2000 };
      const completed = await budgeted(db, cap, cleanup, async (tx) => {
        await tx.execute(
          sql`SELECT id FROM identity_workspaces WHERE id=${operation.workspace_id}::uuid FOR UPDATE`,
        );
        const applied = await writePostOutcomeInTransaction(
          tx,
          cap,
          operation,
          phase,
          result,
        );
        if (!applied.applied) return;
        const readOnlyFinished = claimed.readOnly && result.kind === "progress";
        const attention =
          readOnlyFinished ||
          (result.kind === "unknown" &&
            !operation.sealed_session &&
            !operation.remote_id);
        const nextReason = readOnlyFinished
          ? "read_only_recheck_complete"
          : claimed.readOnly
            ? "read_only_recheck"
            : result.kind === "unknown"
              ? result.reason
              : null;
        await tx.execute(
          sql`UPDATE publishing_jobs SET status=${applied.terminal ? "complete" : attention ? "attention" : "waiting"},lease_until=NULL,reason=${nextReason},not_before=clock_timestamp()+make_interval(secs=>LEAST(7200,30*power(2,(SELECT count(*)::int FROM publishing_pilot_post_phases WHERE operation_id=${operation.id}::uuid AND kind IN ('probe','verify'))))) WHERE workspace_id=${operation.workspace_id}::uuid AND id=${operation.job_id}::uuid AND fence=${phase.fence}`,
        );
        await tx.execute(
          sql`UPDATE publishing_placements SET state=${result.kind === "public" ? "published" : applied.terminal ? "failed" : result.kind === "unknown" ? "outcome_unknown" : "processing"},reason=${"reason" in result ? result.reason : null},updated_at=clock_timestamp() WHERE workspace_id=${operation.workspace_id}::uuid AND id=${operation.placement_id}::uuid AND current_revision=${operation.placement_revision}`,
        );
        return applied;
      });
      if (completed?.terminal && completed.outcomeId)
        await settleKnownOriginal(db, cap, {
          workspaceId: operation.workspace_id,
          jobId: operation.job_id,
          operationId: operation.id,
          outcomeId: completed.outcomeId,
        });
      return result.kind === "unknown" ? "attention" : "advanced";
    },
  });
}
export function runDefaultPilotPublicationBatch(
  capability: ServiceCapability,
  input: PublicationBatchInput = {},
  options: { signal?: AbortSignal } = {},
) {
  assertServiceCapability(capability, "publishing.jobs.run");
  return createPilotPublicationRuntime(getDb())(capability, input, options);
}
