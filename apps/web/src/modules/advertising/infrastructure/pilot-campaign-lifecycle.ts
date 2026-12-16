import "server-only";
import { sql } from "drizzle-orm";
import { appendAuditReturningId } from "@/lib/audit";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { withAdvertisingCapacityCommandInTransaction } from "@/modules/billing/infrastructure/pilot-advertising-capacity";
import {
  userId as nativeUserId,
  workspaceId as nativeWorkspaceId,
} from "@/modules/identity/domain/ids";
import { ownAdvertisingCapacityCommand } from "../application/campaign-capacity-contract";
import "../application/audit";
import { resolveCampaignDraftMaterialInTransaction } from "./repository";

/** Default real owner producer: current owner/Pilot preparation, existing
 * actual account/budget validation, actual domain INSERT/audit, native receipt
 * and original allocation all share the caller's genuine AppTx. */
export function createAdvertisingCampaignWithPilotInTransaction(
  tx: AppTx,
  current: WorkspaceContext,
  requestKey: string,
  input: unknown,
) {
  const owned = ownAdvertisingCapacityCommand({
    operation: "advertising.campaign.create",
    input,
  });
  const command = owned.command;
  if (command.operation !== "advertising.campaign.create")
    throw new Error("Advertising create command expected.");
  const workspaceId = current.workspaceId;
  const actorId = current.actor.userId;
  return withAdvertisingCapacityCommandInTransaction(
    tx,
    current,
    requestKey,
    command,
    async (capacity) => {
      const material = await resolveCampaignDraftMaterialInTransaction(
        tx,
        workspaceId,
        command.input,
      );
      const preparation = await capacity.prepare({
        ...material,
        planningReference: null,
        planningVersion: null,
        amountMinor: material.amountMinor?.toString() ?? null,
        startsAt: material.startsAt?.toISOString() ?? null,
        endsAt: material.endsAt?.toISOString() ?? null,
      });
      const original = capacity.readPrepared(preparation);
      await tx.execute(sql`
        INSERT INTO advertising_campaigns(id,workspace_id,account_id,name,objective,lifecycle,budget_mode,amount_minor,currency,starts_at,ends_at,display_timezone,capacity_create_request_id)
        VALUES(${original.resourceId}::uuid,${workspaceId}::uuid,${material.accountId}::uuid,${material.name},${material.objective},'draft',${material.budgetMode},${material.amountMinor?.toString() ?? null}::bigint,${material.currency},${material.startsAt?.toISOString() ?? null}::timestamptz,${material.endsAt?.toISOString() ?? null}::timestamptz,${material.displayTimezone},${original.requestId}::uuid)
      `);
      const auditId = await appendAuditReturningId(tx, {
        workspaceId: nativeWorkspaceId(workspaceId),
        actorUserId: nativeUserId(actorId),
        actorKind: "user",
        action: "advertising.campaign.created",
        targetType: "campaign",
        targetId: original.resourceId,
        metadata: { unattached: material.accountId === null },
      });
      await capacity.settle(preparation, auditId);
    },
  );
}

/** Safe archive deliberately has no provider/config/keyring or active-grant
 * prerequisite. The original native allocation and whole effect prefix remain
 * mandatory; unsupported history returns unavailable, never a refund. */
export function archiveAdvertisingCampaignWithPilotInTransaction(
  tx: AppTx,
  current: WorkspaceContext,
  requestKey: string,
  input: unknown,
) {
  const owned = ownAdvertisingCapacityCommand(input);
  if (owned.command.operation !== "advertising.campaign.archive")
    throw new Error("Advertising archive command expected.");
  const command = owned.command;
  const workspaceId = current.workspaceId;
  const actorId = current.actor.userId;
  return withAdvertisingCapacityCommandInTransaction(
    tx,
    current,
    requestKey,
    command,
    async (capacity) => {
      const preparation = await capacity.prepare();
      const original = capacity.readPrepared(preparation);
      await tx.execute(sql`
        UPDATE advertising_campaigns SET lifecycle='archived',archived_at=clock_timestamp(),revision=revision+1,updated_at=clock_timestamp(),capacity_archive_request_id=${original.requestId}::uuid
        WHERE workspace_id=${workspaceId}::uuid AND id=${original.resourceId}::uuid AND revision=${command.expectedRevision}::bigint AND intent_generation=${command.expectedIntentGeneration}::bigint AND archived_at IS NULL
      `);
      await tx.execute(
        sql`UPDATE advertising_reviews SET invalidated_at=clock_timestamp() WHERE workspace_id=${workspaceId}::uuid AND campaign_id=${original.resourceId}::uuid`,
      );
      const auditId = await appendAuditReturningId(tx, {
        workspaceId: nativeWorkspaceId(workspaceId),
        actorUserId: nativeUserId(actorId),
        actorKind: "user",
        action: "advertising.campaign.archived",
        targetType: "campaign",
        targetId: original.resourceId,
        metadata: {},
      });
      await capacity.settle(preparation, auditId);
    },
  );
}
