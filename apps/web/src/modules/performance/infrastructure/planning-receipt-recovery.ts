import "server-only";
import { isDeepStrictEqual } from "node:util";
import { appendAudit } from "@/lib/audit";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
  type ServiceWorkspaceContext,
} from "@/lib/jobs/service";
import { matchesRecommendationReceipt } from "@/modules/planning/application/accept-recommendation";
import { performanceBillingEntitlement } from "./billing-entitlement";
import { consentJobQueryBudget } from "./consent-job-budget";
import { withPerformanceTx } from "./database";
import { planningDraftCommand } from "./planning-handoff-review";
import "./audit-registration";

// Discover only already delivered work. A pending row alone never grants
// authority to send a command to Planning or reserve campaign capacity.
export async function listPlanningReceiptRepairs(
  capability: ServiceCapability,
  limit: number,
  deadline: number,
) {
  assertServiceCapability(capability, "performance.jobs.run");
  if (!Number.isInteger(limit) || limit < 1 || limit > 5)
    throw new Error("invalid_receipt_limit");
  return withPerformanceTx(undefined, async (query) => {
    const sql = consentJobQueryBudget(query, deadline);
    // Rotate candidates so one incompatible legacy receipt cannot starve later work.
    const rows = await sql`
      SELECT o.workspace_id,o.decision_id,d.actor_id
      FROM performance_handoff_outbox o
      JOIN performance_decisions d ON d.workspace_id=o.workspace_id AND d.id=o.decision_id
      JOIN identity_workspaces w ON w.id=o.workspace_id AND w.owner_user_id::text=d.actor_id AND w.version=o.authorization_version
      JOIN planning_recommendation_receipts r ON r.workspace_id=o.workspace_id AND r.recommendation_id=o.decision_id
        AND r.request_key::text=o.request_key AND r.source_version=o.evidence_hash
      WHERE d.state='accepted' AND o.acknowledgment_id IS NULL AND o.request_key=o.decision_id::text
        AND ((o.status='queued' AND o.lease_until IS NULL) OR (o.status='running' AND o.attempts>0 AND o.lease_until<=clock_timestamp()))
      ORDER BY random() LIMIT ${limit}`;
    return rows.map((row) => ({
      workspaceId: String(row.workspace_id),
      initiatorUserId: String(row.actor_id),
      decisionId: String(row.decision_id),
    }));
  });
}

// Planning's durable acknowledgment is the fact being repaired. Do not
// dispatch, re-evaluate a recommendation for reuse or impersonate its owner.
// Lock the exact decision and outbox until the audit and both updates commit.
export async function reconcilePlanningReceipt(
  transaction: AppTx,
  context: ServiceWorkspaceContext,
  decisionId: string,
) {
  assertServiceCapability(context.service, "performance.jobs.run");
  if (context.role !== "owner") return "not_claimable";
  const { workspaceId, initiatorUserId } = context;
  return withPerformanceTx(transaction, async (sql) => {
    const [row] = await sql`
      SELECT o.id AS outbox_id,o.payload,o.authorization_version,l.canonical_query,l.evidence_hash,
        r.id AS receipt_id,r.input_hash,r.request_key,r.recommendation_id,r.source_version
      FROM performance_decisions d
      JOIN performance_learnings l ON l.workspace_id=d.workspace_id AND l.id=d.learning_id
      JOIN performance_handoff_outbox o ON o.workspace_id=d.workspace_id AND o.decision_id=d.id
      JOIN identity_workspaces w ON w.id=d.workspace_id AND w.owner_user_id::text=d.actor_id AND w.version=o.authorization_version
      JOIN planning_recommendation_receipts r ON r.workspace_id=d.workspace_id AND r.recommendation_id=d.id
        AND r.request_key=d.id AND r.source_version=o.evidence_hash
      JOIN planning_campaigns c ON c.workspace_id=r.workspace_id AND c.id=r.campaign_id
      WHERE d.workspace_id=${workspaceId} AND d.id=${decisionId} AND d.actor_id=${initiatorUserId}
        AND d.state='accepted' AND l.status IN ('ready','stale') AND o.evidence_hash=l.evidence_hash
        AND o.request_key=d.id::text AND o.acknowledgment_id IS NULL AND o.attempts>=0
        AND ((o.status='queued' AND o.lease_until IS NULL) OR (o.status='running' AND o.attempts>0 AND o.lease_until<=clock_timestamp()))
        AND NOT EXISTS (SELECT 1 FROM planning_recommendation_receipts other
          WHERE other.workspace_id=r.workspace_id AND other.recommendation_id=r.recommendation_id AND other.id<>r.id)
      FOR UPDATE OF o,d SKIP LOCKED FOR SHARE OF l,r,c SKIP LOCKED`;
    if (!row?.canonical_query) return "not_claimable";
    const command = planningDraftCommand(
      decisionId,
      String(row.evidence_hash),
      row.canonical_query as Parameters<typeof planningDraftCommand>[2],
      Number(row.authorization_version),
    );
    if (
      !isDeepStrictEqual(row.payload, command.payload) ||
      !matchesRecommendationReceipt(initiatorUserId, command, row)
    )
      return "not_claimable";
    const entitlement = await performanceBillingEntitlement({
      transaction,
      principal: { kind: "service", context },
    });
    if (entitlement.decision !== "allowed") return "not_claimable";
    const [acknowledged] =
      await sql`UPDATE performance_handoff_outbox SET status='acknowledged',acknowledgment_id=${row.receipt_id},lease_until=NULL,sanitized_error=NULL,updated_at=clock_timestamp()
      WHERE workspace_id=${workspaceId} AND id=${row.outbox_id} RETURNING id`;
    const [delivered] =
      await sql`UPDATE performance_decisions SET state='handed_off',version=version+1,updated_at=clock_timestamp()
      WHERE workspace_id=${workspaceId} AND id=${decisionId} RETURNING id`;
    if (!acknowledged || !delivered)
      throw new Error("handoff_repair_incomplete");
    await appendAudit(transaction, {
      workspaceId,
      actorKind: "system",
      actorUserId: null,
      action: "performance.decision.reconciled",
      targetType: "performance_decision",
      targetId: decisionId,
      metadata: {},
    });
    return "acknowledged";
  });
}
