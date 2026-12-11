import "server-only";
import { sql } from "drizzle-orm";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { lockPlanningResearchPrefix } from "@/modules/planning/infrastructure/campaign-research";
import {
  applyPlanningInvalidation,
  verifyPlanningInvalidationReceipt,
} from "@/modules/planning/infrastructure/intelligence-invalidation";
import { rowsFromExecution } from "@/modules/planning/infrastructure/planning-sql-connection";
import { IntelligenceError } from "../domain/errors";

registerAuditActions("intelligence", {
  "research.invalidation_delivered": {
    targetType: "invalidation_event",
    metadata: { outcome: { kind: "enum", values: ["delivered"] } },
  },
});

/** Cleanup capability only. Never impersonates a current/removed owner or exports content. */
export async function deliverPlanningInvalidation(
  tx: AppTx,
  capability: ServiceCapability,
  input: { workspaceId: string; eventId: string },
): Promise<boolean> {
  assertServiceCapability(capability, "intelligence.jobs.run");
  const workspace = rowsFromExecution(
    await tx.execute(
      sql`SELECT id FROM identity_workspaces WHERE id=${input.workspaceId}::uuid FOR UPDATE`,
    ),
  );
  assertServiceCapability(capability, "intelligence.jobs.run");
  if (!workspace.length)
    throw new IntelligenceError("not_found", "workspace_not_found");
  await lockPlanningResearchPrefix(tx, input.workspaceId);
  assertServiceCapability(capability, "intelligence.jobs.run");
  const receipt = await applyPlanningInvalidation(tx, capability, input);
  const verified = await verifyPlanningInvalidationReceipt(tx, capability, {
    ...input,
    receiptId: receipt.receiptId,
  });
  assertServiceCapability(capability, "intelligence.jobs.run");
  const acked = rowsFromExecution(
    await tx.execute(
      sql`UPDATE intelligence_invalidation_outbox SET acknowledged_at=now(),consumer_receipt_id=${verified.receiptId},consumer_generation=${verified.appliedGeneration},attempts=CASE WHEN attempts<2147483647 THEN attempts+1 ELSE attempts END,safe_error=NULL WHERE workspace_id=${input.workspaceId}::uuid AND id=${input.eventId}::uuid AND destination='planning' AND acknowledged_at IS NULL AND generation=${verified.appliedGeneration} RETURNING id`,
    ),
  );
  if (acked.length)
    await appendAudit(tx, {
      workspaceId: input.workspaceId as never,
      actorUserId: null,
      actorKind: "system",
      action: "intelligence.research.invalidation_delivered",
      targetType: "invalidation_event",
      targetId: input.eventId,
      metadata: { outcome: "delivered" },
    });
  assertServiceCapability(capability, "intelligence.jobs.run");
  return acked.length === 1;
}
