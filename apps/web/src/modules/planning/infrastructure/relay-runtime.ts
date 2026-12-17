import "server-only";
import { sql } from "drizzle-orm";
import { appendAudit } from "@/lib/audit";
import { type AppTx, getDb } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import { createCreativeReadyAssociationAdapter } from "@/modules/brand/infrastructure/creative-ready-association-adapter";
import type { UserId, WorkspaceId } from "@/modules/identity/domain/ids";
import type { PlanningBillingPort } from "../application/relay-worker";
import { toSqlConnection } from "./identity-runtime";
import { requestHasMedia } from "./message-media-sql";
import type {
  ObservedRelayJobCandidate,
  PlanningRelayDatabase,
  RelayAuditEvent,
  RelaySettlementCandidate,
} from "./postgres-relay-store";
import { createRelayGateway } from "./relay-gateway";
import { recordRevokedExpiredExecution } from "./relay-revoked-expiry";

/** Drizzle adapters expose raw rows as either a RowList array or `{ rows }`. */
export function normalizeRelayDriverRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (
    result !== null &&
    typeof result === "object" &&
    "rows" in result &&
    Array.isArray(result.rows)
  ) {
    return result.rows as T[];
  }
  throw new TypeError(
    "Planning Guido database driver returned an unsupported result shape.",
  );
}

const unavailableBilling: PlanningBillingPort = {
  async reserve() {
    return { unavailable: true };
  },
  async capture() {
    throw new Error("Planning Billing adapter is not bound.");
  },
  async release() {
    throw new Error("Planning Billing adapter is not bound.");
  },
  async retainForReconciliation() {
    throw new Error("Planning Billing adapter is not bound.");
  },
};

function relayGatewayFromEnvironment() {
  const endpoint = process.env.PLANNING_RELAY_GATEWAY_URL?.trim();
  const credential = process.env.PLANNING_RELAY_GATEWAY_TOKEN?.trim();
  const model = (
    process.env.PLANNING_RELAY_GATEWAY_MODEL ?? process.env.PLANNING_RELAY_MODEL
  )?.trim();
  if (!endpoint || !credential || !model) return null;
  return createRelayGateway({ endpoint, credential, model });
}

export function auditWithTransaction(tx: AppTx, event: RelayAuditEvent) {
  return appendAudit(tx, {
    workspaceId: event.workspaceId as WorkspaceId,
    actorUserId: event.actorUserId as UserId,
    actorKind: "user",
    action: "planning.relay_job_changed",
    targetType: "request",
    targetId: event.targetRequestId,
    metadata: { state: event.state, phase: event.phase },
  });
}

export function createPlanningRelayRuntime(capability: ServiceCapability): {
  database: PlanningRelayDatabase;
  authorize: PlanningRelayRuntimeAuthorization;
  billing: PlanningBillingPort;
  gateway: ReturnType<typeof relayGatewayFromEnvironment>;
} {
  const creativeReadiness = createCreativeReadyAssociationAdapter();
  const database: PlanningRelayDatabase = {
    async listCandidates(limit) {
      if (!database.listCandidatesByClass)
        throw new Error("RELAY_CLASS_DISCOVERY_UNAVAILABLE");
      return database.listCandidatesByClass("pending_dispatch", limit);
    },
    async listCandidatesByClass(candidateClass, limit) {
      const candidateKind = candidateClass ?? "pending_dispatch";
      const bounded = Math.max(1, Math.min(Math.floor(limit), 20));
      const shared = sql`
        SELECT r.id AS "requestId",r.workspace_id AS "workspaceId",
               r.actor_id AS "initiatorId",r.state,
               r.next_attempt_at::text AS "nextAttemptAt",r.attempt,
               r.lease_token AS "leaseToken",r.lease_expires_at::text AS "leaseExpiresAt",
               r.cancel_requested_at::text AS "cancelRequestedAt",
               r.provider_operation_id AS "providerOperationId",
               r.updated_at::text AS "updatedAt"
          FROM planning_requests r
         WHERE r.pilot_protocol IS NULL AND EXISTS (
                 SELECT 1 FROM identity_workspaces w WHERE w.id=r.workspace_id
               )
      `;
      const result = await getDb().execute(
        candidateKind === "pending_dispatch"
          ? sql`${shared} AND r.state='pending' AND r.cancel_requested_at IS NULL
                AND NOT ${sql.raw(requestHasMedia)}
                AND r.next_attempt_at<=clock_timestamp()
                ORDER BY r.next_attempt_at,r.created_at,r.id LIMIT ${bounded}`
          : candidateKind === "expired_execution"
            ? sql`${shared} AND r.state='running'
                    AND r.lease_expires_at<=clock_timestamp()
                    AND r.next_attempt_at<=clock_timestamp()
                  ORDER BY r.next_attempt_at,r.created_at,r.id LIMIT ${bounded}`
            : sql`${shared} AND r.state='failed' AND r.error_code='OUTCOME_UNKNOWN'
                    AND r.provider_operation_id IS NOT NULL
                    AND r.next_attempt_at<=clock_timestamp()
                    AND r.cancel_requested_at IS NULL
                  ORDER BY r.next_attempt_at,r.created_at,r.id LIMIT ${bounded}`,
      );
      return normalizeRelayDriverRows<{
        requestId: string;
        workspaceId: string;
        initiatorId: string;
        state: string;
        nextAttemptAt: Date | string;
        attempt: number;
        leaseToken: string | null;
        leaseExpiresAt: Date | string | null;
        cancelRequestedAt: Date | string | null;
        providerOperationId: string | null;
        updatedAt: Date | string;
      }>(result).map((candidate) => ({
        ...candidate,
        candidateClass: candidateKind,
      }));
    },
    async listSettlementCandidates(limit) {
      const bounded = Math.max(1, Math.min(Math.floor(limit), 20));
      const result = await getDb().execute(sql`
        SELECT o.request_id AS "requestId",o.workspace_id AS "workspaceId",
               r.actor_id AS "initiatorId",r.state AS "requestState",
               jsonb_agg(jsonb_build_object(
                 'id',o.id,'attemptId',o.attempt_id,'reservationId',o.reservation_id,
                 'action',o.action,'deliveryReference',o.delivery_reference,
                 'units',o.units,'reason',o.reason,'state',o.state,
                 'leaseToken',o.lease_token,'leaseExpiresAt',o.lease_expires_at,
                 'updatedAt',o.updated_at,'createdAt',o.created_at
               ) ORDER BY o.updated_at,o.created_at,o.id) AS "dueRows",
               min(o.updated_at) AS "oldestDueAt",min(o.created_at) AS "oldestCreatedAt"
          FROM planning_billing_settlement_outbox o
          JOIN planning_requests r ON r.id=o.request_id AND r.workspace_id=o.workspace_id
         WHERE r.pilot_protocol IS NULL AND EXISTS (
                 SELECT 1 FROM identity_workspaces w WHERE w.id=o.workspace_id
               )
           AND ((o.state='pending' AND o.updated_at<=clock_timestamp()-interval '5 seconds')
             OR (o.state='running' AND o.lease_expires_at<=clock_timestamp()
                 AND o.updated_at<=clock_timestamp()-interval '5 seconds'))
         GROUP BY o.request_id,o.workspace_id,r.actor_id,r.state
         ORDER BY min(o.updated_at),min(o.created_at),o.request_id,o.workspace_id
         LIMIT ${bounded}
      `);
      return normalizeRelayDriverRows<RelaySettlementCandidate>(result);
    },
    async listSettlementCandidatesDetailed(limit) {
      return database.listSettlementCandidates(limit) as Promise<
        Array<
          RelaySettlementCandidate & {
            requestState: string;
            dueRows: NonNullable<RelaySettlementCandidate["dueRows"]>;
          }
        >
      >;
    },
    async deferCandidateObservation(candidate) {
      assertServiceCapability(capability, "planning.jobs.run");
      return getDb().transaction(async (tx) => {
        const parent = normalizeRelayDriverRows<{ id: string }>(
          await tx.execute(sql`
            SELECT id FROM identity_workspaces WHERE id=${candidate.workspaceId} FOR UPDATE
          `),
        )[0];
        if (!parent) return false;
        const observed = normalizeRelayDriverRows<{ id: string }>(
          await tx.execute(sql`
            SELECT id FROM planning_requests
             WHERE id=${candidate.requestId} AND workspace_id=${candidate.workspaceId}
             FOR UPDATE
          `),
        )[0];
        if (!observed) return false;
        assertServiceCapability(capability, "planning.jobs.run");
        const classPredicate =
          candidate.candidateClass === "pending_dispatch"
            ? sql`r.state='pending' AND r.next_attempt_at<=clock_timestamp()
                  AND NOT ${sql.raw(requestHasMedia)}
                  AND r.cancel_requested_at IS NULL`
            : candidate.candidateClass === "expired_execution"
              ? sql`r.state='running' AND r.lease_expires_at<=clock_timestamp()
                   AND r.next_attempt_at<=clock_timestamp()`
              : sql`r.state='failed' AND r.error_code='OUTCOME_UNKNOWN'
                   AND r.provider_operation_id IS NOT NULL
                   AND r.next_attempt_at<=clock_timestamp()
                   AND r.cancel_requested_at IS NULL`;
        const updated = normalizeRelayDriverRows<{ id: string }>(
          await tx.execute(sql`
            UPDATE planning_requests r
               SET next_attempt_at=clock_timestamp()+interval '5 seconds',
                   updated_at=clock_timestamp()
             WHERE r.id=${candidate.requestId} AND r.workspace_id=${candidate.workspaceId}
               AND r.actor_id=${candidate.initiatorId}
               AND r.state=${candidate.state}
               AND r.next_attempt_at IS NOT DISTINCT FROM ${candidate.nextAttemptAt}
               AND r.attempt=${candidate.attempt}
               AND r.lease_token IS NOT DISTINCT FROM ${candidate.leaseToken}
               AND r.lease_expires_at IS NOT DISTINCT FROM ${candidate.leaseExpiresAt}
               AND r.cancel_requested_at IS NOT DISTINCT FROM ${candidate.cancelRequestedAt}
               AND r.provider_operation_id IS NOT DISTINCT FROM ${candidate.providerOperationId}
               AND r.updated_at IS NOT DISTINCT FROM ${candidate.updatedAt}
               AND ${classPredicate}
               AND EXISTS (SELECT 1 FROM identity_workspaces w WHERE w.id=r.workspace_id)
            RETURNING r.id
          `),
        );
        return updated.length > 0;
      });
    },
    async recoverRevokedExpiredExecution(candidate: ObservedRelayJobCandidate) {
      assertServiceCapability(capability, "planning.jobs.run");
      return getDb().transaction(async (tx) => {
        assertServiceCapability(capability, "planning.jobs.run");
        return recordRevokedExpiredExecution({
          tx,
          capability,
          candidate,
          async appendAudit(event) {
            await auditWithTransaction(tx, event);
          },
        });
      });
    },
    async deferSettlementObservation(candidate) {
      assertServiceCapability(capability, "planning.jobs.run");
      return getDb().transaction(async (tx) => {
        if (!candidate.dueRows || !candidate.requestState) return 0;
        const parent = normalizeRelayDriverRows<{ id: string }>(
          await tx.execute(sql`
            SELECT id FROM identity_workspaces WHERE id=${candidate.workspaceId} FOR UPDATE
          `),
        )[0];
        if (!parent) return 0;
        const request = normalizeRelayDriverRows<{ id: string }>(
          await tx.execute(sql`
            SELECT id FROM planning_requests
             WHERE id=${candidate.requestId} AND workspace_id=${candidate.workspaceId}
               AND actor_id=${candidate.initiatorId} AND state=${candidate.requestState}
             FOR UPDATE
          `),
        )[0];
        if (!request) return 0;
        let moved = 0;
        for (const row of candidate.dueRows) {
          const locked = normalizeRelayDriverRows<{ id: string }>(
            await tx.execute(sql`
              SELECT id FROM planning_billing_settlement_outbox
               WHERE id=${row.id} AND workspace_id=${candidate.workspaceId}
                 AND request_id=${candidate.requestId}
               FOR UPDATE
            `),
          )[0];
          if (!locked) continue;
          assertServiceCapability(capability, "planning.jobs.run");
          const updated = normalizeRelayDriverRows<{ id: string }>(
            await tx.execute(sql`
              UPDATE planning_billing_settlement_outbox o
                 SET updated_at=clock_timestamp()
               WHERE o.id=${row.id} AND o.workspace_id=${candidate.workspaceId}
                 AND o.request_id=${candidate.requestId} AND o.attempt_id=${row.attemptId}
                 AND o.reservation_id=${row.reservationId} AND o.action=${row.action}
                 AND o.delivery_reference IS NOT DISTINCT FROM ${row.deliveryReference}
                 AND o.units IS NOT DISTINCT FROM ${row.units}
                 AND o.reason IS NOT DISTINCT FROM ${row.reason}
                 AND o.state=${row.state}
                 AND o.lease_token IS NOT DISTINCT FROM ${row.leaseToken}
                 AND o.lease_expires_at IS NOT DISTINCT FROM ${row.leaseExpiresAt}
                 AND o.updated_at IS NOT DISTINCT FROM ${row.updatedAt}
                 AND ((o.state='pending'
                       AND o.updated_at<=clock_timestamp()-interval '5 seconds')
                   OR (o.state='running' AND o.lease_expires_at<=clock_timestamp()
                       AND o.updated_at<=clock_timestamp()-interval '5 seconds'))
                 AND EXISTS (SELECT 1 FROM identity_workspaces w WHERE w.id=o.workspace_id)
                 AND EXISTS (SELECT 1 FROM planning_requests r
                   WHERE r.id=o.request_id AND r.workspace_id=o.workspace_id
                     AND r.actor_id=${candidate.initiatorId}
                     AND r.state=${candidate.requestState})
              RETURNING o.id
            `),
          );
          moved += updated.length;
        }
        return moved;
      });
    },
    async withServiceWorkspaceMutation(scope, run) {
      return withServiceWorkspaceMutation(
        capability,
        scope,
        "member",
        async (tx, context) =>
          run(toSqlConnection(tx), async (event) =>
            auditWithTransaction(tx, {
              ...event,
              workspaceId: context.workspaceId,
            }),
          ),
      );
    },
  };
  return {
    database,
    authorize: async (connection, job) => {
      // withServiceWorkspaceMutation already rechecks and locks the initiating
      // member's current Identity membership for this exact workspace.
      if (!job.brandSnapshot) return "allowed";
      const tx = connection.appTx;
      if (!tx || job.brandSnapshot.media.completeness !== "complete")
        return "unavailable";
      if (job.brandSnapshot.media.assets.length === 0) return "allowed";
      try {
        const inspected = await creativeReadiness.inspect(
          tx,
          job.workspaceId,
          job.brandSnapshot.media.assets.map(({ assetId, version }) => ({
            assetId,
            version,
          })),
        );
        if (inspected.length !== job.brandSnapshot.media.assets.length)
          return "unavailable";
        const byKey = new Map(
          inspected.map((asset) => [
            `${asset.assetId}:${asset.version}`,
            asset,
          ]),
        );
        return job.brandSnapshot.media.assets.every((reference) => {
          const asset = byKey.get(`${reference.assetId}:${reference.version}`);
          return (
            asset?.workspaceId === job.workspaceId &&
            asset.version === reference.version &&
            asset.status === "ready" &&
            asset.mimeType === reference.mimeType &&
            asset.measuredBytes === reference.measuredBytes &&
            asset.durationSeconds === reference.durationSeconds
          );
        })
          ? "allowed"
          : "unavailable";
      } catch {
        return "unavailable";
      }
    },
    billing: unavailableBilling,
    gateway: relayGatewayFromEnvironment(),
  };
}

export type PlanningRelayRuntimeAuthorization = (
  tx: import("./postgres-repository").PlanningSqlConnection,
  job: import("../application/relay-worker").RelayJob,
) => Promise<"allowed" | "denied" | "unavailable">;
