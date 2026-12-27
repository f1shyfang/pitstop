import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { readPilotRelayConfiguration } from "./pilot-relay-configuration";
import { createPilotPlanningRelayExecutor } from "./pilot-relay-executor";
import { normalizeRelayDriverRows } from "./relay-runtime";

const candidateSchema = z.object({
  workspaceId: z.uuid(),
  operationId: z.uuid(),
  action: z.enum(["settle", "unstarted", "status", "seal", "dispatch"]),
});

export async function runPilotRelayBatch(
  capability: ServiceCapability,
  maxJobs: number,
) {
  assertServiceCapability(capability, "planning.jobs.run");
  const db = getDb();
  const configured = readPilotRelayConfiguration() !== null;
  const candidates = z.array(candidateSchema).parse(
    normalizeRelayDriverRows<unknown>(
      await db.execute(sql`
        SELECT q.workspace_id AS "workspaceId", o.id AS "operationId", due.action
        FROM planning_requests q
        JOIN planning_pilot_relay_operations o
          ON o.workspace_id=q.workspace_id AND o.request_id=q.id AND o.id=q.pilot_operation_id
        JOIN billing_pilot_reservations b
          ON b.workspace_id=o.workspace_id AND b.id=o.reservation_id AND b.grant_id=o.grant_id
        LEFT JOIN planning_pilot_relay_effects p
          ON p.workspace_id=o.workspace_id AND p.operation_id=o.id AND p.kind='prepare'
        CROSS JOIN LATERAL (
          SELECT CASE
            WHEN (q.state<>'running' OR q.lease_expires_at<=statement_timestamp()
                OR q.cancel_requested_at IS NOT NULL) AND EXISTS (
              SELECT 1 FROM planning_pilot_relay_observations r
              WHERE r.workspace_id=o.workspace_id AND r.operation_id=o.id
                AND (r.kind='local_no_execution' OR
                  (r.kind='status' AND r.facts->'status'->>'state' IN ('completed','sealed_no_execution')))
            ) THEN 'settle'
            WHEN p.id IS NULL AND (
              (q.state='pending' AND q.cancel_requested_at IS NOT NULL)
              OR (q.state='running' AND (q.cancel_requested_at IS NOT NULL OR q.lease_expires_at<=statement_timestamp()))
            ) THEN 'unstarted'
            WHEN ${configured} AND p.id IS NOT NULL
              AND (q.state='failed' AND q.error_code='OUTCOME_UNKNOWN' OR
                q.state='running' AND q.lease_expires_at<=statement_timestamp()) THEN
                  CASE WHEN q.cancel_requested_at IS NOT NULL OR p.original_deadline_at<=statement_timestamp()
                    THEN 'seal' ELSE 'status' END
            WHEN ${configured} AND q.state='pending' AND q.cancel_requested_at IS NULL
              THEN 'dispatch'
          END AS action
        ) due
        WHERE q.pilot_protocol='pilot_planning_relay_v1' AND b.state='held'
          AND due.action IS NOT NULL
          -- Removed initiators cannot authorize gateway work. Skip them before
          -- LIMIT so an unresolved original cannot monopolize every batch.
          -- Claims still recheck membership under lock. Local accounting needs
          -- neither current membership nor a gateway retry window.
          AND (due.action IN ('settle','unstarted') OR (
            q.next_attempt_at<=statement_timestamp() AND EXISTS (
              SELECT 1 FROM identity_memberships m
              WHERE m.workspace_id=o.workspace_id AND m.user_id=o.actor_user_id
            )
          ))
        ORDER BY CASE due.action WHEN 'settle' THEN 0 WHEN 'unstarted' THEN 1
          WHEN 'seal' THEN 2 WHEN 'status' THEN 2 ELSE 3 END,
          q.next_attempt_at,q.created_at,q.id
        LIMIT ${maxJobs}
      `),
    ),
  );
  if (candidates.length === 0) return null;
  const executor = createPilotPlanningRelayExecutor(capability, db);
  const counts = {
    examined: 0,
    started: 0,
    settled: 0,
    reconciled: 0,
    pending: 0,
  };
  const deadline = performance.now() + 25_000;
  for (const { workspaceId, operationId, action } of candidates) {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining < 2_000) break;
    assertServiceCapability(capability, "planning.jobs.run");
    counts.examined++;
    const locator = { workspaceId, operationId };
    try {
      switch (action) {
        case "settle": {
          const result = await executor.settleKnownOriginal(locator);
          if (result.kind === "known_terminal_applied") counts.settled++;
          if (result.kind === "no_known_terminal") counts.pending++;
          break;
        }
        case "unstarted": {
          const result = await executor.settleBeforePrepare(locator);
          if (result.kind === "known_terminal_applied") counts.settled++;
          if (result.kind === "no_known_terminal") counts.pending++;
          break;
        }
        case "dispatch": {
          const result = await executor.run(
            locator,
            Math.min(20_000, remaining - 2_000),
          );
          counts[result.kind === "busy" ? "pending" : "started"]++;
          break;
        }
        case "seal":
        case "status": {
          const result = await executor.reconcileOriginal(
            { ...locator, mode: action },
            Math.min(10_000, remaining - 2_000),
          );
          counts[
            result.kind === "known_terminal_applied" ||
            result.kind === "completion_observed" ||
            result.kind === "sealed_observed"
              ? "reconciled"
              : "pending"
          ]++;
          break;
        }
      }
    } catch {
      // The durable request and receipt stay eligible for a later run.
      counts.pending++;
    }
  }
  return counts;
}
