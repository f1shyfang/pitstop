import "server-only";
import { sql } from "drizzle-orm";
import { appendAudit } from "@/lib/audit";
import { type AppTx, getDb } from "@/lib/db";
import {
  type ServiceCapability,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import { createCreativeReadyAssociationAdapter } from "@/modules/brand/infrastructure/creative-ready-association-adapter";
import type { UserId, WorkspaceId } from "@/modules/identity/domain/ids";
import type { PlanningBillingPort } from "../application/relay-worker";
import { toSqlConnection } from "./identity-runtime";
import type {
  PlanningRelayDatabase,
  RelayAuditEvent,
} from "./postgres-relay-store";
import { createRelayGateway } from "./relay-gateway";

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
  const model = process.env.PLANNING_RELAY_MODEL?.trim();
  if (!endpoint || !credential || !model) return null;
  return createRelayGateway({ endpoint, credential, model });
}

function auditWithTransaction(tx: AppTx, event: RelayAuditEvent) {
  return appendAudit(tx, {
    workspaceId: event.workspaceId as WorkspaceId,
    actorUserId: event.actorUserId as UserId,
    actorKind: "system",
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
      const bounded = Math.max(1, Math.min(Math.floor(limit), 20));
      const result = await getDb().execute(sql`
        SELECT id AS "requestId", workspace_id AS "workspaceId", actor_id AS "initiatorId"
          FROM planning_requests
         WHERE (state='pending' AND next_attempt_at <= now())
            OR (state='running' AND lease_expires_at <= now())
            OR (state='failed' AND error_code='OUTCOME_UNKNOWN'
                AND provider_operation_id IS NOT NULL AND next_attempt_at <= now())
         ORDER BY next_attempt_at, created_at, id
         LIMIT ${bounded}
      `);
      return Array.from(
        result as unknown as Array<{
          requestId: string;
          workspaceId: string;
          initiatorId: string;
        }>,
      );
    },
    async listSettlementCandidates(limit) {
      const bounded = Math.max(1, Math.min(Math.floor(limit), 20));
      const result = await getDb().execute(sql`
        SELECT DISTINCT o.request_id AS "requestId", o.workspace_id AS "workspaceId",
               r.actor_id AS "initiatorId"
          FROM planning_billing_settlement_outbox o
          JOIN planning_requests r ON r.id=o.request_id AND r.workspace_id=o.workspace_id
         WHERE o.state='pending' OR (o.state='running' AND o.lease_expires_at <= now())
         ORDER BY o.request_id, o.workspace_id
         LIMIT ${bounded}
      `);
      return Array.from(
        result as unknown as Array<{
          requestId: string;
          workspaceId: string;
          initiatorId: string;
        }>,
      );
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
