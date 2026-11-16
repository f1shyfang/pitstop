import { sql } from "drizzle-orm";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import type { WorkspaceContext } from "../domain/contracts";
import { BillingError } from "../domain/contracts";
import type {
  BillingAuthorizationPort,
  BillingTransaction,
} from "./credit-ledger";

const METER = "social_connections" as const;
const DOMAIN = "publishing" as const;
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
  operationId: string;
  initiatorUserId: string;
  connectionId: string;
  workspaceId: string;
  providerRequestId: string;
  leaseToken: string;
  fenceVersion: number;
  serviceCapability: ServiceCapability;
  evidenceId: string;
  authority: string;
};

/** Current-owner OAuth completion, independent of the worker-only terminal capability. */
export type OwnerSocialConnectionEvidence = {
  operationId: string;
  oauthOperationId: string;
  workspaceId: string;
  initiatorUserId: string;
  connectionId: string;
  reservationId: string;
  provider: string;
  providerResultId: string;
  connectionVersion: number;
};
export type VerifiedOwnerSocialConnection = OwnerSocialConnectionEvidence & {
  accountId: string;
  action: "attached" | "definite_failure" | "deleted";
  auditId: string;
  /** Present only when the owner transition actually queued durable follow-up work. */
  outboxId?: string | null;
};

/**
 * The publisher must validate evidence against its persisted connection and operation state.
 * It verifies the live Publishing service purpose, persisted operation/workspace/provider
 * binding, active lease/fence and exact terminal evidence, then returns the original allocation
 * proof. It does not re-check current membership for already-submitted terminal work.
 */
export type PublishingCapacityAuthorization = Pick<
  BillingAuthorizationPort,
  "lockAuthorizedBillingScope" | "authorizeOperation"
> & {
  verifyAndAuditTerminalSocialConnection(
    tx: BillingTransaction,
    input: SocialConnectionEvidence & {
      action: "attached" | "definite_failure" | "deleted";
    },
  ): Promise<{
    operationId: string;
    accountId: string;
    workspaceId: string;
    initiatorUserId: string;
    connectionId: string;
    providerRequestId: string;
    leaseToken: string;
    fenceVersion: number;
    evidenceId: string;
    authority: string;
    action: "attached" | "definite_failure" | "deleted";
    auditId: string;
  }>;
  /** Reads/locks persisted OAuth and connection state and writes its audit/outbox on this tx. */
  verifyAndAuditOwnerSocialConnection?(
    tx: BillingTransaction,
    context: WorkspaceContext,
    input: OwnerSocialConnectionEvidence & {
      action: "attached" | "definite_failure" | "deleted";
    },
  ): Promise<VerifiedOwnerSocialConnection>;
};

function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}

function canonicalConnectionKey(connectionId: string, reservationKey: string) {
  if (
    !UUID.test(connectionId) ||
    !UUID.test(reservationKey) ||
    connectionId.toLowerCase() !== reservationKey.toLowerCase()
  )
    throw new BillingError(
      "INVALID_INPUT",
      "The stable connection UUID must also be its reservation key",
    );
  return connectionId.toLowerCase();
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
      !subscription?.paid_period_start ||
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
    workspaceId: string,
    accountId: string,
  ) {
    await tx.execute(sql`
      insert into billing_occupancy(workspace_id,account_id,meter,used,reserved)
      values(${workspaceId},${accountId},${METER},0,0)
      on conflict(workspace_id,meter) do nothing`);
    const occupancy = rows<{
      account_id: string | null;
      used: string;
      reserved: string;
    }>(
      await tx.execute(sql`
        select account_id,used::text,reserved::text from billing_occupancy
        where workspace_id=${workspaceId} and meter=${METER} for update`),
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
    const occupancy = await readOccupancy(
      tx,
      context.workspaceId,
      scope.accountId,
    );
    const used = BigInt(occupancy.used) + BigInt(occupancy.reserved);
    if (used > cap)
      throw new BillingError(
        "ENTITLEMENT_DENIED",
        "Existing social connection usage exceeds the approved plan cap",
      );
    return {
      decision: "allowed",
      capability: "publishing.publish",
      meter: METER,
      cap: cap.toString(),
      used: used.toString(),
    };
  }

  async function reserveSocialConnectionInTransaction(
    tx: BillingTransaction,
    context: WorkspaceContext,
    input: { connectionId: string; reservationKey: string },
  ) {
    const connectionId = canonicalConnectionKey(
      input.connectionId,
      input.reservationKey,
    );
    const { scope, cap } = await policyInTransaction(tx, context);
    const occupancy = await readOccupancy(
      tx,
      context.workspaceId,
      scope.accountId,
    );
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
        where domain=${DOMAIN} and resource_id=${connectionId} and meter=${METER}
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
          connectionId,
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
        values(${DOMAIN},${connectionId},${context.workspaceId},${scope.accountId},
          ${scope.linkId},${METER},'pending',1)
        returning id`),
    )[0];
    return {
      allocationId: allocation.id,
      connectionId,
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
    const connectionId = canonicalConnectionKey(
      evidence.connectionId,
      evidence.connectionId,
    );
    if (
      !evidence.evidenceId ||
      !evidence.authority ||
      !UUID.test(evidence.workspaceId) ||
      !UUID.test(evidence.operationId) ||
      !UUID.test(evidence.initiatorUserId) ||
      !evidence.providerRequestId ||
      !evidence.leaseToken ||
      !Number.isSafeInteger(evidence.fenceVersion) ||
      evidence.fenceVersion < 1
    )
      throw new BillingError("INVALID_INPUT", "Connection evidence is invalid");
    try {
      assertServiceCapability(
        evidence.serviceCapability,
        "publishing.jobs.run",
      );
    } catch {
      throw new BillingError(
        "FORBIDDEN",
        "A live Publishing terminal service capability is required",
      );
    }
    const verified = await auth.verifyAndAuditTerminalSocialConnection(tx, {
      ...evidence,
      connectionId,
    });
    if (
      !verified.auditId ||
      verified.operationId !== evidence.operationId ||
      verified.workspaceId !== evidence.workspaceId ||
      verified.initiatorUserId !== evidence.initiatorUserId ||
      verified.connectionId !== connectionId ||
      verified.providerRequestId !== evidence.providerRequestId ||
      verified.leaseToken !== evidence.leaseToken ||
      verified.fenceVersion !== evidence.fenceVersion ||
      verified.evidenceId !== evidence.evidenceId ||
      verified.authority !== evidence.authority ||
      verified.action !== evidence.action
    )
      throw new BillingError(
        "FORBIDDEN",
        "Connection evidence does not match its original operation and funding scope",
      );
    await readOccupancy(tx, verified.workspaceId, verified.accountId);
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
        where domain=${DOMAIN} and resource_id=${connectionId} and meter=${METER}
        for update`),
    )[0];
    if (
      !allocation ||
      allocation.workspace_id !== verified.workspaceId ||
      allocation.account_id !== verified.accountId ||
      allocation.units !== "1"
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
          : "failed";
    if (allocation.state === expectedState) return;
    if (allocation.state !== "pending" && allocation.state !== "live")
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Connection allocation state needs explicit reconciliation",
        true,
      );

    if (evidence.action === "attached") {
      if (allocation.state === "live") return;
      await tx.execute(sql`
        update billing_occupancy set reserved=reserved-1,used=used+1,version=version+1
        where workspace_id=${verified.workspaceId} and meter=${METER}`);
      await tx.execute(sql`
        update billing_resource_allocations
        set state='live',version=version+1,updated_at=now()
        where id=${allocation.id} and version=${allocation.version}`);
      return;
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
        where workspace_id=${verified.workspaceId} and meter=${METER}`);
    } else if (allocation.state === "live") {
      await tx.execute(sql`
        update billing_occupancy set used=used-1,version=version+1
        where workspace_id=${verified.workspaceId} and meter=${METER}`);
    } else {
      await tx.execute(sql`
        update billing_occupancy set reserved=reserved-1,version=version+1
        where workspace_id=${verified.workspaceId} and meter=${METER}`);
    }
    await tx.execute(sql`
      update billing_resource_allocations
      set state=${evidence.action === "definite_failure" ? "failed" : "deleted"},
        version=version+1,updated_at=now()
      where id=${allocation.id} and version=${allocation.version}`);
  }

  async function reconcileOwnerSocialConnectionInTransaction(
    tx: BillingTransaction,
    context: WorkspaceContext,
    evidence: OwnerSocialConnectionEvidence & {
      action: "attached" | "definite_failure" | "deleted";
    },
  ) {
    if (
      context.role !== "owner" ||
      context.workspaceId !== evidence.workspaceId ||
      context.actorId !== evidence.initiatorUserId
    )
      throw new BillingError(
        "FORBIDDEN",
        "Current workspace owner authority is required",
      );
    const scope = await auth.lockAuthorizedBillingScope(tx, context);
    await auth.authorizeOperation(tx, context, scope.accountId);
    if (!auth.verifyAndAuditOwnerSocialConnection)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Publishing OAuth verification is not configured",
        true,
      );
    const verified = await auth.verifyAndAuditOwnerSocialConnection(
      tx,
      context,
      evidence,
    );
    if (
      !verified.auditId ||
      (verified.outboxId !== undefined &&
        verified.outboxId !== null &&
        !verified.outboxId) ||
      verified.operationId !== evidence.operationId ||
      verified.oauthOperationId !== evidence.oauthOperationId ||
      verified.workspaceId !== evidence.workspaceId ||
      verified.initiatorUserId !== evidence.initiatorUserId ||
      verified.connectionId !== evidence.connectionId ||
      verified.reservationId !== evidence.reservationId ||
      verified.provider !== evidence.provider ||
      verified.providerResultId !== evidence.providerResultId ||
      verified.connectionVersion !== evidence.connectionVersion ||
      verified.action !== evidence.action ||
      verified.accountId !== scope.accountId
    )
      throw new BillingError(
        "FORBIDDEN",
        "OAuth result does not match its persisted operation and owner scope",
      );
    const connectionId = canonicalConnectionKey(
      evidence.connectionId,
      evidence.connectionId,
    );
    await readOccupancy(tx, verified.workspaceId, verified.accountId);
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
      where id=${verified.reservationId} and domain=${DOMAIN}
        and resource_id=${connectionId} and meter=${METER} for update`),
    )[0];
    if (
      !allocation ||
      allocation.workspace_id !== verified.workspaceId ||
      allocation.account_id !== verified.accountId ||
      allocation.units !== "1"
    )
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "OAuth result has no matching connection reservation",
        true,
      );
    const target =
      evidence.action === "attached"
        ? "live"
        : evidence.action === "deleted"
          ? "deleted"
          : "failed";
    if (allocation.state === target) return;
    if (allocation.state !== "pending" && allocation.state !== "live")
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Connection allocation needs explicit reconciliation",
        true,
      );
    if (evidence.action === "attached") {
      if (allocation.state === "pending") {
        await tx.execute(
          sql`update billing_occupancy set reserved=reserved-1,used=used+1,version=version+1 where workspace_id=${verified.workspaceId} and meter=${METER}`,
        );
        await tx.execute(
          sql`update billing_resource_allocations set state='live',version=version+1,updated_at=now() where id=${allocation.id} and version=${allocation.version}`,
        );
      }
      return;
    }
    if (evidence.action === "definite_failure" && allocation.state === "live")
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "A live connection cannot be released as a creation failure",
        true,
      );
    await tx.execute(
      evidence.action === "deleted" && allocation.state === "live"
        ? sql`update billing_occupancy set used=used-1,version=version+1 where workspace_id=${verified.workspaceId} and meter=${METER}`
        : sql`update billing_occupancy set reserved=reserved-1,version=version+1 where workspace_id=${verified.workspaceId} and meter=${METER}`,
    );
    await tx.execute(
      sql`update billing_resource_allocations set state=${target},version=version+1,updated_at=now() where id=${allocation.id} and version=${allocation.version}`,
    );
  }

  return {
    requirePublishingEntitlementInTransaction,
    reserveSocialConnectionInTransaction,
    confirmSocialConnectionInTransaction: (
      tx: BillingTransaction,
      evidence: SocialConnectionEvidence,
    ): Promise<void> =>
      reconcileSocialConnectionInTransaction(tx, {
        ...evidence,
        action: "attached",
      }),
    definitiveSocialConnectionFailureInTransaction: (
      tx: BillingTransaction,
      evidence: SocialConnectionEvidence,
    ): Promise<void> =>
      reconcileSocialConnectionInTransaction(tx, {
        ...evidence,
        action: "definite_failure",
      }),
    releaseSocialConnectionInTransaction: (
      tx: BillingTransaction,
      evidence: SocialConnectionEvidence,
    ): Promise<void> =>
      reconcileSocialConnectionInTransaction(tx, {
        ...evidence,
        action: "deleted",
      }),
    confirmOwnerSocialConnectionInTransaction: (
      tx: BillingTransaction,
      context: WorkspaceContext,
      evidence: OwnerSocialConnectionEvidence,
    ) =>
      reconcileOwnerSocialConnectionInTransaction(tx, context, {
        ...evidence,
        action: "attached",
      }),
    failOwnerSocialConnectionInTransaction: (
      tx: BillingTransaction,
      context: WorkspaceContext,
      evidence: OwnerSocialConnectionEvidence,
    ) =>
      reconcileOwnerSocialConnectionInTransaction(tx, context, {
        ...evidence,
        action: "definite_failure",
      }),
    releaseOwnerSocialConnectionInTransaction: (
      tx: BillingTransaction,
      context: WorkspaceContext,
      evidence: OwnerSocialConnectionEvidence,
    ) =>
      reconcileOwnerSocialConnectionInTransaction(tx, context, {
        ...evidence,
        action: "deleted",
      }),
  };
}
