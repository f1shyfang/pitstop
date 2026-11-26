import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { conflict, IdentityError, notFound } from "@/lib/api/errors";
import { appendAuditReturningId, registerAuditActions } from "@/lib/audit";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  type LocalAdvertisingCancellationResult,
  localAdvertisingCampaignIdSchema,
  localAdvertisingCancellationHash,
  localAdvertisingCancellationSchema,
} from "../application/stopping";

registerAuditActions("advertising", {
  "campaign.local_cancelled": {
    targetType: "campaign",
    metadata: {
      coalesced: { kind: "boolean" },
      remote_stop_required: { kind: "boolean" },
    },
  },
});
type CancellationRow = {
  id: string;
  campaign_id: string;
  expected_revision: string;
  expected_intent_generation: string;
  revision: string;
  intent_generation: string;
  remote_stop_required: boolean;
  created_at: Date | string;
};
function result(
  row: CancellationRow,
  replayed: boolean,
): LocalAdvertisingCancellationResult {
  return {
    cancellationId: row.id,
    campaignId: row.campaign_id,
    revision: Number(row.revision),
    intentGeneration: Number(row.intent_generation),
    cancellationState: "local_cancelled",
    remoteStop: row.remote_stop_required ? "required" : "not_required",
    remotePaused: false,
    cancelledAt: new Date(row.created_at).toISOString(),
    replayed,
  };
}
/** Current owner authority and the complete cancellation/audit/key result commit
 * in the caller's actual AppTx. No credential, provider or entitlement is read. */
export async function cancelLocalAdvertisingInTransaction(
  tx: AppTx,
  principal: WorkspaceContext,
  campaignId: string,
  raw: unknown,
): Promise<LocalAdvertisingCancellationResult> {
  if (!localAdvertisingCampaignIdSchema.safeParse(campaignId).success)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Campaign identifier is invalid.",
    );
  const parsed = localAdvertisingCancellationSchema.safeParse(raw);
  if (!parsed.success)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Local cancellation command is invalid.",
    );
  const command = parsed.data;
  const current = await requireWorkspaceInTransaction(
    tx,
    principal.actor,
    principal.workspaceId,
    "owner",
  );
  const hash = localAdvertisingCancellationHash(
    {
      workspaceId: current.workspaceId,
      actorId: current.actor.userId,
      campaignId,
    },
    command,
  );
  const [replay] = await tx.execute(
    sql`SELECT r.request_hash,c.* FROM advertising_cancel_requests r JOIN advertising_local_cancellations c ON c.id=r.cancellation_id AND c.workspace_id=r.workspace_id AND c.campaign_id=r.campaign_id WHERE r.workspace_id=${current.workspaceId}::uuid AND r.actor_id=${current.actor.userId}::uuid AND r.request_key=${command.requestKey}`,
  );
  if (replay) {
    if (replay.request_hash !== hash || replay.campaign_id !== campaignId)
      throw conflict(
        "This request key belongs to another cancellation command.",
      );
    return result(replay as unknown as CancellationRow, true);
  }
  // Match the existing connection→account→campaign lock order even when an
  // account has lost eligibility. Those facts do not authorize local cancellation.
  const [parent] = await tx.execute(
    sql`SELECT c.account_id,a.connection_id FROM advertising_campaigns c LEFT JOIN advertising_accounts a ON a.workspace_id=c.workspace_id AND a.id=c.account_id WHERE c.workspace_id=${current.workspaceId}::uuid AND c.id=${campaignId}::uuid`,
  );
  if (!parent) throw notFound();
  if (parent.connection_id)
    await tx.execute(
      sql`SELECT id FROM advertising_connections WHERE workspace_id=${current.workspaceId}::uuid AND id=${parent.connection_id}::uuid FOR UPDATE`,
    );
  if (parent.account_id)
    await tx.execute(
      sql`SELECT id FROM advertising_accounts WHERE workspace_id=${current.workspaceId}::uuid AND id=${parent.account_id}::uuid FOR UPDATE`,
    );
  const [campaign] = await tx.execute(
    sql`SELECT id,revision::text,intent_generation::text,cancellation_state,cancelled_at,remote_stop_required,archived_at FROM advertising_campaigns WHERE workspace_id=${current.workspaceId}::uuid AND id=${campaignId}::uuid FOR UPDATE`,
  );
  if (!campaign) throw notFound();
  await tx.execute(
    sql`SELECT id FROM advertising_reviews WHERE workspace_id=${current.workspaceId}::uuid AND campaign_id=${campaignId}::uuid ORDER BY id FOR UPDATE`,
  );
  await tx.execute(
    sql`SELECT id FROM advertising_operations WHERE workspace_id=${current.workspaceId}::uuid AND campaign_id=${campaignId}::uuid ORDER BY id FOR UPDATE`,
  );
  await tx.execute(
    sql`SELECT s.id FROM advertising_operation_steps s JOIN advertising_operations o ON o.workspace_id=s.workspace_id AND o.id=s.operation_id WHERE o.workspace_id=${current.workspaceId}::uuid AND o.campaign_id=${campaignId}::uuid ORDER BY o.id,s.ordinal FOR UPDATE OF s`,
  );
  const [existing] = await tx.execute(
    sql`SELECT * FROM advertising_local_cancellations WHERE workspace_id=${current.workspaceId}::uuid AND campaign_id=${campaignId}::uuid`,
  );
  let cancellation = existing as unknown as CancellationRow | undefined;
  const coalesced = !!cancellation;
  if (cancellation) {
    const original =
      command.expectedRevision === Number(cancellation.expected_revision) &&
      command.expectedIntentGeneration ===
        Number(cancellation.expected_intent_generation);
    const cancelled =
      command.expectedRevision === Number(cancellation.revision) &&
      command.expectedIntentGeneration ===
        Number(cancellation.intent_generation);
    if (
      (!original && !cancelled) ||
      campaign.cancellation_state !== "local_cancelled" ||
      String(campaign.intent_generation) !==
        String(cancellation.intent_generation) ||
      campaign.remote_stop_required !== cancellation.remote_stop_required
    )
      throw conflict(
        "The cancelled campaign changed. Reload its current cancellation.",
      );
  } else if (
    campaign.archived_at ||
    campaign.cancellation_state !== "none" ||
    Number(campaign.revision) !== command.expectedRevision ||
    Number(campaign.intent_generation) !== command.expectedIntentGeneration ||
    command.expectedRevision >= 9_000_000_000_000_000 ||
    command.expectedIntentGeneration >= 9_000_000_000_000_000
  ) {
    throw conflict(
      "The campaign changed. Reload before cancelling local work.",
    );
  }
  let remoteStopRequired = cancellation?.remote_stop_required;
  if (remoteStopRequired === undefined) {
    const [effects] = await tx.execute(
      sql`SELECT EXISTS(SELECT 1 FROM advertising_operations o WHERE o.workspace_id=${current.workspaceId}::uuid AND o.campaign_id=${campaignId}::uuid AND (o.dispatch_started_at IS NOT NULL OR o.state IN ('accepted','reconciliation_required','manual_resolution_required') OR EXISTS(SELECT 1 FROM advertising_operation_steps s WHERE s.workspace_id=o.workspace_id AND s.operation_id=o.id AND s.state IN ('dispatching','confirmed','unknown')))) OR EXISTS(SELECT 1 FROM advertising_remote_objects r JOIN advertising_operations o ON o.workspace_id=r.workspace_id AND o.id=r.operation_id WHERE o.workspace_id=${current.workspaceId}::uuid AND o.campaign_id=${campaignId}::uuid) AS possible`,
    );
    remoteStopRequired = effects.possible === true;
  }
  const auditId = await appendAuditReturningId(tx, {
    workspaceId: current.workspaceId,
    actorUserId: current.actor.userId,
    actorKind: "user",
    action: "advertising.campaign.local_cancelled",
    targetType: "campaign",
    targetId: campaignId,
    metadata: { coalesced, remote_stop_required: remoteStopRequired },
  });
  if (!cancellation) {
    const [created] = await tx.execute(
      sql`INSERT INTO advertising_local_cancellations(id,workspace_id,campaign_id,actor_id,expected_revision,expected_intent_generation,revision,intent_generation,remote_stop_required,audit_id) VALUES(${randomUUID()}::uuid,${current.workspaceId}::uuid,${campaignId}::uuid,${current.actor.userId}::uuid,${command.expectedRevision}::bigint,${command.expectedIntentGeneration}::bigint,${command.expectedRevision + 1}::bigint,${command.expectedIntentGeneration + 1}::bigint,${remoteStopRequired},${auditId}::uuid) RETURNING *`,
    );
    cancellation = created as unknown as CancellationRow;
    const updated = await tx.execute(
      sql`UPDATE advertising_campaigns SET revision=revision+1,intent_generation=intent_generation+1,cancellation_state='local_cancelled',cancelled_at=(SELECT created_at FROM advertising_local_cancellations WHERE id=${cancellation.id}::uuid),remote_stop_required=${remoteStopRequired},updated_at=clock_timestamp() WHERE workspace_id=${current.workspaceId}::uuid AND id=${campaignId}::uuid AND revision=${command.expectedRevision}::bigint AND intent_generation=${command.expectedIntentGeneration}::bigint AND cancellation_state='none' RETURNING id`,
    );
    if (updated.length !== 1)
      throw conflict("The campaign changed during local cancellation.");
    await tx.execute(
      sql`UPDATE advertising_reviews SET invalidated_at=clock_timestamp() WHERE workspace_id=${current.workspaceId}::uuid AND campaign_id=${campaignId}::uuid AND consumed_at IS NULL AND invalidated_at IS NULL`,
    );
    await tx.execute(sql`UPDATE advertising_operations o SET
      state=CASE WHEN o.state IN ('queued','running') AND o.dispatch_started_at IS NULL AND NOT EXISTS(
        SELECT 1 FROM advertising_operation_steps s WHERE s.workspace_id=o.workspace_id AND s.operation_id=o.id AND s.state IN ('dispatching','confirmed','unknown')
      ) THEN 'rejected' ELSE 'manual_resolution_required' END,
      outcome=coalesce(o.outcome,'{}'::jsonb)||jsonb_build_object('localCancellationId',${cancellation.id}::text,'localOnly',true),
      safe_error='Local cancellation prevents further dispatch; existing remote effects are not undone.',
      lease_owner=NULL,lease_expires_at=NULL,next_reconcile_at=NULL,updated_at=clock_timestamp()
      WHERE o.workspace_id=${current.workspaceId}::uuid AND o.campaign_id=${campaignId}::uuid AND o.state IN ('queued','running','reconciliation_required')`);
  }
  await tx.execute(
    sql`INSERT INTO advertising_cancel_requests(workspace_id,campaign_id,actor_id,request_key,request_hash,cancellation_id,audit_id) VALUES(${current.workspaceId}::uuid,${campaignId}::uuid,${current.actor.userId}::uuid,${command.requestKey},${hash},${cancellation.id}::uuid,${auditId}::uuid)`,
  );
  return result(cancellation, false);
}
