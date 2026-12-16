import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import type { PilotProducerEvidenceVerifier } from "../application/pilot-ports";
import { settlePilotActionInTransaction } from "./pilot-repository";

const evidenceLocator = z.strictObject({
  operationId: z.uuid(),
  observationId: z.uuid(),
});
const proof = z.object({
  workspace_id: z.uuid(),
  reservation_id: z.uuid(),
  id: z.uuid(),
  observation_hash: z.string().regex(/^[0-9a-f]{64}$/u),
  producer_version: z.number().int().positive(),
  decision: z.enum(["capture", "release"]),
});
function rows(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (
    value &&
    typeof value === "object" &&
    "rows" in value &&
    Array.isArray(value.rows)
  )
    return value.rows;
  throw new Error("planning_pilot_settlement_driver_unavailable");
}
/** Private original verifier. All requested IDs are LOCATORS ONLY. The actual
 * native immutable source receipt decides one captured/released request; caller
 * units/reason/delivery/status strings are not accepted. Accounting remains
 * possible after original member/grant/read access loss without fresh dispatch. */
export function createPilotPlanningRelayFactory() {
  const verifier = Object.freeze<PilotProducerEvidenceVerifier>({
    producer: "planning" as const,
    async verifyPersistedEvidenceInTransaction(tx, capability, input) {
      assertServiceCapability(capability, "planning.jobs.run");
      const command = evidenceLocator.parse({
        operationId: input.producerOperationId,
        observationId: input.evidenceRevision,
      });
      const [raw] = rows(
        await tx.execute(sql`
        SELECT o.workspace_id,o.reservation_id,r.id,r.observation_hash,r.producer_version,
          planning_pilot_relay_assert_terminal(o.workspace_id,o.id,r.id) AS decision
        FROM planning_pilot_relay_operations o JOIN planning_pilot_relay_observations r
          ON r.workspace_id=o.workspace_id AND r.operation_id=o.id
        WHERE o.id=${command.operationId}::uuid AND o.reservation_id=${input.reservationId}::uuid
          AND r.id=${command.observationId}::uuid`),
      );
      const checked = proof.parse(raw);
      assertServiceCapability(capability, "planning.jobs.run");
      return {
        producer: "planning",
        producerOperationId: command.operationId,
        lines: [
          {
            meter: "planning.relay",
            originallyHeld: "1",
            approvedGrowth: "0",
            committed: checked.decision === "capture" ? "1" : "0",
            released: checked.decision === "release" ? "1" : "0",
            stillHeld: "0",
            resourceId: command.operationId,
            evidenceId: checked.id,
            evidenceRevision: checked.id,
            producerVersion: checked.producer_version,
            resultHash: checked.observation_hash,
          },
        ],
      };
    },
  });
  return Object.freeze({
    async settleOriginalInTransaction(
      tx: AppTx,
      capability: ServiceCapability,
      raw: Readonly<{
        workspaceId: string;
        operationId: string;
        observationId: string;
      }>,
    ) {
      assertServiceCapability(capability, "planning.jobs.run");
      const command = evidenceLocator
        .extend({ workspaceId: z.uuid() })
        .parse(raw);
      const [operation] = rows(
        await tx.execute(
          sql`SELECT reservation_id FROM planning_pilot_relay_operations WHERE workspace_id=${command.workspaceId}::uuid AND id=${command.operationId}::uuid`,
        ),
      );
      const bound = z.object({ reservation_id: z.uuid() }).parse(operation);
      return settlePilotActionInTransaction(
        tx,
        capability,
        {
          reservationId: bound.reservation_id,
          producerOperationId: command.operationId,
          evidenceRevision: command.observationId,
        },
        { planning: verifier },
      );
    },
  });
}
