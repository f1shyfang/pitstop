import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { appendAuditReturningId, registerAuditActions } from "@/lib/audit";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { generatedOutputBindingHash } from "@/modules/creative/infrastructure/pilot-generated-output-evidence";
import {
  workspaceId as identityWorkspaceId,
  userId,
} from "@/modules/identity/domain/ids";
import type {
  BillingGeneratedOutputQuota,
  GeneratedOutputEvidenceBinding,
  GeneratedOutputIntent,
  GeneratedOutputLocator,
  GeneratedOutputReservation,
} from "../application/generated-output-quota";
import { BillingError } from "../domain/contracts";
import {
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "../domain/pilot-policy";

const PILOT_STORAGE_LIMIT = BigInt("1073741824");
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const outputBytes = (operation: GeneratedOutputIntent["operation"]) =>
  operation === "video" ? BigInt("52428800") : BigInt("10485760");

registerAuditActions("billing", {
  "pilot.generated_output_transition": {
    targetType: "job",
    metadata: { transition: { kind: "enum", values: ["hold"] } },
  },
});

function rows<T>(value: unknown): T[] {
  return Array.isArray(value) ? value : ((value as { rows?: T[] }).rows ?? []);
}
function fail(message: string): never {
  throw new BillingError("RECONCILIATION_PENDING", message, true);
}

type Scope = {
  grantId: string;
  state: string;
  used: bigint;
  held: bigint;
  limit: bigint;
};
type Allocation = {
  id: string;
  reservation_id: string;
  job_id: string;
  actor_id: string;
  input_hash: string;
  operation: string;
  requested_bytes: string;
  state: "held" | "used" | "released";
  binding_hash: string;
  current_effect_id: string | null;
  version: string;
  effect_kind: string | null;
};

export function createBillingPilotGeneratedOutputQuota(
  evidence: GeneratedOutputEvidenceBinding,
): BillingGeneratedOutputQuota {
  async function prefix(
    tx: AppTx,
    workspace: string,
    active: boolean,
    context: WorkspaceContext,
  ): Promise<Scope> {
    if (!UUID.test(workspace)) fail("Generated-output workspace ID is invalid");
    if (context.workspaceId !== workspace)
      fail(
        "Generated-output workspace context differs from the requested workspace",
      );
    await requireWorkspaceInTransaction(tx, context.actor, workspace, "member");
    const membership = rows<{ user_id: string }>(
      await tx.execute(sql`
        SELECT user_id FROM identity_memberships
        WHERE workspace_id=${workspace} AND user_id=${context.actor.userId}
        FOR KEY SHARE
      `),
    )[0];
    if (!membership) fail("Current workspace membership unavailable");
    const [grant] = rows<{
      id: string;
      state: string;
      policy_hash: string;
      policy_version: string;
    }>(
      await tx.execute(sql`
      SELECT id,state,policy_hash,policy_version FROM billing_pilot_grants WHERE workspace_id=${workspace} FOR UPDATE
    `),
    );
    if (
      !grant ||
      grant.policy_hash !== PILOT_POLICY_HASH ||
      grant.policy_version !== PILOT_POLICY_VERSION ||
      (active && grant.state !== "active")
    )
      fail("Active fixed Pilot storage authority unavailable");
    const [usage] = rows<{
      meter_limit: string;
      used: string | null;
      held: string | null;
      totals_state: string;
    }>(
      await tx.execute(sql`
      SELECT meter_limit::text,used::text,held::text,totals_state FROM billing_pilot_usage
      WHERE grant_id=${grant.id} AND workspace_id=${workspace} AND meter='storage.bytes' FOR UPDATE
    `),
    );
    if (
      usage?.totals_state !== "verified" ||
      usage.meter_limit !== PILOT_STORAGE_LIMIT.toString() ||
      usage.used === null ||
      usage.held === null
    )
      fail("Verified Pilot storage baseline unavailable");
    return {
      grantId: grant.id,
      state: grant.state,
      used: BigInt(usage.used),
      held: BigInt(usage.held),
      limit: BigInt(usage.meter_limit),
    };
  }

  function validate(
    facts: GeneratedOutputIntent,
    locator: GeneratedOutputLocator,
    context: WorkspaceContext,
  ) {
    if (
      facts.workspaceId !== locator.workspaceId ||
      facts.jobId !== locator.jobId ||
      !UUID.test(facts.actorId) ||
      facts.actorId !== context.actor.userId ||
      !/^[0-9a-f]{64}$/.test(facts.inputHash) ||
      !["image", "video", "persona_base"].includes(facts.operation)
    )
      fail("Persisted Creative generated-output binding mismatch");
    return outputBytes(facts.operation);
  }

  async function allocation(
    tx: AppTx,
    scope: Scope,
    facts: GeneratedOutputIntent,
  ): Promise<Allocation | undefined> {
    return rows<Allocation>(
      await tx.execute(sql`
      SELECT a.id,a.reservation_id,a.job_id,a.actor_id,a.input_hash,a.operation,
             a.requested_bytes::text,a.state,a.binding_hash,a.current_effect_id,a.version::text,
             e.kind AS effect_kind
        FROM billing_pilot_generated_output_allocations a
        LEFT JOIN billing_pilot_generated_output_effects e ON e.id=a.current_effect_id AND e.allocation_id=a.id
       WHERE a.workspace_id=${facts.workspaceId} AND a.grant_id=${scope.grantId} AND a.job_id=${facts.jobId}
       FOR UPDATE OF a
    `),
    )[0];
  }

  function assertSame(
    row: Allocation,
    facts: GeneratedOutputIntent,
    expectedBytes: bigint,
  ) {
    const binding = generatedOutputBindingHash({
      workspaceId: facts.workspaceId,
      jobId: facts.jobId,
      actorId: facts.actorId,
      inputHash: facts.inputHash,
      operation: facts.operation,
      requestedBytes: expectedBytes.toString(),
    });
    if (
      row.actor_id !== facts.actorId ||
      row.input_hash !== facts.inputHash ||
      row.operation !== facts.operation ||
      row.requested_bytes !== expectedBytes.toString() ||
      row.binding_hash !== binding ||
      row.state !== "held" ||
      row.effect_kind !== "hold" ||
      facts.reservationId !== row.reservation_id ||
      facts.reservationKey !== `creative:pilot-output:${facts.jobId}` ||
      facts.reservationBytes !== expectedBytes.toString() ||
      facts.quotaState !== "reserved"
    )
      fail("Generated-output reservation replay changed job binding");
  }

  async function lookup(
    tx: AppTx,
    context: WorkspaceContext,
    locator: GeneratedOutputLocator,
  ): Promise<GeneratedOutputReservation | null> {
    const scope = await prefix(tx, locator.workspaceId, false, context);
    const facts = await evidence.lockIntent(tx, locator);
    const expected = validate(facts, locator, context);
    const row = await allocation(tx, scope, facts);
    if (!row) return null;
    assertSame(row, facts, expected);
    return {
      reservationId: row.reservation_id,
      workspaceId: facts.workspaceId,
      jobId: facts.jobId,
      requestedBytes: row.requested_bytes,
      state: "held",
    };
  }

  return {
    async holdInTransaction(tx, context, locator) {
      const scope = await prefix(tx, locator.workspaceId, true, context);
      const facts = await evidence.lockIntent(tx, locator);
      const requested = validate(facts, locator, context);
      const prior = await allocation(tx, scope, facts);
      if (prior) {
        assertSame(prior, facts, requested);
        return {
          reservationId: prior.reservation_id,
          workspaceId: facts.workspaceId,
          jobId: facts.jobId,
          requestedBytes: prior.requested_bytes,
          state: "held" as const,
        };
      }
      if (
        facts.executionState !== "queued" ||
        facts.settlementState !== "reserved" ||
        facts.quotaState !== "none" ||
        facts.reservationId !== null ||
        facts.reservationKey !== null ||
        facts.reservationBytes !== null
      )
        fail(
          "Generated-output hold requires a persisted reserved job without a prior Pilot hold",
        );
      if (scope.used + scope.held + requested > scope.limit)
        throw new BillingError(
          "ENTITLEMENT_DENIED",
          "Workspace storage capacity would be exceeded",
        );
      const reservationId = randomUUID();
      const allocationId = randomUUID();
      const operationId = randomUUID();
      const key = `creative:pilot-output:${facts.jobId}`;
      const bindingHash = generatedOutputBindingHash({
        workspaceId: facts.workspaceId,
        jobId: facts.jobId,
        actorId: facts.actorId,
        inputHash: facts.inputHash,
        operation: facts.operation,
        requestedBytes: requested.toString(),
      });
      const intentJson = {
        actorId: facts.actorId,
        jobId: facts.jobId,
        inputHash: facts.inputHash,
        operation: facts.operation,
        outputCount: 1,
        requestedBytes: requested.toString(),
        bindingHash,
      };
      await tx.execute(
        sql`INSERT INTO billing_pilot_reservations(id,grant_id,workspace_id,producer,operation_id,job_or_resource_id,idempotency_key,intent_json,intent_hash,policy_hash) VALUES(${reservationId},${scope.grantId},${facts.workspaceId},'creative',${operationId},${facts.jobId},${key},${JSON.stringify(intentJson)}::jsonb,${bindingHash},${PILOT_POLICY_HASH})`,
      );
      await tx.execute(
        sql`INSERT INTO billing_pilot_reservation_lines(reservation_id,workspace_id,meter,requested,held) VALUES(${reservationId},${facts.workspaceId},'storage.bytes',${requested.toString()},${requested.toString()})`,
      );
      await tx.execute(
        sql`INSERT INTO billing_pilot_generated_output_allocations(id,reservation_id,workspace_id,grant_id,job_id,actor_id,input_hash,operation,requested_bytes,actual_bytes,state,binding_hash,current_effect_id,version) VALUES(${allocationId},${reservationId},${facts.workspaceId},${scope.grantId},${facts.jobId},${facts.actorId},${facts.inputHash},${facts.operation},${requested.toString()},NULL,'held',${bindingHash},NULL,0)`,
      );
      const auditId = await appendAuditReturningId(tx, {
        workspaceId: identityWorkspaceId(facts.workspaceId),
        actorUserId: userId(facts.actorId),
        actorKind: "user",
        action: "billing.pilot.generated_output_transition",
        targetType: "job",
        targetId: facts.jobId,
        metadata: { transition: "hold" },
      });
      const effectId = randomUUID();
      await tx.execute(
        sql`INSERT INTO billing_pilot_generated_output_effects(id,allocation_id,reservation_id,workspace_id,grant_id,job_id,actor_id,input_hash,operation,kind,before_state,after_state,requested_bytes,actual_bytes,binding_hash,evidence_revision,job_fence,previous_effect_id,previous_version,audit_id,result_hash) VALUES(${effectId},${allocationId},${reservationId},${facts.workspaceId},${scope.grantId},${facts.jobId},${facts.actorId},${facts.inputHash},${facts.operation},'hold',NULL,'held',${requested.toString()},NULL,${bindingHash},'1',0,NULL,0,${auditId},${bindingHash})`,
      );
      await tx.execute(
        sql`UPDATE billing_pilot_generated_output_allocations SET current_effect_id=${effectId},version=version+1 WHERE id=${allocationId}`,
      );
      const updated = rows(
        await tx.execute(
          sql`UPDATE billing_pilot_usage SET used=${scope.used.toString()},held=${(scope.held + requested).toString()},known_used_lower_bound=${scope.used.toString()},known_held_lower_bound=${(scope.held + requested).toString()},version=version+1,updated_at=clock_timestamp() WHERE grant_id=${scope.grantId} AND workspace_id=${facts.workspaceId} AND meter='storage.bytes' AND totals_state='verified' AND used=${scope.used.toString()} AND held=${scope.held.toString()} RETURNING grant_id`,
        ),
      );
      if (updated.length !== 1)
        fail("Pilot storage counters changed during generated-output hold");
      await evidence.attachReservation(
        tx,
        facts,
        reservationId,
        requested.toString(),
      );
      return {
        reservationId,
        workspaceId: facts.workspaceId,
        jobId: facts.jobId,
        requestedBytes: requested.toString(),
        state: "held" as const,
      };
    },
    lookupInTransaction: lookup,
  };
}
