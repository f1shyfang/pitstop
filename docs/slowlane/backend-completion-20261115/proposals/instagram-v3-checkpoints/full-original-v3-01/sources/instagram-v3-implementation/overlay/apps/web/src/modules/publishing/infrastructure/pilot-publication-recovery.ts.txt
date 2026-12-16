import { projectInstagramEvidence } from "./instagram-evidence-read";
import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import { appendAuditReturningId, registerAuditActions } from "@/lib/audit";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import { loadPostOperation } from "./pilot-publication-repository";
import { projectPublicationEvidence } from "./publication-evidence-read";

registerAuditActions("publishing", {
  "post.rechecked": { targetType: "publication_operation", metadata: {} },
});
export async function publicationDelivery(
  workspaceId: string,
  placementId: string,
) {
  return withWorkspaceMutation(
    await requireActor(),
    workspaceId,
    "member",
    async (tx, current) => {
      const [row] =
        await tx.execute(sql`SELECT o.id,o.protocol,o.version::text,o.state,p.state AS publication_state,o.initiator_user_id,o.observer_user_id,o.remote_id,j.reason,j.status,o.final_outcome_id,r.state AS reservation_state,
   (o.protocol='pilot_publishing_post_v1' AND o.state='ready' AND o.sealed_session IS NOT NULL AND o.remote_id IS NULL AND o.final_outcome_id IS NULL AND j.status='attention' AND j.reason='read_only_recheck_complete' AND j.execution_deadline>clock_timestamp() AND EXISTS(SELECT 1 FROM publishing_pilot_post_phases phase JOIN publishing_pilot_post_outcomes outcome ON outcome.workspace_id=phase.workspace_id AND outcome.phase_id=phase.id AND outcome.operation_id=o.id JOIN billing_pilot_grants grant_row ON grant_row.id=o.grant_id JOIN publishing_accounts account ON account.workspace_id=o.workspace_id AND account.id=o.account_id WHERE phase.workspace_id=o.workspace_id AND phase.id=o.current_phase_id AND phase.kind='probe' AND outcome.kind='progress' AND grant_row.state='active' AND account.status='connected' AND account.revision=o.account_revision AND account.credential_id=o.credential_id AND account.provider_subject=o.provider_subject)) AS resume_available,
   (o.sealed_session IS NOT NULL OR o.remote_id IS NOT NULL OR (o.protocol='pilot_publishing_post_v3' AND o.provider_operation_id IS NOT NULL) OR EXISTS(SELECT 1 FROM publishing_evidence_inbox e JOIN publishing_pilot_post_phases phase ON phase.workspace_id=e.workspace_id AND phase.operation_id=o.id AND phase.id::text=e.redacted_evidence->>'phaseId' AND phase.job_fence=e.fence WHERE e.workspace_id=o.workspace_id AND e.job_id=o.job_id AND e.redacted_evidence->>'operationId'=o.id::text AND e.redacted_evidence->>'protocol'=(CASE o.protocol WHEN 'pilot_publishing_post_v1' THEN 'pilot_publication_late_v1' WHEN 'pilot_publishing_post_v2' THEN 'pilot_publication_late_v2' WHEN 'pilot_publishing_post_v3' THEN 'pilot_publication_late_v3' END))) AS lookup_available
   FROM publishing_pilot_post_operations o JOIN publishing_jobs j ON j.workspace_id=o.workspace_id AND j.id=o.job_id JOIN publishing_placements p ON p.workspace_id=o.workspace_id AND p.id=o.placement_id JOIN billing_pilot_reservations r ON r.id=o.reservation_id
   WHERE o.workspace_id=${workspaceId}::uuid AND o.placement_id=${placementId}::uuid ORDER BY o.placement_revision DESC LIMIT 1`);
      if (!row)
        throw new IdentityError("NOT_FOUND", "Publication delivery not found.");
      const publicEvidence =
        row.protocol === "pilot_publishing_post_v2"
          ? await projectPublicationEvidence(tx, workspaceId, placementId)
          : null;
      return {
        publicEvidence,
        ...(row.protocol === "pilot_publishing_post_v3"
          ? {
              instagramEvidence: await projectInstagramEvidence(
                tx,
                workspaceId,
                placementId,
              ),
            }
          : {}),
        operationId: String(row.id),
        version: String(row.version),
        state: String(row.publication_state),
        accountingPending: Boolean(
          row.final_outcome_id && row.reservation_state === "held",
        ),
        externalId: row.state === "published" ? row.remote_id : null,
        reason: row.reason,
        canResume:
          row.resume_available === true &&
          row.observer_user_id === null &&
          row.initiator_user_id === current.actor.userId &&
          !row.final_outcome_id,
        canRecheck:
          !row.final_outcome_id &&
          row.lookup_available === true &&
          (current.role === "owner" ||
            current.actor.userId === row.initiator_user_id),
      };
    },
  );
}
export async function recheckPublication(
  workspaceId: string,
  placementId: string,
  input: { operationId: string; expectedVersion: string; requestKey: string },
) {
  return withWorkspaceMutation(
    await requireActor(),
    workspaceId,
    "member",
    async (tx, current) => {
      const digest = createHash("sha256")
        .update(
          canonicalJson({
            kind: "publication-recheck-v1",
            actorId: current.actor.userId,
            placementId,
            ...input,
          }),
        )
        .digest("hex");
      const [prior] = await tx.execute(
        sql`SELECT command_digest,response FROM publishing_commands WHERE workspace_id=${workspaceId}::uuid AND command_key=${input.requestKey}::uuid`,
      );
      if (prior) {
        if (prior.command_digest !== digest)
          throw new IdentityError(
            "CONFLICT",
            "This command key belongs to another request.",
          );
        return prior.response;
      }
      const operation = await loadPostOperation(
        tx,
        workspaceId,
        input.operationId,
      );
      if (!operation || operation.placement_id !== placementId)
        throw new IdentityError("NOT_FOUND", "Publication delivery not found.");
      if (
        operation.version !== input.expectedVersion ||
        operation.final_outcome_id
      )
        throw new IdentityError(
          "CONFLICT",
          "The publication changed. Reload its delivery state.",
        );
      if (
        current.actor.userId !== operation.initiator_user_id &&
        current.role !== "owner"
      )
        throw new IdentityError(
          "FORBIDDEN",
          "The original member or a current owner must request this observation.",
        );
      const [job] = await tx.execute(
        sql`SELECT status,lease_until>clock_timestamp() AS live FROM publishing_jobs WHERE workspace_id=${workspaceId}::uuid AND id=${operation.job_id}::uuid FOR UPDATE`,
      );
      if (job?.status === "leased" && job.live)
        throw new IdentityError(
          "CONFLICT",
          "Publication work is still in progress.",
        );
      const [known] = await tx.execute(
        sql`SELECT EXISTS(SELECT 1 FROM publishing_evidence_inbox e JOIN publishing_pilot_post_phases phase ON phase.workspace_id=e.workspace_id AND phase.operation_id=${operation.id}::uuid AND phase.id::text=e.redacted_evidence->>'phaseId' AND phase.job_fence=e.fence WHERE e.workspace_id=${workspaceId}::uuid AND e.job_id=${operation.job_id}::uuid AND e.redacted_evidence->>'operationId'=${operation.id} AND e.redacted_evidence->>'protocol'=${operation.protocol === "pilot_publishing_post_v3" ? "pilot_publication_late_v3" : operation.protocol === "pilot_publishing_post_v2" ? "pilot_publication_late_v2" : "pilot_publication_late_v1"}) AS late`,
      );
      if (
        !operation.sealed_session &&
        !operation.remote_id &&
        !(
          operation.protocol === "pilot_publishing_post_v3" &&
          operation.provider_operation_id
        ) &&
        !known?.late
      )
        throw new IdentityError(
          "CONFLICT",
          "This unknown create has no safe provider lookup. It will not be submitted again.",
        );
      const [budget] = await tx.execute(
        sql`SELECT count(*)::int AS n,min(created_at)>clock_timestamp()-interval '1 hour' AS live FROM identity_audit_events WHERE workspace_id=${workspaceId}::uuid AND action='publishing.post.rechecked' AND target_type='publication_operation' AND target_id=${operation.id}`,
      );
      if (Number(budget?.n) >= 3 || (Number(budget?.n) > 0 && !budget?.live))
        throw new IdentityError(
          "CONFLICT",
          "The additional observation budget is exhausted.",
        );
      if (
        current.actor.userId !== operation.initiator_user_id &&
        current.actor.userId !== operation.observer_user_id
      ) {
        await appendAuditReturningId(tx, {
          workspaceId: current.workspaceId,
          actorUserId: current.actor.userId,
          actorKind: "user",
          action: "publishing.post.adopted",
          targetType: "publication_operation",
          targetId: operation.id,
          metadata: {},
        });
        await tx.execute(
          sql`UPDATE publishing_pilot_post_operations SET observer_user_id=${current.actor.userId}::uuid,version=version+1,updated_at=clock_timestamp() WHERE workspace_id=${workspaceId}::uuid AND id=${operation.id}::uuid`,
        );
      }
      await appendAuditReturningId(tx, {
        workspaceId: current.workspaceId,
        actorUserId: current.actor.userId,
        actorKind: "user",
        action: "publishing.post.rechecked",
        targetType: "publication_operation",
        targetId: operation.id,
        metadata: {},
      });
      await tx.execute(
        sql`UPDATE publishing_jobs SET status='waiting',not_before=clock_timestamp(),lease_until=NULL,reason='read_only_recheck' WHERE workspace_id=${workspaceId}::uuid AND id=${operation.job_id}::uuid`,
      );
      const result = {
        operationId: operation.id,
        queued: true,
        scope: "lookup_only",
      };
      await tx.execute(
        sql`INSERT INTO publishing_commands(workspace_id,command_key,command_digest,response) VALUES(${workspaceId}::uuid,${input.requestKey}::uuid,${digest},${JSON.stringify(result)}::jsonb)`,
      );
      return result;
    },
  );
}

registerAuditActions("publishing", {
  "post.resume_requested": {
    targetType: "publication_operation",
    metadata: {},
  },
});
/** Distinct content command. A read-only recheck/adoption never reaches here.
 * Only the original still-current member can continue the same approved upload,
 * after an exact session probe proved its current acknowledged byte boundary. */
export async function resumeApprovedPublication(
  workspaceId: string,
  placementId: string,
  input: { operationId: string; expectedVersion: string; requestKey: string },
) {
  return withWorkspaceMutation(
    await requireActor(),
    workspaceId,
    "member",
    async (tx, current) => {
      const digest = createHash("sha256")
        .update(
          canonicalJson({
            kind: "publication-resume-v1",
            actorId: current.actor.userId,
            placementId,
            ...input,
          }),
        )
        .digest("hex");
      const [prior] = await tx.execute(
        sql`SELECT command_digest,response FROM publishing_commands WHERE workspace_id=${workspaceId}::uuid AND command_key=${input.requestKey}::uuid`,
      );
      if (prior) {
        if (prior.command_digest !== digest)
          throw new IdentityError(
            "CONFLICT",
            "This command key belongs to another request.",
          );
        return prior.response;
      }
      const operation = await loadPostOperation(
        tx,
        workspaceId,
        input.operationId,
      );
      if (!operation || operation.placement_id !== placementId)
        throw new IdentityError("NOT_FOUND", "Publication delivery not found.");
      if (
        operation.initiator_user_id !== current.actor.userId ||
        operation.observer_user_id !== null
      )
        throw new IdentityError(
          "FORBIDDEN",
          "Only the original current member can continue this approved upload. Adopted work is observe-only.",
        );
      if (
        operation.version !== input.expectedVersion ||
        operation.final_outcome_id ||
        operation.state !== "ready" ||
        !operation.sealed_session ||
        operation.remote_id
      )
        throw new IdentityError(
          "CONFLICT",
          "This upload is not at a known resumable boundary.",
        );
      const [facts] =
        await tx.execute(sql`SELECT j.reason,j.status,p.kind,r.kind AS outcome_kind,j.execution_deadline>clock_timestamp() AS live,g.state AS grant_state,
   a.status AS account_status,a.revision::text AS account_revision,a.credential_id,a.provider_subject
   FROM publishing_jobs j JOIN publishing_pilot_post_phases p ON p.workspace_id=j.workspace_id AND p.id=${operation.current_phase_id}::uuid
   JOIN publishing_pilot_post_outcomes r ON r.workspace_id=p.workspace_id AND r.phase_id=p.id AND r.operation_id=${operation.id}::uuid
   JOIN billing_pilot_grants g ON g.id=${operation.grant_id}::uuid JOIN publishing_accounts a ON a.workspace_id=j.workspace_id AND a.id=${operation.account_id}::uuid
   WHERE j.workspace_id=${workspaceId}::uuid AND j.id=${operation.job_id}::uuid FOR UPDATE OF j`);
      if (
        !facts ||
        facts.reason !== "read_only_recheck_complete" ||
        facts.status !== "attention" ||
        facts.kind !== "probe" ||
        facts.outcome_kind !== "progress" ||
        facts.live !== true ||
        facts.grant_state !== "active" ||
        facts.account_status !== "connected" ||
        facts.account_revision !== operation.account_revision ||
        facts.credential_id !== operation.credential_id ||
        facts.provider_subject !== operation.provider_subject
      )
        throw new IdentityError(
          "CONFLICT",
          "Original approval, account or resumable session changed. Request a fresh review.",
        );
      await appendAuditReturningId(tx, {
        workspaceId: current.workspaceId,
        actorUserId: current.actor.userId,
        actorKind: "user",
        action: "publishing.post.resume_requested",
        targetType: "publication_operation",
        targetId: operation.id,
        metadata: {},
      });
      await tx.execute(
        sql`UPDATE publishing_jobs SET status='waiting',not_before=clock_timestamp(),lease_until=NULL,reason='approved_upload_resume' WHERE workspace_id=${workspaceId}::uuid AND id=${operation.job_id}::uuid`,
      );
      const result = {
        operationId: operation.id,
        queued: true,
        scope: "continue_original_approved_upload",
      };
      await tx.execute(
        sql`INSERT INTO publishing_commands(workspace_id,command_key,command_digest,response) VALUES(${workspaceId}::uuid,${input.requestKey}::uuid,${digest},${JSON.stringify(result)}::jsonb)`,
      );
      return result;
    },
  );
}
