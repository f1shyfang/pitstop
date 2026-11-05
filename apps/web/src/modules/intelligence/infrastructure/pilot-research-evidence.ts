import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { assertServiceCapability } from "@/lib/jobs/service";
import type { PilotProducerEvidenceVerifier } from "@/modules/billing/application/pilot-ports";
import { parsePilotUnits } from "@/modules/billing/domain/pilot-accounting";
import { IntelligenceError } from "../domain/errors";

const canonicalUuid = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
  );
const commandSchema = z.strictObject({
  reservationId: canonicalUuid,
  producerOperationId: canonicalUuid,
  evidenceRevision: canonicalUuid,
});
const locatorSchema = z.strictObject({
  workspace_id: canonicalUuid,
  job_id: canonicalUuid,
  reservation_id: canonicalUuid,
});
const aggregateSchema = locatorSchema.extend({
  protocol: z.literal("pilot_research_v1"),
  revision_id: canonicalUuid,
  final_revision_id: canonicalUuid,
  decision: z.enum(["capture", "release"]),
  result_hash: z.string().regex(/^[0-9a-f]{64}$/u),
  producer_version: z.string(),
  operation_producer_version: z.string(),
  reconciliation_epoch: z.string(),
  operation_reconciliation_epoch: z.string(),
});

function unavailable(): never {
  throw new IntelligenceError(
    "conflict",
    "research_terminal_evidence_unavailable",
  );
}
function one(result: unknown): unknown {
  const rows = Array.isArray(result)
    ? result
    : result && typeof result === "object" && "rows" in result
      ? result.rows
      : null;
  if (!Array.isArray(rows) || rows.length !== 1) return unavailable();
  return rows[0];
}

/** Producer-only proof; Billing's terminal rows/audit do not exist yet on first settlement. */
export function createIntelligencePilotResearchEvidenceVerifier(): PilotProducerEvidenceVerifier {
  return {
    producer: "intelligence",
    async verifyPersistedEvidenceInTransaction(tx, capability, input) {
      assertServiceCapability(capability, "intelligence.jobs.run");
      const parsed = commandSchema.safeParse(input);
      if (!parsed.success) return unavailable();
      const command = parsed.data;
      // Immutable nonlocking locator lookup. The SQL helper acquires the ordered
      // Identity → grant → usage → operation locks before validating producer facts.
      const located = await tx.execute(sql`
        SELECT workspace_id,job_id,reservation_id
        FROM intelligence_pilot_research_operations
        WHERE job_id=${command.producerOperationId}::uuid
          AND reservation_id=${command.reservationId}::uuid
        LIMIT 2
      `);
      assertServiceCapability(capability, "intelligence.jobs.run");
      const locator = locatorSchema.safeParse(one(located));
      if (
        !locator.success ||
        locator.data.job_id !== command.producerOperationId ||
        locator.data.reservation_id !== command.reservationId
      )
        return unavailable();
      const workspaceId = locator.data.workspace_id;
      const checked = await tx.execute(sql`
        SELECT public.intelligence_research_assert_producer_facts(
          ${workspaceId}::uuid,${command.producerOperationId}::uuid
        ) AS decision
      `);
      assertServiceCapability(capability, "intelligence.jobs.run");
      const decision = z
        .strictObject({ decision: z.enum(["capture", "release"]) })
        .safeParse(one(checked));
      // 'held' is valid producer state, but cannot authorize any settlement.
      if (!decision.success) return unavailable();
      const persisted = await tx.execute(sql`
        SELECT o.workspace_id,o.job_id,o.reservation_id,o.protocol,o.final_revision_id,
          o.producer_version::text AS operation_producer_version,
          o.reconciliation_epoch::text AS operation_reconciliation_epoch,
          a.revision_id,a.decision,a.result_hash,a.producer_version::text,
          a.reconciliation_epoch::text
        FROM intelligence_pilot_research_operations o
        JOIN intelligence_research_aggregates a
          ON a.workspace_id=o.workspace_id AND a.job_id=o.job_id
        WHERE o.workspace_id=${workspaceId}::uuid
          AND o.job_id=${command.producerOperationId}::uuid
          AND o.reservation_id=${command.reservationId}::uuid
          AND a.revision_id=${command.evidenceRevision}::uuid
        LIMIT 2
      `);
      assertServiceCapability(capability, "intelligence.jobs.run");
      const aggregate = aggregateSchema.safeParse(one(persisted));
      if (!aggregate.success) return unavailable();
      const row = aggregate.data;
      if (
        row.workspace_id !== workspaceId ||
        row.job_id !== command.producerOperationId ||
        row.reservation_id !== command.reservationId ||
        row.revision_id !== command.evidenceRevision ||
        row.final_revision_id !== row.revision_id ||
        row.decision !== decision.data.decision ||
        row.producer_version !== row.operation_producer_version ||
        row.reconciliation_epoch !== row.operation_reconciliation_epoch
      )
        return unavailable();
      const producerVersion = Number(parsePilotUnits(row.producer_version));
      parsePilotUnits(row.reconciliation_epoch, { allowZero: true });
      return {
        producer: "intelligence",
        producerOperationId: row.job_id,
        lines: [
          {
            meter: "intelligence.research",
            originallyHeld: "1",
            approvedGrowth: "0",
            stillHeld: "0",
            committed: row.decision === "capture" ? "1" : "0",
            released: row.decision === "release" ? "1" : "0",
            resourceId: row.job_id,
            evidenceId: row.revision_id,
            evidenceRevision: row.revision_id,
            producerVersion,
            resultHash: row.result_hash,
          },
        ],
      };
    },
  };
}
