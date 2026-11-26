import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { appendAuditReturningId, registerAuditActions } from "@/lib/audit";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
} from "@/lib/jobs/service";
import {
  workspaceId as identityWorkspaceId,
  userId,
} from "@/modules/identity/domain/ids";
import type { MediaQuotaReservation } from "../application/media-quota";
import {
  applyPilotBaselineTransition,
  type PilotBaselineTransition,
} from "../application/pilot-baseline-accounting";
import type {
  BillingPilotStorageQuota,
  PilotStorageEvidenceBinding,
  PilotStorageIntent,
  PilotStorageLocator,
  PilotStorageVerified,
} from "../application/pilot-storage-quota";
import { BillingError } from "../domain/contracts";
import { parsePilotUnits } from "../domain/pilot-accounting";
import {
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "../domain/pilot-policy";

registerAuditActions("billing", {
  "pilot.storage_transition": {
    targetType: "creative_media",
    metadata: {
      transition: {
        kind: "enum",
        values: ["hold", "capture", "release_held", "release_used"],
      },
    },
  },
});

function rows<T>(value: unknown): T[] {
  return Array.isArray(value) ? value : ((value as { rows?: T[] }).rows ?? []);
}
function fail(message: string): never {
  throw new BillingError("RECONCILIATION_PENDING", message, true);
}
type Scope = {
  grant_id: string;
  state: string;
  meter_limit: string;
  used: string;
  held: string;
};
type Allocation = {
  id: string;
  reservation_id: string;
  state: "held" | "used" | "released";
  quantity: string;
  actor_id: string;
  binding_hash: string;
  current_storage_effect_id: string;
  row_version: string;
  terminal_kind: string;
  source_effect_id: string | null;
  object_version: string | null;
  checksum_sha256: string | null;
};

export async function hasPilotStorageAuthorityInTransaction(
  tx: AppTx,
  workspaceId: string,
): Promise<boolean> {
  await tx.execute(
    sql`select id from identity_workspaces where id=${workspaceId} for update`,
  );
  return (
    rows(
      await tx.execute(
        sql`select id from billing_pilot_grants where workspace_id=${workspaceId}`,
      ),
    ).length > 0
  );
}

export function createBillingPilotStorageQuota(
  evidence: PilotStorageEvidenceBinding,
): BillingPilotStorageQuota {
  async function prefix(
    tx: AppTx,
    workspaceId: string,
    active: boolean,
    context?: WorkspaceContext,
  ): Promise<Scope> {
    if (context) {
      if (context.workspaceId !== workspaceId)
        fail("Storage workspace binding changed");
      await requireWorkspaceInTransaction(
        tx,
        context.actor,
        workspaceId,
        "member",
      );
    } else
      await tx.execute(
        sql`select id from identity_workspaces where id=${workspaceId} for update`,
      );
    const [grant] = rows<{
      id: string;
      state: string;
      policy_hash: string;
      policy_version: string;
    }>(
      await tx.execute(
        sql`select id,state,policy_hash,policy_version from billing_pilot_grants where workspace_id=${workspaceId} for update`,
      ),
    );
    if (
      !grant ||
      grant.policy_hash !== PILOT_POLICY_HASH ||
      grant.policy_version !== PILOT_POLICY_VERSION ||
      (active && grant.state !== "active")
    )
      fail("Active fixed pilot storage authority unavailable");
    const usage = rows<{
      meter: string;
      meter_limit: string;
      used: string;
      held: string;
      totals_state: string;
    }>(
      await tx.execute(
        sql`select meter,meter_limit::text,used::text,held::text,totals_state from billing_pilot_usage where grant_id=${grant.id} and workspace_id=${workspaceId} order by meter for update`,
      ),
    );
    const storage = usage.find((row) => row.meter === "storage.bytes");
    if (
      !storage ||
      storage.totals_state !== "verified" ||
      storage.meter_limit !== "1073741824"
    )
      fail("Verified pilot storage baseline unavailable");
    return { ...storage, grant_id: grant.id, state: grant.state };
  }
  function validate(
    intent: PilotStorageIntent,
    locator: PilotStorageLocator,
    context?: WorkspaceContext,
  ) {
    parsePilotUnits(intent.declaredBytes);
    if (
      intent.workspaceId !== locator.workspaceId ||
      intent.mediaId !== locator.mediaId ||
      intent.quotaLedgerFamily === "legacy" ||
      !/^[a-f0-9]{64}$/.test(intent.bindingHash) ||
      (context && intent.actorId !== context.actor.userId)
    )
      fail("Persisted Creative storage binding mismatch");
  }
  async function allocation(
    tx: AppTx,
    scope: Scope,
    intent: PilotStorageIntent,
  ): Promise<Allocation | undefined> {
    return rows<Allocation>(
      await tx.execute(sql`select a.id,g.reservation_id,g.state,g.quantity::text,g.current_storage_effect_id,g.row_version::text,e.actor_id,e.binding_hash,e.kind as terminal_kind,e.source_effect_id,e.object_version,e.checksum_sha256
      from billing_pilot_resource_allocations a join billing_pilot_allocation_generations g on g.allocation_id=a.id and g.generation=a.current_generation
      left join billing_pilot_storage_effects e on e.id=g.current_storage_effect_id
      where a.workspace_id=${intent.workspaceId} and a.grant_id=${scope.grant_id} and a.meter='storage.bytes' and a.producer='creative' and a.resource_kind='creative_media' and a.resource_id=${intent.mediaId}
      for update of a,g`),
    )[0];
  }
  function same(row: Allocation, intent: PilotStorageIntent) {
    if (
      row.actor_id !== intent.actorId ||
      row.binding_hash !== intent.bindingHash ||
      row.quantity !== intent.declaredBytes ||
      (intent.reservationId !== null &&
        intent.reservationId !== row.reservation_id)
    )
      fail("Pilot storage reservation replay changed binding");
  }
  async function usage(
    tx: AppTx,
    scope: Scope,
    transition: PilotBaselineTransition,
  ) {
    const result = applyPilotBaselineTransition({
      meter: "storage.bytes",
      limit: scope.meter_limit,
      totals: {
        state: "verified",
        used: scope.used,
        held: scope.held,
        knownUsedLowerBound: scope.used,
        knownHeldLowerBound: scope.held,
      },
      transition,
    });
    if (result.totals.state !== "verified") fail("Storage totals unavailable");
    await tx.execute(
      sql`update billing_pilot_usage set used=${result.totals.used},held=${result.totals.held},known_used_lower_bound=${result.totals.used},known_held_lower_bound=${result.totals.held},version=version+1,updated_at=GREATEST(updated_at,clock_timestamp()) where grant_id=${scope.grant_id} and meter='storage.bytes'`,
    );
  }
  async function effect(
    tx: AppTx,
    scope: Scope,
    intent: PilotStorageIntent,
    allocationId: string,
    kind: string,
    before: string | null,
    after: string,
    predecessorId: string | null,
    previousVersion: string,
    sourceEffectId: string | null = null,
    captureProof?: PilotStorageVerified,
  ) {
    const id = randomUUID();
    const cleanup = kind === "release_held" || kind === "release_used";
    const auditId = await appendAuditReturningId(tx, {
      workspaceId: identityWorkspaceId(intent.workspaceId),
      actorUserId: cleanup ? null : userId(intent.actorId),
      actorKind: cleanup ? "system" : "user",
      action: "billing.pilot.storage_transition",
      targetType: "creative_media",
      targetId: intent.mediaId,
      metadata: { transition: kind },
    });
    await tx.execute(sql`insert into billing_pilot_storage_effects(id,allocation_id,generation,workspace_id,grant_id,meter,producer,media_id,actor_id,kind,before_state,after_state,units,binding_hash,predecessor_id,previous_version,source_effect_id,audit_id,object_version,checksum_sha256)
      values(${id},${allocationId},1,${intent.workspaceId},${scope.grant_id},'storage.bytes','creative',${intent.mediaId},${intent.actorId},${kind},${before},${after},${intent.declaredBytes},${intent.bindingHash},${predecessorId},${previousVersion},${sourceEffectId},${auditId},${captureProof?.objectVersion ?? null},${captureProof?.checksumSha256 ?? null})`);
    return id;
  }
  function view(
    intent: PilotStorageIntent,
    row: Allocation,
  ): MediaQuotaReservation {
    return {
      id: row.reservation_id,
      workspaceId: intent.workspaceId,
      actorId: intent.actorId,
      uploadId: `creative:upload:${intent.mediaId}`,
      reservationKey: `creative:upload:${intent.mediaId}`,
      requestedBytes: row.quantity,
      actualBytes:
        row.state === "used" || row.terminal_kind === "release_used"
          ? row.quantity
          : null,
      deletedBytes: row.terminal_kind === "release_used" ? row.quantity : null,
      state:
        row.state === "used"
          ? "committed"
          : row.state === "released"
            ? row.terminal_kind === "release_used"
              ? "deleted"
              : "released"
            : "held",
    };
  }
  async function captureLocked(
    tx: AppTx,
    scope: Scope,
    intent: PilotStorageVerified,
  ) {
    const row = await allocation(tx, scope, intent);
    if (!row) fail("Pilot storage hold missing");
    same(row, intent);
    if (intent.actualBytes !== row.quantity)
      fail("Verified bytes differ from held declaration");
    if (row.state === "used") {
      if (
        row.object_version !== intent.objectVersion ||
        row.checksum_sha256 !== intent.checksumSha256
      )
        fail("Capture replay changed sealed object identity");
      return;
    }
    if (row.state !== "held") fail("Released pilot upload cannot capture");
    const id = await effect(
      tx,
      scope,
      intent,
      row.id,
      "capture",
      "held",
      "used",
      row.current_storage_effect_id,
      row.row_version,
      null,
      intent,
    );
    await tx.execute(
      sql`update billing_pilot_allocation_generations set state='used',current_storage_effect_id=${id},row_version=row_version+1 where allocation_id=${row.id} and generation=1`,
    );
    await tx.execute(
      sql`update billing_pilot_reservation_lines set held=0,committed=requested,producer_version=1,evidence_revision=${id},result_hash=${intent.bindingHash},resource_id=${intent.mediaId},evidence_id=${id},version=version+1 where reservation_id=${row.reservation_id} and meter='storage.bytes'`,
    );
    await tx.execute(
      sql`update billing_pilot_reservations set state='captured',version=version+1,updated_at=clock_timestamp() where id=${row.reservation_id}`,
    );
    await usage(tx, scope, {
      kind: "capture_held",
      allocationId: row.id,
      lifecycleGeneration: "1",
      effectId: id,
      units: row.quantity,
      representedUnits: row.quantity,
    });
  }
  return {
    async hold(tx, context, locator) {
      const scope = await prefix(tx, locator.workspaceId, true, context);
      const intent = await evidence.lockIntent(tx, locator);
      validate(intent, locator, context);
      const prior = await allocation(tx, scope, intent);
      if (prior) {
        same(prior, intent);
        if (prior.state === "released")
          fail("Released pilot upload is terminal");
        await evidence.attachReservation(tx, intent, prior.reservation_id);
        return { id: prior.reservation_id };
      }
      if (
        intent.status !== "staging" ||
        !["reserve_pending", "reserved"].includes(intent.quotaState) ||
        !["initializing", "multipart_creating", "multipart_uploading"].includes(
          intent.uploadState,
        )
      )
        fail("Pilot storage admission requires staging upload intent");
      if (intent.reservationId || intent.quotaLedgerFamily === "pilot")
        fail("Pilot media has no exact reservation backing");
      const id = randomUUID(),
        allocationId = randomUUID(),
        key = `creative:upload:${intent.mediaId}`;
      const transition: PilotBaselineTransition = {
        kind: "admit",
        grantState: "active",
        mutationBindingReady: true,
        allocationId,
        lifecycleGeneration: "1",
        units: intent.declaredBytes,
      };
      applyPilotBaselineTransition({
        meter: "storage.bytes",
        limit: scope.meter_limit,
        totals: {
          state: "verified",
          used: scope.used,
          held: scope.held,
          knownUsedLowerBound: scope.used,
          knownHeldLowerBound: scope.held,
        },
        transition,
      });
      await tx.execute(
        sql`insert into billing_pilot_reservations(id,grant_id,workspace_id,producer,operation_id,job_or_resource_id,idempotency_key,intent_json,intent_hash,policy_hash) values(${id},${scope.grant_id},${intent.workspaceId},'creative',${intent.mediaId},${intent.mediaId},${key},${JSON.stringify({ actorId: intent.actorId, mediaId: intent.mediaId, bytes: intent.declaredBytes, bindingHash: intent.bindingHash })}::jsonb,${intent.bindingHash},${PILOT_POLICY_HASH})`,
      );
      await tx.execute(
        sql`insert into billing_pilot_reservation_lines(reservation_id,workspace_id,meter,requested,held) values(${id},${intent.workspaceId},'storage.bytes',${intent.declaredBytes},${intent.declaredBytes})`,
      );
      await tx.execute(
        sql`insert into billing_pilot_resource_allocations(id,workspace_id,grant_id,meter,producer,resource_kind,resource_id,current_generation,row_version) values(${allocationId},${intent.workspaceId},${scope.grant_id},'storage.bytes','creative','creative_media',${intent.mediaId},1,1)`,
      );
      await tx.execute(
        sql`insert into billing_pilot_allocation_generations(allocation_id,generation,workspace_id,grant_id,meter,backing,reservation_id,birth_operation_id,state,quantity,row_version) values(${allocationId},1,${intent.workspaceId},${scope.grant_id},'storage.bytes','pilot_reservation',${id},${intent.mediaId},'held',${intent.declaredBytes},1)`,
      );
      const effectId = await effect(
        tx,
        scope,
        intent,
        allocationId,
        "hold",
        null,
        "held",
        null,
        "1",
      );
      await tx.execute(
        sql`update billing_pilot_allocation_generations set current_storage_effect_id=${effectId},row_version=row_version+1 where allocation_id=${allocationId} and generation=1`,
      );
      await evidence.attachReservation(tx, intent, id);
      await usage(tx, scope, transition);
      return { id };
    },
    async captureRecovery(tx, capability, locator) {
      assertServiceCapability(capability, "creative.jobs.run");
      const scope = await prefix(tx, locator.workspaceId, true),
        intent = await evidence.lockVerified(tx, locator);
      validate(intent, locator);
      await requireServiceWorkspaceInTransaction(
        tx,
        capability,
        { workspaceId: locator.workspaceId, initiatorUserId: intent.actorId },
        "member",
      );
      await evidence.fenceCaptureRecovery(tx, capability, locator);
      await captureLocked(tx, scope, intent);
      await evidence.fenceCaptureRecovery(tx, capability, locator);
    },
    async capture(tx, context, locator) {
      const scope = await prefix(tx, locator.workspaceId, true, context),
        intent = await evidence.lockVerified(tx, locator);
      validate(intent, locator, context);
      await captureLocked(tx, scope, intent);
    },
    async lookup(tx, context, locator) {
      const scope = await prefix(tx, locator.workspaceId, false, context),
        intent = await evidence.lockIntent(tx, locator);
      validate(intent, locator, context);
      const row = await allocation(tx, scope, intent);
      if (!row) return null;
      same(row, intent);
      return view(intent, row);
    },
    async lookupRecovery(tx, capability, locator) {
      assertServiceCapability(capability, "creative.jobs.run");
      const scope = await prefix(tx, locator.workspaceId, false),
        intent = await evidence.lockIntent(tx, locator);
      validate(intent, locator);
      const row = await allocation(tx, scope, intent);
      if (!row) return null;
      same(row, intent);
      return view(intent, row);
    },
    async reconcileDeleted(tx, capability, locator) {
      assertServiceCapability(capability, "creative.jobs.run");
      const scope = await prefix(tx, locator.workspaceId, false),
        intent = await evidence.lockDeleted(tx, locator, capability);
      validate(intent, locator);
      const row = await allocation(tx, scope, intent);
      if (!row) fail("Pilot storage cleanup backing missing");
      same(row, intent);
      if (row.state === "released") {
        if (row.source_effect_id !== locator.effectId)
          fail("Deleted reservation replay changed its durable receipt");
        await evidence.auditAndFenceDeleted(tx, intent, capability);
        return;
      }
      const kind = row.state === "used" ? "release_used" : "release_held";
      const id = await effect(
        tx,
        scope,
        intent,
        row.id,
        kind,
        row.state,
        "released",
        row.current_storage_effect_id,
        row.row_version,
        locator.effectId,
      );
      await tx.execute(
        sql`update billing_pilot_allocation_generations set state='released',current_storage_effect_id=${id},row_version=row_version+1 where allocation_id=${row.id} and generation=1`,
      );
      if (kind === "release_held") {
        await tx.execute(
          sql`update billing_pilot_reservation_lines set held=0,released=requested,producer_version=1,evidence_revision=${id},result_hash=${intent.bindingHash},resource_id=${intent.mediaId},evidence_id=${id},version=version+1 where reservation_id=${row.reservation_id} and meter='storage.bytes'`,
        );
        await tx.execute(
          sql`update billing_pilot_reservations set state='released',version=version+1,updated_at=clock_timestamp() where id=${row.reservation_id}`,
        );
      }
      await usage(tx, scope, {
        kind,
        allocationId: row.id,
        lifecycleGeneration: "1",
        effectId: id,
        units: row.quantity,
        representedUnits: row.quantity,
      });
      await evidence.auditAndFenceDeleted(tx, intent, capability);
    },
  };
}
