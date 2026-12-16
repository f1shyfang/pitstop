import "server-only";
import { sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "@/modules/billing/domain/pilot-policy";
import { rowsFromExecution } from "@/modules/planning/infrastructure/planning-sql-connection";

export type AdvertisingCampaignCapacityAction = Readonly<
  | {
      available: true;
      canArchive: true;
      reason: "ready";
      expectedRevision: number;
      expectedIntentGeneration: number;
    }
  | {
      available: boolean;
      canArchive: false;
      reason:
        | "owner_required"
        | "archived"
        | "original_effect_unavailable"
        | "capacity_unavailable";
    }
>;
/** Read-only hint, never write authority: no opening scan, grants, holds,
 * storage, provider I/O or current provider/key configuration is consulted. */
export async function readAdvertisingCampaignCapacityActionInTransaction(
  tx: AppTx,
  principal: WorkspaceContext,
  campaignId: string,
): Promise<AdvertisingCampaignCapacityAction> {
  const current = await requireWorkspaceInTransaction(
    tx,
    principal.actor,
    principal.workspaceId,
    "member",
  );
  if (current.role !== "owner")
    return Object.freeze({
      available: true,
      canArchive: false,
      reason: "owner_required",
    });
  const [shape] = rowsFromExecution<{ available: boolean }>(
    await tx.execute(
      sql`SELECT to_regprocedure('advertising_capacity_archive_basis(uuid,uuid)') IS NOT NULL AS available`,
    ),
  );
  if (shape?.available !== true)
    return Object.freeze({
      available: false,
      canArchive: false,
      reason: "capacity_unavailable",
    });
  const [row] = rowsFromExecution<{
    revision: string;
    intent_generation: string;
    archived: boolean;
    safe: boolean;
    counted: boolean;
  }>(
    await tx.execute(sql`
  SELECT c.revision::text,c.intent_generation::text,c.archived_at IS NOT NULL AS archived,
    advertising_capacity_archive_basis(c.workspace_id,c.id) IS NOT NULL AS safe,
    EXISTS(SELECT 1 FROM billing_pilot_grants g JOIN billing_pilot_usage u ON u.workspace_id=g.workspace_id AND u.grant_id=g.id AND u.meter='advertising.campaigns'
      WHERE g.workspace_id=c.workspace_id AND g.policy_version=${PILOT_POLICY_VERSION} AND g.policy_hash=${PILOT_POLICY_HASH} AND u.totals_state='verified' AND u.used>=1 AND
       (EXISTS(SELECT 1 FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations original ON original.allocation_id=a.id AND original.generation=a.current_generation AND original.workspace_id=a.workspace_id AND original.grant_id=a.grant_id AND original.meter=a.meter WHERE a.workspace_id=c.workspace_id AND a.grant_id=g.id AND a.meter='advertising.campaigns' AND a.producer='advertising' AND a.resource_kind='advertising_campaign' AND a.resource_id=c.id AND original.state='used') OR
        EXISTS(SELECT 1 FROM billing_pilot_opening_entries e WHERE e.header_id=u.opening_header_id AND e.workspace_id=c.workspace_id AND e.grant_id=g.id AND e.meter='advertising.campaigns' AND e.source_kind='advertising_campaign' AND e.resource_kind='advertising_campaign' AND e.resource_id=c.id AND e.classification='used' AND e.quantity=1))) AS counted
  FROM advertising_campaigns c WHERE c.workspace_id=${current.workspaceId}::uuid AND c.id=${campaignId}::uuid
 `),
  );
  if (!row) throw new IdentityError("NOT_FOUND", "Campaign not found.");
  if (row.archived)
    return Object.freeze({
      available: true,
      canArchive: false,
      reason: "archived",
    });
  if (!row.safe)
    return Object.freeze({
      available: true,
      canArchive: false,
      reason: "original_effect_unavailable",
    });
  if (!row.counted)
    return Object.freeze({
      available: false,
      canArchive: false,
      reason: "capacity_unavailable",
    });
  const revision = Number(row.revision),
    generation = Number(row.intent_generation);
  if (
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    !Number.isSafeInteger(generation) ||
    generation < 1
  )
    throw new Error("native_campaign_revision_invalid");
  return Object.freeze({
    available: true,
    canArchive: true,
    reason: "ready",
    expectedRevision: revision,
    expectedIntentGeneration: generation,
  });
}
