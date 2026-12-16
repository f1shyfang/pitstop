import "server-only";
import { datasetConfiguration } from "@repo/env/datasets";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { IdentityError, notFound } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import { queryInTransaction } from "@/lib/db/query";
import { resolveDatasetBindingInTransaction } from "@/modules/identity/application/dataset-bindings";
import type { PilotRelayDatasetReceipt } from "./pilot-relay-dataset-context";

const ancestorsSchema = z.array(z.uuid()).max(100);
type DatasetScope = {
  membershipVersion: number;
  direct: PilotRelayDatasetReceipt | null;
  ancestors: string[];
};

export function pilotDatasetContextEnabled() {
  return datasetConfiguration().enabled === "true";
}

export async function isPilotRelayDatasetScopeCurrent(
  tx: AppTx,
  input: {
    workspaceId: string;
    actorId: string;
    scope: unknown;
    execution: boolean;
  },
) {
  if (!pilotDatasetContextEnabled()) return false;
  const [result] = await tx.execute(sql`
    SELECT planning_pilot_relay_dataset_scope_current(
      ${input.workspaceId}::uuid,${input.actorId}::uuid,${JSON.stringify(input.scope)}::text::jsonb,${input.execution}
    ) AS allowed
  `);
  return result?.allowed === true;
}

export async function collectPilotRelayDatasetLineageInTransaction(
  tx: AppTx,
  actor: Actor,
  input: {
    workspaceId: string;
    historyMessageIds: string[];
    direct: PilotRelayDatasetReceipt | null;
  },
): Promise<DatasetScope | undefined> {
  const { workspaceId, historyMessageIds, direct } = input;
  const [row] = await queryInTransaction(tx).query(
    "SELECT planning_pilot_relay_dataset_ancestors($1::uuid,$2::uuid[]) AS ancestors",
    [workspaceId, historyMessageIds],
  );
  const ancestors = ancestorsSchema.parse(row?.ancestors);
  if (!direct && ancestors.length === 0) return undefined;
  const binding = await resolveDatasetBindingInTransaction(
    tx,
    actor,
    workspaceId,
  );
  const scope = {
    membershipVersion: binding.membershipVersion,
    direct,
    ancestors,
  };
  if (
    !(await isPilotRelayDatasetScopeCurrent(tx, {
      workspaceId,
      actorId: actor.userId,
      scope,
      execution: true,
    }))
  )
    throw new IdentityError(
      "CONFLICT",
      "Guido's selected sources are unavailable.",
    );
  return scope;
}

const answerId = z.uuid();

export async function filterPilotRelayMessagesForViewerInTransaction(
  tx: AppTx,
  actor: Actor,
  workspaceId: string,
  page: Array<Record<string, unknown>>,
) {
  const assistantIds = page
    .filter(({ role }) => role === "assistant")
    .map(({ id }) => answerId.parse(id));
  if (assistantIds.length === 0) return page;
  const withheld = z.array(z.object({ id: answerId })).parse(
    await queryInTransaction(tx).query(
      `SELECT m.id FROM planning_messages m JOIN planning_pilot_relay_observations r
         ON r.workspace_id=m.workspace_id AND r.id=m.pilot_observation_id
       JOIN planning_pilot_relay_operations o ON o.workspace_id=r.workspace_id AND o.id=r.operation_id
       WHERE m.workspace_id=$1 AND m.id=ANY($2::uuid[])
       AND NOT (
         (CASE WHEN o.intent_canonical::jsonb ? 'datasetScope' THEN
           $4::boolean AND planning_pilot_relay_dataset_scope_current(
             m.workspace_id,$3::uuid,o.intent_canonical::jsonb->'datasetScope',false)
           ELSE true END)
         AND planning_pilot_relay_brand_scope_current(m.workspace_id,o.intent_canonical::jsonb->'brandScope')
       )`,
      [workspaceId, assistantIds, actor.userId, pilotDatasetContextEnabled()],
    ),
  );
  const ids = new Set(withheld.map(({ id }) => id));
  return page.filter(({ id }) => typeof id === "string" && !ids.has(id));
}

export async function assertPilotRelayRequestVisibleInTransaction(
  tx: AppTx,
  actor: Actor,
  workspaceId: string,
  requestId: string,
) {
  const [result] = await tx.execute(sql`
    SELECT (CASE WHEN o.intent_canonical::jsonb ? 'datasetScope' THEN
      ${pilotDatasetContextEnabled()} AND planning_pilot_relay_dataset_scope_current(
        q.workspace_id,${actor.userId}::uuid,o.intent_canonical::jsonb->'datasetScope',false)
      ELSE true END)
      AND planning_pilot_relay_brand_scope_current(q.workspace_id,o.intent_canonical::jsonb->'brandScope') AS allowed
    FROM planning_requests q JOIN planning_pilot_relay_operations o
      ON o.workspace_id=q.workspace_id AND o.id=q.pilot_operation_id AND o.request_id=q.id
    WHERE q.workspace_id=${workspaceId}::uuid AND q.id=${requestId}::uuid AND o.intent_canonical::jsonb ?| ARRAY['datasetScope','brandScope']
  `);
  if (result && result.allowed !== true) throw notFound();
}
