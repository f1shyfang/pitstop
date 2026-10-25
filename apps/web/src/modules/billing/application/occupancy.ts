import { sql } from "drizzle-orm";
import type { WorkspaceContext } from "../domain/contracts";
import { BillingError } from "../domain/contracts";
import type {
  BillingAuthorizationPort,
  BillingDatabase,
  BillingTransaction,
} from "./credit-ledger";

type Meter = "storage_bytes" | "static_creations" | "video_creations";
type Domain = "brand" | "creative" | "provisioning" | "publishing";
type ResourceCommand = {
  domain: Domain;
  resourceId: string;
  meter: Meter;
  units: bigint;
};
type ResourceEvidence = {
  domain: Domain;
  resourceId: string;
  meter: Meter;
  workspaceId: string;
  evidenceId: string;
  authority: string;
  action: "created" | "deleted";
  measuredUnits?: bigint;
};
type ResourceAuthorization = BillingAuthorizationPort & {
  resolveMeterCap(
    tx: BillingTransaction,
    context: WorkspaceContext,
    meter: Meter,
  ): Promise<bigint | null>;
  authorizeResourceEvidence(
    tx: BillingTransaction,
    evidence: ResourceEvidence,
  ): Promise<{
    accountId: string;
    linkId: string;
    workspaceId: string;
    context: WorkspaceContext;
  }>;
};
function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}

/** Persistent count/storage occupancy. Period renewals never reset these rows. */
export function createResourceOccupancy(
  db: BillingDatabase,
  auth: ResourceAuthorization,
) {
  async function reserve(context: WorkspaceContext, input: ResourceCommand) {
    if (
      !/^[a-zA-Z0-9:_-]{1,128}$/.test(input.resourceId) ||
      input.units <= BigInt(0) ||
      input.units > BigInt("9000000000000000")
    )
      throw new BillingError(
        "INVALID_INPUT",
        "Resource reservation is invalid",
      );
    return db.transaction(async (tx) => {
      const scope = await auth.lockAuthorizedBillingScope(tx, context);
      await auth.authorizeOperation(tx, context, scope.accountId);
      const cap = await auth.resolveMeterCap(tx, context, input.meter);
      if (cap === null)
        throw new BillingError(
          "CONFIGURATION_UNAVAILABLE",
          "Approved resource cap is unavailable",
          true,
        );
      await tx.execute(
        sql`insert into billing_occupancy(workspace_id,account_id,meter,used,reserved) values(${context.workspaceId},${scope.accountId},${input.meter},0,0) on conflict(workspace_id,meter) do nothing`,
      );
      const occupancy = rows<{
        account_id: string | null;
        used: string;
        reserved: string;
      }>(
        await tx.execute(
          sql`select account_id,used::text,reserved::text from billing_occupancy where workspace_id=${context.workspaceId} and meter=${input.meter} for update`,
        ),
      )[0];
      if (!occupancy || occupancy.account_id !== scope.accountId)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Workspace funding occupancy requires an explicit link transfer",
          true,
        );
      const existing = rows<{
        id: string;
        workspace_id: string;
        account_id: string;
        units: string;
        state: string;
      }>(
        await tx.execute(
          sql`select id,workspace_id,account_id,units::text,state from billing_resource_allocations where domain=${input.domain} and resource_id=${input.resourceId} and meter=${input.meter} for update`,
        ),
      )[0];
      if (existing) {
        if (
          existing.workspace_id !== context.workspaceId ||
          existing.account_id !== scope.accountId ||
          existing.units !== input.units.toString()
        )
          throw new BillingError(
            "IDEMPOTENCY_CONFLICT",
            "Resource allocation is already bound to another scope or size",
          );
        if (existing.state === "pending" || existing.state === "live")
          return {
            allocationId: existing.id,
            state: existing.state,
            replay: true,
          };
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Deleted or quarantined resource allocations cannot be recreated",
        );
      }
      const occupied = BigInt(occupancy.used) + BigInt(occupancy.reserved);
      if (occupied + input.units > cap)
        throw new BillingError(
          "ENTITLEMENT_DENIED",
          "Workspace resource cap would be exceeded",
        );
      await tx.execute(
        sql`update billing_occupancy set reserved=reserved+${input.units.toString()},version=version+1 where workspace_id=${context.workspaceId} and meter=${input.meter}`,
      );
      const allocation = rows<{ id: string }>(
        await tx.execute(sql`
        insert into billing_resource_allocations(domain,resource_id,workspace_id,account_id,funding_link_id,meter,state,units)
        values(${input.domain},${input.resourceId},${context.workspaceId},${scope.accountId},${scope.linkId},${input.meter},'pending',${input.units.toString()}) returning id`),
      )[0];
      return { allocationId: allocation.id, state: "pending", replay: false };
    });
  }

  async function reconcile(evidence: ResourceEvidence) {
    if (
      !evidence.authority ||
      !evidence.evidenceId ||
      !/^[a-zA-Z0-9:_-]{1,128}$/.test(evidence.resourceId)
    )
      throw new BillingError("INVALID_INPUT", "Resource evidence is invalid");
    return db.transaction(async (tx) => {
      const scope = await auth.authorizeResourceEvidence(tx, evidence);
      await tx.execute(
        sql`insert into billing_occupancy(workspace_id,account_id,meter,used,reserved) values(${scope.workspaceId},${scope.accountId},${evidence.meter},0,0) on conflict(workspace_id,meter) do nothing`,
      );
      const occupancy = rows<{
        account_id: string | null;
        used: string;
        reserved: string;
      }>(
        await tx.execute(
          sql`select account_id,used::text,reserved::text from billing_occupancy where workspace_id=${scope.workspaceId} and meter=${evidence.meter} for update`,
        ),
      )[0];
      if (!occupancy || occupancy.account_id !== scope.accountId)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Original workspace funding bridge must be resolved first",
          true,
        );
      const existing = rows<{
        id: string;
        workspace_id: string;
        account_id: string;
        state: string;
        units: string;
        version: number;
      }>(
        await tx.execute(
          sql`select id,workspace_id,account_id,state,units::text,version from billing_resource_allocations where domain=${evidence.domain} and resource_id=${evidence.resourceId} and meter=${evidence.meter} for update`,
        ),
      )[0];
      if (
        existing &&
        (existing.workspace_id !== scope.workspaceId ||
          existing.account_id !== scope.accountId)
      )
        throw new BillingError(
          "FORBIDDEN",
          "Resource evidence is outside its original workspace funding scope",
        );
      if (!existing && evidence.action === "deleted") {
        const tombstone = rows<{ id: string }>(
          await tx.execute(
            sql`insert into billing_resource_allocations(domain,resource_id,workspace_id,account_id,funding_link_id,meter,state,units) values(${evidence.domain},${evidence.resourceId},${scope.workspaceId},${scope.accountId},${scope.linkId},${evidence.meter},'deleted',0) on conflict(domain,resource_id,meter) do nothing returning id`,
          ),
        )[0];
        return {
          allocationId: tombstone?.id ?? null,
          state: "deleted",
          replay: Boolean(!tombstone),
        };
      }
      if (!existing)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Creation evidence has no reservation",
          true,
        );
      if (existing.state === "deleted" && evidence.action === "created") {
        await tx.execute(
          sql`update billing_resource_allocations set state='quarantined',version=version+1,updated_at=now() where id=${existing.id}`,
        );
        return {
          allocationId: existing.id,
          state: "quarantined",
          replay: false,
        };
      }
      if (existing.state === "live" && evidence.action === "created")
        return { allocationId: existing.id, state: "live", replay: true };
      if (existing.state === "deleted" && evidence.action === "deleted")
        return { allocationId: existing.id, state: "deleted", replay: true };
      const units = BigInt(existing.units);
      if (evidence.action === "created" && existing.state === "pending") {
        const measured = evidence.measuredUnits ?? units;
        if (measured < BigInt(0))
          throw new BillingError(
            "INVALID_INPUT",
            "Measured resource size is invalid",
          );
        const delta = measured - units;
        if (delta > BigInt(0)) {
          const cap = await auth.resolveMeterCap(
            tx,
            scope.context,
            evidence.meter,
          );
          if (
            cap === null ||
            BigInt(occupancy.used) + BigInt(occupancy.reserved) + delta > cap
          ) {
            await tx.execute(
              sql`update billing_resource_allocations set state='quarantined',version=version+1,updated_at=now() where id=${existing.id}`,
            );
            return {
              allocationId: existing.id,
              state: "quarantined",
              replay: false,
            };
          }
          await tx.execute(
            sql`update billing_occupancy set reserved=reserved+${delta.toString()} where workspace_id=${scope.workspaceId} and meter=${evidence.meter}`,
          );
        }
        const held = measured > units ? measured : units;
        await tx.execute(
          sql`update billing_occupancy set reserved=reserved-${held.toString()},used=used+${measured.toString()},version=version+1 where workspace_id=${scope.workspaceId} and meter=${evidence.meter}`,
        );
        await tx.execute(
          sql`update billing_resource_allocations set state='live',units=${measured.toString()},version=version+1,updated_at=now() where id=${existing.id} and version=${existing.version}`,
        );
        return { allocationId: existing.id, state: "live", replay: false };
      }
      if (
        evidence.action === "deleted" &&
        (existing.state === "pending" || existing.state === "live")
      ) {
        const field = existing.state === "pending" ? "reserved" : "used";
        await tx.execute(
          sql`update billing_occupancy set ${sql.raw(field)}=${sql.raw(field)}-${units.toString()},version=version+1 where workspace_id=${scope.workspaceId} and meter=${evidence.meter}`,
        );
        await tx.execute(
          sql`update billing_resource_allocations set state='deleted',units=0,version=version+1,updated_at=now() where id=${existing.id} and version=${existing.version}`,
        );
        return { allocationId: existing.id, state: "deleted", replay: false };
      }
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Resource transition requires reconciliation",
        true,
      );
    });
  }
  return { reserve, reconcile };
}
