import "server-only";
import { randomUUID } from "node:crypto";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { PlanningError } from "../domain/contracts";
import { createPlanningSqlConnection } from "./planning-sql-connection";

export type PersistedPlanningInvalidation = {
  id: string;
  workspace_id: string;
  destination: string;
  event_protocol: string;
  event_type: string;
  generation: number;
  evidence_id: string | null;
  insight_id: string | null;
  audience_id: string | null;
  opportunity_id: string | null;
  acknowledged_at?: unknown;
};
type Receipt = PersistedPlanningInvalidation & {
  event_id: string;
  applied_generation: number;
  stale_count: number;
  revoked_count: number;
  checked_count: number;
};
const db = (tx: AppTx) =>
  createPlanningSqlConnection((statement) => tx.execute(statement));
const unavailable = () =>
  new PlanningError(
    "DEPENDENCY_UNAVAILABLE",
    "Research invalidation cannot be resolved safely.",
    503,
  );
export async function reloadPlanningInvalidation(
  tx: AppTx,
  workspaceId: string,
  eventId: string,
): Promise<PersistedPlanningInvalidation> {
  const result = await db(tx).query<PersistedPlanningInvalidation>(
    `SELECT id,workspace_id,destination,event_protocol,event_type,generation,evidence_id,insight_id,audience_id,opportunity_id,acknowledged_at FROM intelligence_invalidation_outbox WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
    [workspaceId, eventId],
  );
  const event = result.rows[0];
  if (!event || event.destination !== "planning") throw unavailable();
  return event;
}
function sameReceipt(receipt: Receipt, event: PersistedPlanningInvalidation) {
  return (
    receipt.workspace_id === event.workspace_id &&
    receipt.event_id === event.id &&
    receipt.destination === event.destination &&
    receipt.event_protocol === event.event_protocol &&
    receipt.event_type === event.event_type &&
    Number(receipt.generation) === Number(event.generation) &&
    Number(receipt.applied_generation) === Number(event.generation) &&
    ["evidence_id", "insight_id", "audience_id", "opportunity_id"].every(
      (key) =>
        receipt[key as keyof Receipt] ===
        event[key as keyof PersistedPlanningInvalidation],
    ) &&
    [receipt.checked_count, receipt.stale_count, receipt.revoked_count].every(
      (value) => Number.isSafeInteger(Number(value)) && Number(value) >= 0,
    ) &&
    Number(receipt.stale_count) + Number(receipt.revoked_count) <=
      Number(receipt.checked_count)
  );
}
export async function verifyPlanningInvalidationReceipt(
  tx: AppTx,
  capability: ServiceCapability,
  input: { workspaceId: string; eventId: string; receiptId: string },
) {
  assertServiceCapability(capability, "intelligence.jobs.run");
  const event = await reloadPlanningInvalidation(
    tx,
    input.workspaceId,
    input.eventId,
  );
  const result = await db(tx).query<Receipt>(
    `SELECT * FROM planning_intelligence_invalidation_receipts WHERE workspace_id=$1 AND event_id=$2 AND destination='planning' AND id=$3`,
    [input.workspaceId, input.eventId, input.receiptId],
  );
  assertServiceCapability(capability, "intelligence.jobs.run");
  if (!result.rows[0] || !sameReceipt(result.rows[0], event))
    throw unavailable();
  return {
    receiptId: result.rows[0].id,
    appliedGeneration: Number(result.rows[0].applied_generation),
  };
}
/** Caller holds Identity and Intelligence prefix; only persisted locators authorize cleanup. */
export async function applyPlanningInvalidation(
  tx: AppTx,
  capability: ServiceCapability,
  input: { workspaceId: string; eventId: string },
) {
  assertServiceCapability(capability, "intelligence.jobs.run");
  const event = await reloadPlanningInvalidation(
      tx,
      input.workspaceId,
      input.eventId,
    ),
    connection = db(tx);
  const prior = await connection.query<Receipt>(
    `SELECT * FROM planning_intelligence_invalidation_receipts WHERE workspace_id=$1 AND event_id=$2 AND destination='planning'`,
    [input.workspaceId, input.eventId],
  );
  if (prior.rows[0])
    return verifyPlanningInvalidationReceipt(tx, capability, {
      ...input,
      receiptId: prior.rows[0].id,
    });
  if (event.acknowledged_at) throw unavailable();
  const locators = [
    event.evidence_id,
    event.insight_id,
    event.audience_id,
    event.opportunity_id,
  ].filter((value) => value !== null);
  let predicate: string;
  let target: string | null = null;
  if (event.event_protocol === "legacy") {
    if (
      locators.length === 1 &&
      !event.audience_id &&
      !event.opportunity_id &&
      ["corrected", "redacted"].includes(event.event_type)
    ) {
      predicate = event.evidence_id
        ? "EXISTS(SELECT 1 FROM planning_campaign_research_use_sources s WHERE s.workspace_id=u.workspace_id AND s.campaign_id=u.campaign_id AND s.use_version=u.version AND s.evidence_id=$2)"
        : "u.insight_id=$2";
      target = event.evidence_id || event.insight_id;
    } else {
      const all = await connection.query(
        `SELECT campaign_id,version FROM planning_campaign_research_uses WHERE workspace_id=$1 ORDER BY campaign_id,version FOR UPDATE`,
        [input.workspaceId],
      );
      if (all.rows.length) throw unavailable();
      predicate = "false";
    }
  } else {
    if (
      event.event_protocol !== "research_use_v1" ||
      locators.length !== 1 ||
      !(
        (["corrected", "redacted"].includes(event.event_type) &&
          (event.evidence_id || event.insight_id)) ||
        (event.event_type === "invalidated" &&
          (event.insight_id || event.audience_id || event.opportunity_id))
      )
    )
      throw unavailable();
    predicate = event.evidence_id
      ? "EXISTS(SELECT 1 FROM planning_campaign_research_use_sources s WHERE s.workspace_id=u.workspace_id AND s.campaign_id=u.campaign_id AND s.use_version=u.version AND s.evidence_id=$2)"
      : event.insight_id
        ? "u.insight_id=$2"
        : event.audience_id
          ? "u.audience_id=$2"
          : "u.opportunity_id=$2";
    target = locators[0];
  }
  const parameters = target ? [input.workspaceId, target] : [input.workspaceId];
  await connection.query(
    `SELECT c.id FROM planning_campaigns c WHERE c.workspace_id=$1 AND EXISTS(SELECT 1 FROM planning_campaign_research_uses u WHERE u.workspace_id=c.workspace_id AND u.campaign_id=c.id AND ${predicate}) ORDER BY c.id FOR UPDATE`,
    parameters,
  );
  const uses = await connection.query<{
    campaign_id: string;
    version: number;
    state: string;
  }>(
    `SELECT u.campaign_id,u.version,u.state FROM planning_campaign_research_uses u WHERE u.workspace_id=$1 AND ${predicate} ORDER BY u.campaign_id,u.version FOR UPDATE`,
    parameters,
  );
  assertServiceCapability(capability, "intelligence.jobs.run");
  let stale = 0,
    revoked = 0;
  for (const use of uses.rows) {
    assertServiceCapability(capability, "intelligence.jobs.run");
    const next =
      event.event_type === "redacted" || use.state === "revoked"
        ? "revoked"
        : "stale";
    await connection.query(
      `UPDATE planning_campaign_research_uses SET state=$4,invalidated_generation=GREATEST(COALESCE(invalidated_generation,0),source_generation,$5) WHERE workspace_id=$1 AND campaign_id=$2 AND version=$3`,
      [input.workspaceId, use.campaign_id, use.version, next, event.generation],
    );
    if (next === "revoked") revoked++;
    else stale++;
  }
  assertServiceCapability(capability, "intelligence.jobs.run");
  const receiptId = randomUUID();
  await connection.query(
    `INSERT INTO planning_intelligence_invalidation_receipts(id,workspace_id,event_id,destination,event_protocol,event_type,generation,applied_generation,evidence_id,insight_id,audience_id,opportunity_id,stale_count,revoked_count,checked_count) VALUES($1,$2,$3,'planning',$4,$5,$6,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      receiptId,
      input.workspaceId,
      input.eventId,
      event.event_protocol,
      event.event_type,
      event.generation,
      event.evidence_id,
      event.insight_id,
      event.audience_id,
      event.opportunity_id,
      stale,
      revoked,
      uses.rows.length,
    ],
  );
  assertServiceCapability(capability, "intelligence.jobs.run");
  return verifyPlanningInvalidationReceipt(tx, capability, {
    ...input,
    receiptId,
  });
}
