import "server-only";
import { sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  canonicalJson,
  PILOT_POLICY,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "../domain/pilot-policy";
import { PilotPersistenceError } from "./pilot-repository";

export type ConnectionGrant = {
  id: string;
  state: string;
  policy_hash: string;
  created_at: string | Date;
};
export function invalidConnection(
  message = "Publishing connection proof does not match its transaction.",
): never {
  throw new IdentityError("CONFLICT", message);
}
export async function lockConnectionPrefix(
  tx: AppTx,
  workspaceId: string,
): Promise<ConnectionGrant> {
  await tx.execute(
    sql`SELECT id FROM identity_workspaces WHERE id=${workspaceId}::uuid FOR UPDATE`,
  );
  const [policy] = await tx.execute(
    sql`SELECT policy_hash,policy_document FROM billing_pilot_policies WHERE policy_version=${PILOT_POLICY_VERSION}`,
  );
  if (!policy)
    throw new PilotPersistenceError(
      "PILOT_UNCONFIGURED",
      "The free pilot policy is not installed.",
    );
  if (
    policy.policy_hash !== PILOT_POLICY_HASH ||
    canonicalJson(policy.policy_document) !== canonicalJson(PILOT_POLICY)
  )
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "The installed pilot policy differs from this server.",
    );
  const [grant] = await tx.execute(
    sql`SELECT id,state,policy_version,policy_hash,created_at FROM billing_pilot_grants WHERE workspace_id=${workspaceId}::uuid FOR UPDATE`,
  );
  if (!grant)
    throw new PilotPersistenceError(
      "PILOT_UNCONFIGURED",
      "Explicit pilot enrollment is required.",
    );
  if (
    grant.policy_version !== PILOT_POLICY_VERSION ||
    grant.policy_hash !== PILOT_POLICY_HASH
  )
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "The pilot grant differs from this server.",
    );
  await tx.execute(
    sql`SELECT meter FROM billing_pilot_usage WHERE workspace_id=${workspaceId}::uuid AND grant_id=${grant.id}::uuid ORDER BY meter FOR UPDATE`,
  );
  const [usage] = await tx.execute(
    sql`SELECT meter_kind,meter_limit::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId}::uuid AND grant_id=${grant.id}::uuid AND meter='publishing.connections'`,
  );
  if (usage?.meter_kind !== "capacity" || usage.meter_limit !== "5")
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Publishing capacity differs from the fixed pilot policy.",
    );
  return grant as ConnectionGrant;
}
export async function lockConnectionOwner(
  tx: AppTx,
  current: WorkspaceContext,
) {
  await requireWorkspaceInTransaction(
    tx,
    current.actor,
    current.workspaceId,
    "owner",
  );
  if (!current.actor.sessionId || current.actor.sessionId.length > 256)
    invalidConnection("A current authenticated session is required.");
  return lockConnectionPrefix(tx, current.workspaceId);
}
export async function connectionGeneration(
  tx: AppTx,
  workspaceId: string,
  grantId: string,
  connectionId: string,
  originalGeneration?: string,
) {
  const [row] =
    await tx.execute(sql`SELECT a.id AS allocation_id,a.current_generation::text AS current_generation,g.generation::text AS generation,g.state,g.reservation_id,
    coalesce(r.intent_hash,encode(digest('opening:'||g.opening_header_id::text||':'||g.opening_entry_ordinal::text,'sha256'),'hex')) AS intent_hash
    FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g
      ON g.allocation_id=a.id AND g.generation=${originalGeneration ? sql`${originalGeneration}::bigint` : sql`a.current_generation`} AND g.workspace_id=a.workspace_id AND g.grant_id=a.grant_id AND g.meter=a.meter
    LEFT JOIN billing_pilot_reservations r ON r.id=g.reservation_id
    WHERE a.workspace_id=${workspaceId}::uuid AND a.grant_id=${grantId}::uuid AND a.meter='publishing.connections'
      AND a.producer='publishing' AND a.resource_kind='publishing_connection' AND a.resource_id=${connectionId}::uuid FOR UPDATE OF a,g`);
  return row ?? null;
}
export async function updateConnectionUsage(
  tx: AppTx,
  workspaceId: string,
  grantId: string,
) {
  await tx.execute(sql`WITH actual AS (
      SELECT coalesce(sum(g.quantity) FILTER(WHERE g.state='used'),0)::bigint AS used,coalesce(sum(g.quantity) FILTER(WHERE g.state='held'),0)::bigint AS held
      FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation
      WHERE a.workspace_id=${workspaceId}::uuid AND a.grant_id=${grantId}::uuid AND a.meter='publishing.connections'
    ), opening AS (
      SELECT coalesce(sum(e.quantity) FILTER(WHERE e.classification='used'),0)::bigint AS used,coalesce(sum(e.quantity) FILTER(WHERE e.classification='held'),0)::bigint AS held
      FROM billing_pilot_opening_entries e JOIN billing_pilot_allocation_generations birth ON birth.opening_header_id=e.header_id AND birth.opening_entry_ordinal=e.entry_ordinal AND birth.meter=e.meter AND birth.workspace_id=e.workspace_id AND birth.grant_id=e.grant_id AND birth.generation=1 AND birth.backing='opening_capacity'
      JOIN billing_pilot_usage u ON u.opening_header_id=e.header_id AND u.workspace_id=e.workspace_id AND u.grant_id=e.grant_id AND u.meter=e.meter
      WHERE u.workspace_id=${workspaceId}::uuid AND u.grant_id=${grantId}::uuid AND u.meter='publishing.connections'
    ) UPDATE billing_pilot_usage u SET
      used=CASE WHEN u.totals_state='verified' THEN actual.used ELSE NULL END,
      held=CASE WHEN u.totals_state='verified' THEN actual.held ELSE NULL END,
      known_used_lower_bound=CASE WHEN u.totals_state='verified' THEN actual.used ELSE s.known_used_lower_bound-opening.used+actual.used END,
      known_held_lower_bound=CASE WHEN u.totals_state='verified' THEN actual.held ELSE s.known_held_lower_bound-opening.held+actual.held END,
      version=u.version+1,updated_at=clock_timestamp()
      FROM actual,opening,billing_pilot_opening_meter_snapshots s
      WHERE u.workspace_id=${workspaceId}::uuid AND u.grant_id=${grantId}::uuid AND u.meter='publishing.connections'
        AND s.header_id=u.opening_header_id AND s.meter=u.meter`);
}
