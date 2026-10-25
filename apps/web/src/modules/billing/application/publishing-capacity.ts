import { sql } from "drizzle-orm";
import type { WorkspaceContext } from "../domain/contracts";
import { BillingError } from "../domain/contracts";
import type {
  BillingAuthorizationPort,
  BillingTransaction,
} from "./credit-ledger";

const METER = "social_connections" as const;
const DOMAIN = "publishing" as const;
const MAX_UNITS = BigInt("9000000000000000");
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type Snapshot = {
  features?: Record<string, unknown>;
  caps?: Record<string, unknown>;
};

export type PublishingCapacityDecision = {
  decision: "allowed";
  capability: "publishing.publish";
  meter: typeof METER;
  cap: string;
  used: string;
};

export type SocialConnectionEvidence = {
  connectionId: string;
  workspaceId: string;
  evidenceId: string;
  authority: string;
};

/**
 * The publisher must validate evidence against its persisted connection and operation state.
 * It returns original funding scope only after verifying the exact connection, workspace,
 * evidence and action. Unknown provider outcomes must not be submitted as definite failure.
 */
export type PublishingCapacityAuthorization = BillingAuthorizationPort & {
  authorizeSocialConnectionEvidence(
    tx: BillingTransaction,
    input: SocialConnectionEvidence & {
      action: "attached" | "definite_failure" | "deleted";
    },
  ): Promise<{
    accountId: string;
    workspaceId: string;
    context: WorkspaceContext;
  }>;
};

function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}

function validateConnectionKey(connectionId: string, reservationKey: string) {
  if (
    !UUID.test(connectionId) ||
    !UUID.test(reservationKey) ||
    connectionId.toLowerCase() !== reservationKey.toLowerCase()
  )
    throw new BillingError(
      "INVALID_INPUT",
      "The stable connection UUID must also be its reservation key",
    );
}

/**
 * Transaction-aware publishing entitlement and connection capacity operations.
 * Every method uses the caller's Identity/Billing transaction and never opens a nested one.
 * Organic post publication is not a priced catalog action and never touches credit ledgers.
 */
export function createPublishingCapacity(
  auth: PublishingCapacityAuthorization,
) {
  async function policyInTransaction(
    tx: BillingTransaction,
    context: WorkspaceContext,
  ) {
    const scope = await auth.lockAuthorizedBillingScope(tx, context);
    await auth.authorizeOperation(tx, context, scope.accountId);

    const account = rows<{ financial_hold: boolean }>(
      await tx.execute(
        sql`select financial_hold from billing_accounts where id=${scope.accountId} for update`,
      ),
    )[0];
    if (!account)
      throw new BillingError("FORBIDDEN", "Billing account is unavailable");
    if (account.financial_hold)
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Billing account is on financial hold",
        true,
      );

    const subscription = rows<{
      status: string;
      paid_period_start: Date | string | null;
      paid_period_end: Date | string | null;
      snapshot: Snapshot;
      approved_by: string | null;
      approved_at: Date | string | null;
      enabled_at: Date | string | null;
    }>(
      await tx.execute(sql`
        select s.status,s.paid_period_start,s.paid_period_end,c.snapshot,
          c.approved_by,c.approved_at,c.enabled_at
        from billing_subscriptions s
        join billing_catalog_versions c on c.version=s.catalog_version
        where s.account_id=${scope.accountId}
        order by s.updated_at desc limit 1 for update of s,c`),
    )[0];

    const now = Date.now();
    if (
      !subscription ||
      !subscription.paid_period_start ||
      !subscription.paid_period_end ||
      !subscription.approved_by ||
      !subscription.approved_at ||
      !subscription.enabled_at ||
      new Date(subscription.paid_period_start).getTime() > now ||
      new Date(subscription.paid_period_end).getTime() <= now ||
      new Date(subscription.enabled_at).getTime() > now ||
      !["active", "cancel_at_end"].includes(subscription.status)
    )
      throw new BillingError(
        "ENTITLEMENT_DENIED",
        "A verified paid publishing entitlement is required",
      );

    const enabled = subscription.snapshot.features?.publishing;
    const rawCap = subscription.snapshot.caps?.social_connections;
    if (
      typeof enabled !== "boolean" ||
      typeof rawCap !== "number" ||
      !Number.isSafeInteger(rawCap) ||
      rawCap < 0
    )
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Approved publishing entitlement or social connection cap is unavailable",
        true,
      );
    if (!enabled)
      throw new BillingError(
        "ENTITLEMENT_DENIED",
        "Publishing is not included in the approved plan",
      );

    return { scope, cap: BigInt(rawCap) };
  }

  async function readOccupancy(
    tx: BillingTransaction,
    context: WorkspaceContext,
    accountId: string,
  ) {
    await tx.execute(sql`
      insert into billing_occupancy(workspace_id,account_id,meter,used,reserved)
      values(${context.workspaceId},${accountId},${METER},0,0)
      on conflict(workspace_id,meter) do nothing`);
    const occupancy = rows<{
      account_id: string | null;
      used: string;
      reserved: string;
    }>(
      await tx.execute(sql`
        select account_id,used::text,reserved::text from billing_occupancy
        where workspace_id=${context.workspaceId} and meter=${METER} for update`),
    )[0];
    if (!occupancy || occupancy.account_id !== accountId)
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Workspace connection occupancy needs an explicit funding-link reconciliation",
        true,
      );
    return occupancy;
  }

  async function requirePublishingEntitlementInTransaction(
    tx: BillingTransaction,
    context: WorkspaceContext,
  ): Promise<PublishingCapacityDecision> {
    const { scope, cap } = await policyInTransaction(tx, context);
    const occupancy = await readOccupancy(tx, context, scope.accountId);
    return {
      decision: "allowed",
      capability: "publishing.publish",
      meter: METER,
      cap: cap.toString(),
      used: (BigInt(occupancy.used) + BigInt(occupancy.reserved)).toString(),
    };
  }

  async function reserveSocialConnectionInTransaction(
    tx: BillingTransaction,
    context: WorkspaceContext,
    input: { connectionId: string; reservationKey: string },
  ) {
    validateConnectionKey(input.connectionId, input.reservationKey);
    const { scope, cap } = await policyInTransaction(tx, context);
    const occupancy = await readOccupancy(tx, context, scope.accountId);
    const existing = rows<{
      id: string;
      workspace_id: string;
      account_id: string;
      units: string;
      state: string;
    }>(
      await tx.execute(sql`
        select id,workspace_id,account_id,units::text,state
        from billing_resource_allocations
        where domain=${DOMAIN} and resource_id=${input.connectionId} and meter=${METER}
        for update`),
    )[0];
    if (existing) {
      if (
        existing.workspace_id !== context.workspaceId ||
        existing.account_id !== scope.accountId ||
        existing.units !== "1"
      )
        throw new BillingError(
          "IDEMPOTENCY_CONFLICT",
          "Connection reservation is already bound to another funding scope",
        );
      if (existing.state === "pending" || existing.state === "live")
        return {
          allocationId: existing.id,
          connectionId: input.connectionId,
          state: existing.state,
          replay: true,
        };
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "A resolved connection reservation cannot be reused",
        true,
      );
    }

    const occupied = BigInt(occupancy.used) + BigInt(occupancy.reserved);
    if (occupied + BigInt(1) > cap)
      throw new BillingError(
        "ENTITLEMENT_DENIED",
        "The approved social connection cap would be exceeded",
      );

    await tx.execute(sql`
      update billing_occupancy set reserved=reserved+1,version=version+1
      where workspace_id=${context.workspaceId} and meter=${METER}`);
    const allocation = rows<{ id: string }>(
      await tx.execute(sql`
        insert into billing_resource_allocations
          (domain,resource_id,workspace_id,account_id,funding_link_id,meter,state,units)
        values(${DOMAIN},${input.connectionId},${context.workspaceId},${scope.accountId},
          ${scope.linkId},${METER},'pending',1)
        returning id`),
    )[0];
    return {
      allocationId: allocation.id,
      connectionId: input.connectionId,
      state: "pending" as const,
      replay: false,
    };
  }

  async function reconcileSocialConnectionInTransaction(
    tx: BillingTransaction,
    evidence: SocialConnectionEvidence & {
      action: "attached" | "definite_failure" | "deleted";
    },
  ) {
    validateConnectionKey(evidence.connectionId, evidence.connectionId);
    if (!evidence.evidenceId || !evidence.authority)
      throw new BillingError("INVALID_INPUT", "Connection evidence is invalid");
    const original = await auth.authorizeSocialConnectionEvidence(tx, evidence);
    if (original.workspaceId !== evidence.workspaceId)
      throw new BillingError(
        "FORBIDDEN",
        "Connection evidence does not match its original workspace",
      );
    const occupancy = await readOccupancy(
      tx,
      { ...original.context, workspaceId: original.workspaceId },
      original.accountId,
    );
    const allocation = rows<{
      id: string;
      workspace_id: string;
      account_id: string;
      state: string;
      units: string;
      version: number;
    }>(
      await tx.execute(sql`
        select id,workspace_id,account_id,state,units::text,version
        from billing_resource_allocations
        where domain=${DOMAIN} and resource_id=${evidence.connectionId} and meter=${METER}
        for update`),
    )[0];
    if (
      !allocation ||
      allocation.workspace_id !== original.workspaceId ||
      allocation.account_id !== original.accountId
    )
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Verified connection evidence has no matching original reservation",
        true,
      );

    const expectedState =
      evidence.action === "attached"
        ? "live"
        : evidence.action === "deleted"
          ? "deleted"
          : "deleted";
    if (allocation.state === expectedState)
      return {
        allocationId: allocation.id,
        state: allocation.state,
        replay: true,
      };
    if (allocation.state !== "pending" && allocation.state !== "live")
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Connection allocation state needs explicit reconciliation",
        true,
      );

    if (evidence.action === "attached") {
      if (allocation.state === "live")
        return { allocationId: allocation.id, state: "live", replay: true };
      await tx.execute(sql`
        update billing_occupancy set reserved=reserved-1,used=used+1,version=version+1
        where workspace_id=${original.workspaceId} and meter=${METER}`);
      await tx.execute(sql`
        update billing_resource_allocations
        set state='live',version=version+1,updated_at=now()
        where id=${allocation.id} and version=${allocation.version}`);
      return { allocationId: allocation.id, state: "live", replay: false };
    }

    if (evidence.action === "definite_failure") {
      if (allocation.state === "live")
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "A live connection cannot be released as a creation failure",
          true,
        );
      await tx.execute(sql`
        update billing_occupancy set reserved=reserved-1,version=version+1
        where workspace_id=${original.workspaceId} and meter=${METER}`);
    } else if (allocation.state === "live") {
      await tx.execute(sql`
        update billing_occupancy set used=used-1,version=version+1
        where workspace_id=${original.workspaceId} and meter=${METER}`);
    } else {
      await tx.execute(sql`
        update billing_occupancy set reserved=reserved-1,version=version+1
        where workspace_id=${original.workspaceId} and meter=${METER}`);
    }
    await tx.execute(sql`
      update billing_resource_allocations
      set state='deleted',version=version+1,updated_at=now()
      where id=${allocation.id} and version=${allocation.version}`);
    return { allocationId: allocation.id, state: "deleted", replay: false };
  }

  return {
    requirePublishingEntitlementInTransaction,
    reserveSocialConnectionInTransaction,
    confirmSocialConnectionInTransaction: (
      tx: BillingTransaction,
      evidence: SocialConnectionEvidence,
    ) =>
      reconcileSocialConnectionInTransaction(tx, {
        ...evidence,
        action: "attached",
      }),
    definitiveSocialConnectionFailureInTransaction: (
      tx: BillingTransaction,
      evidence: SocialConnectionEvidence,
    ) =>
      reconcileSocialConnectionInTransaction(tx, {
        ...evidence,
        action: "definite_failure",
      }),
    releaseSocialConnectionInTransaction: (
      tx: BillingTransaction,
      evidence: SocialConnectionEvidence,
    ) =>
      reconcileSocialConnectionInTransaction(tx, {
        ...evidence,
        action: "deleted",
      }),
  };
}
