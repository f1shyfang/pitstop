import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type {
  BillingCapability,
  EntitlementDecision,
  WorkspaceContext,
} from "../domain/contracts";
import { BillingError } from "../domain/contracts";

export type BillingTransaction = {
  execute: (query: ReturnType<typeof sql>) => Promise<unknown>;
};
export type BillingDatabase = PostgresJsDatabase<Record<string, never>> & {
  transaction<T>(work: (tx: BillingTransaction) => Promise<T>): Promise<T>;
};
export type ScopeLock = {
  accountId: string;
  linkId: string;
  linkVersion: string;
};
export interface BillingAuthorizationPort {
  lockAuthorizedBillingScope(
    tx: BillingTransaction,
    context: WorkspaceContext,
  ): Promise<ScopeLock>;
  authorizeOperation(
    tx: BillingTransaction,
    context: WorkspaceContext,
    accountId: string,
  ): Promise<void>;
  assertEntitled(
    tx: BillingTransaction,
    context: WorkspaceContext,
    action: string,
    catalogVersion: string,
  ): Promise<void>;
  authorizeSettlement(
    tx: BillingTransaction,
    input: {
      operationId: string;
      outcome: "captured" | "released";
      evidenceId: string;
      authority: string;
    },
  ): Promise<{ accountId: string; workspaceId: string }>;
}
export type ReserveCommand = {
  action: string;
  idempotencyKey: string;
  canonicalPayload: string;
  quoteId: string;
  cost: bigint;
};

function rows<T>(result: unknown): T[] {
  return Array.isArray(result)
    ? (result as T[])
    : ((result as { rows?: T[] }).rows ?? []);
}

export type LockedCreditSettlementScope = Readonly<{
  accountId: string;
  workspaceId: string;
  actorId: string;
  action: string;
  units: string;
  state: string;
}>;

/**
 * Establish the Billing lock prefix before an owning domain reloads terminal evidence.
 * The first read only discovers the immutable account key; account and operation are then
 * locked in that order and all scope facts are rechecked under lock.
 */
export async function lockSettlementScopeInTransaction(
  tx: BillingTransaction,
  operationId: string,
  expected: Readonly<{ workspaceId: string; actorId: string }>,
): Promise<LockedCreditSettlementScope> {
  if (!/^[0-9a-f-]{36}$/i.test(operationId))
    throw new BillingError("INVALID_INPUT", "Settlement operation is invalid");
  const [discovered] = rows<LockedCreditSettlementScope>(
    await tx.execute(sql`
      SELECT account_id AS "accountId",workspace_id AS "workspaceId",
             actor_id AS "actorId",action,units::text,state
      FROM billing_operations WHERE id=${operationId}
    `),
  );
  if (
    !discovered ||
    discovered.workspaceId !== expected.workspaceId ||
    discovered.actorId !== expected.actorId
  )
    throw new BillingError("FORBIDDEN", "Reservation is unavailable");
  await tx.execute(
    sql`SELECT id FROM billing_accounts WHERE id=${discovered.accountId} FOR UPDATE`,
  );
  const [locked] = rows<LockedCreditSettlementScope>(
    await tx.execute(sql`
      SELECT account_id AS "accountId",workspace_id AS "workspaceId",
             actor_id AS "actorId",action,units::text,state
      FROM billing_operations WHERE id=${operationId} FOR UPDATE
    `),
  );
  if (
    !locked ||
    locked.accountId !== discovered.accountId ||
    locked.workspaceId !== expected.workspaceId ||
    locked.actorId !== expected.actorId ||
    locked.action !== discovered.action ||
    locked.units !== discovered.units
  )
    throw new BillingError(
      "FORBIDDEN",
      "Reservation changed during settlement",
    );
  return locked;
}
function hash(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * Account lock and lot locks serialize every financial transition. The authorization port must
 * share Identity's transfer/removal fence and run inside this database transaction.
 */
export function createTransactionCreditLedger(
  authorization: BillingAuthorizationPort,
) {
  async function reserveInTransaction(
    tx: BillingTransaction,
    context: WorkspaceContext,
    command: ReserveCommand,
  ) {
    const scope = await authorization.lockAuthorizedBillingScope(tx, context);
    const accounts = rows<{ financial_hold: boolean }>(
      await tx.execute(
        sql`select financial_hold from billing_accounts where id=${scope.accountId} for update`,
      ),
    );
    if (!accounts[0])
      throw new BillingError("FORBIDDEN", "Billing account is unavailable");
    await authorization.authorizeOperation(tx, context, scope.accountId);
    const payloadHash = hash(command.canonicalPayload);
    const replay = rows<{
      id: string;
      payload_hash: string;
      state: string;
      units: string;
      workspace_id: string;
      actor_id: string;
      quote_id: string | null;
    }>(
      await tx.execute(sql`
      select id, payload_hash, state, units::text, workspace_id, actor_id, quote_id from billing_operations
      where account_id=${scope.accountId} and action=${command.action} and idempotency_key=${command.idempotencyKey} for update`),
    )[0];
    if (replay) {
      if (
        replay.payload_hash !== payloadHash ||
        replay.workspace_id !== context.workspaceId ||
        replay.actor_id !== context.actorId ||
        replay.quote_id !== command.quoteId
      )
        throw new BillingError(
          "IDEMPOTENCY_CONFLICT",
          "Idempotency key is bound to another request or scope",
        );
      return {
        operationId: replay.id,
        state: replay.state,
        units: replay.units,
        replay: true,
      };
    }
    if (accounts[0].financial_hold)
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Billing account is on financial hold",
        true,
      );
    const quote = rows<{
      id: string;
      account_id: string;
      workspace_id: string;
      link_id: string;
      actor_id: string;
      action: string;
      input_hash: string;
      catalog_version: string;
      units: string;
      expires_at: Date | string;
      accepted_operation_id: string | null;
      enabled_at: Date | null;
    }>(
      await tx.execute(sql`
      select q.id, q.account_id, q.workspace_id, q.link_id, q.actor_id, q.action, q.input_hash, q.catalog_version, q.units::text,
        q.expires_at, q.accepted_operation_id, c.enabled_at
      from billing_quotes q join billing_catalog_versions c on c.version=q.catalog_version
      where q.id=${command.quoteId} for update of q,c`),
    )[0];
    if (
      !quote ||
      quote.account_id !== scope.accountId ||
      quote.workspace_id !== context.workspaceId ||
      quote.link_id !== scope.linkId ||
      quote.actor_id !== context.actorId ||
      quote.action !== command.action ||
      quote.input_hash !== payloadHash ||
      new Date(quote.expires_at).getTime() <= Date.now() ||
      quote.accepted_operation_id
    )
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Quote is expired, mismatched, or already used",
      );
    if (!quote.enabled_at || BigInt(quote.units) !== command.cost)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Quote does not map to an enabled catalog offer",
      );
    await authorization.assertEntitled(
      tx,
      context,
      command.action,
      quote.catalog_version,
    );
    const trustedCost = BigInt(quote.units);
    const lots = rows<{ id: string; available: string }>(
      await tx.execute(sql`
      select id, available::text from billing_credit_lots where account_id=${scope.accountId}
        and available > 0 and (expires_at is null or expires_at > now())
      order by case when origin_kind in ('plan','subscription') then 0 else 1 end, expires_at asc nulls last, created_at asc, id asc for update`),
    );
    let left = trustedCost;
    const allocations: Array<{ id: string; units: bigint }> = [];
    for (const lot of lots) {
      const take = left < BigInt(lot.available) ? left : BigInt(lot.available);
      if (take > BigInt(0)) allocations.push({ id: lot.id, units: take });
      left -= take;
      if (left === BigInt(0)) break;
    }
    if (left > BigInt(0))
      throw new BillingError(
        "INSUFFICIENT_CREDITS",
        "Not enough available credits",
      );
    const operation = rows<{ id: string }>(
      await tx.execute(sql`
      insert into billing_operations(account_id,workspace_id,actor_id,action,idempotency_key,payload_hash,state,quote_id,units)
      values(${scope.accountId},${context.workspaceId},${context.actorId},${command.action},${command.idempotencyKey},${payloadHash},'reserved',${command.quoteId},${trustedCost.toString()})
      returning id`),
    )[0];
    for (const allocation of allocations) {
      await tx.execute(
        sql`update billing_credit_lots set available=available-${allocation.units.toString()}, reserved=reserved+${allocation.units.toString()} where id=${allocation.id}`,
      );
      await tx.execute(
        sql`insert into billing_allocations(operation_id,lot_id,account_id,workspace_id,units,state) values(${operation.id},${allocation.id},${scope.accountId},${context.workspaceId},${allocation.units.toString()},'reserved')`,
      );
      const sourceKey = `${operation.id}:${allocation.id}`;
      await tx.execute(
        sql`insert into billing_ledger(account_id,workspace_id,operation_id,lot_id,event_kind,source_key,units) values(${scope.accountId},${context.workspaceId},${operation.id},${allocation.id},'reserve',${sourceKey},${allocation.units.toString()})`,
      );
    }
    await tx.execute(
      sql`update billing_quotes set accepted_operation_id=${operation.id} where id=${command.quoteId}`,
    );
    return {
      operationId: operation.id,
      state: "reserved",
      units: trustedCost.toString(),
      replay: false,
    };
  }

  return { reserveInTransaction };
}

export function createCreditLedger(
  db: BillingDatabase,
  authorization: BillingAuthorizationPort,
) {
  async function reserve(context: WorkspaceContext, command: ReserveCommand) {
    if (
      !/^[a-zA-Z0-9:_-]{16,128}$/.test(command.idempotencyKey) ||
      command.cost <= BigInt(0) ||
      command.cost > BigInt("9000000000000000")
    )
      throw new BillingError("INVALID_INPUT", "Reservation request is invalid");
    return db.transaction((tx) => reserveInTransaction(tx, context, command));
  }

  const { reserveInTransaction } = createTransactionCreditLedger(authorization);

  async function settle(
    operationId: string,
    target: "captured" | "released",
    evidence: { evidenceId: string; authority: string },
  ) {
    return db.transaction((tx) =>
      settleInTransaction(tx, operationId, target, evidence),
    );
  }

  async function settleInTransaction(
    tx: BillingTransaction,
    operationId: string,
    target: "captured" | "released",
    evidence: { evidenceId: string; authority: string },
    verifiedScope?: {
      accountId: string;
      workspaceId: string;
      actorId?: string;
      action?: string;
      units?: string;
    },
  ) {
    if (
      !/^[a-zA-Z0-9:_-]{8,180}$/.test(evidence.evidenceId) ||
      !evidence.authority
    )
      throw new BillingError("INVALID_INPUT", "Settlement evidence is invalid");
    const scope =
      verifiedScope ??
      (await authorization.authorizeSettlement(tx, {
        operationId,
        outcome: target,
        evidenceId: evidence.evidenceId,
        authority: evidence.authority,
      }));
    await tx.execute(
      sql`select id from billing_accounts where id=${scope.accountId} for update`,
    );
    const op = rows<{
      id: string;
      account_id: string;
      workspace_id: string;
      actor_id: string;
      action: string;
      units: string;
      state: string;
    }>(
      await tx.execute(
        sql`select id, account_id, workspace_id, actor_id, action, units::text, state from billing_operations where id=${operationId} for update`,
      ),
    )[0];
    if (
      !op ||
      op.account_id !== scope.accountId ||
      op.workspace_id !== scope.workspaceId ||
      (verifiedScope?.actorId !== undefined &&
        op.actor_id !== verifiedScope.actorId) ||
      (verifiedScope?.action !== undefined &&
        op.action !== verifiedScope.action) ||
      (verifiedScope?.units !== undefined && op.units !== verifiedScope.units)
    )
      throw new BillingError("FORBIDDEN", "Reservation is unavailable");
    if (op.state === target)
      return { operationId, state: target, replay: true };
    if (op.state !== "reserved")
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Reservation is no longer settleable",
      );
    const allocations = rows<{
      lot_id: string;
      units: string;
      expires_at: Date | string | null;
    }>(
      await tx.execute(sql`
        select a.lot_id, a.units::text, l.expires_at from billing_allocations a join billing_credit_lots l on l.id=a.lot_id
        where a.operation_id=${operationId} and a.state='reserved' order by l.expires_at asc nulls last, l.id asc for update of l`),
    );
    for (const allocation of allocations) {
      const units = BigInt(allocation.units).toString();
      if (target === "captured") {
        await tx.execute(
          sql`update billing_credit_lots set reserved=reserved-${units}, captured=captured+${units} where id=${allocation.lot_id}`,
        );
        await tx.execute(
          sql`update billing_allocations set state='captured' where operation_id=${operationId} and lot_id=${allocation.lot_id}`,
        );
      } else if (
        allocation.expires_at &&
        new Date(allocation.expires_at).getTime() <= Date.now()
      ) {
        await tx.execute(
          sql`update billing_credit_lots set reserved=reserved-${units}, expired=expired+${units} where id=${allocation.lot_id}`,
        );
        await tx.execute(
          sql`update billing_allocations set state='expired' where operation_id=${operationId} and lot_id=${allocation.lot_id}`,
        );
      } else {
        await tx.execute(
          sql`update billing_credit_lots set reserved=reserved-${units}, available=available+${units} where id=${allocation.lot_id}`,
        );
        await tx.execute(
          sql`update billing_allocations set state='released' where operation_id=${operationId} and lot_id=${allocation.lot_id}`,
        );
      }
      const sourceKey = `${evidence.evidenceId}:${allocation.lot_id}`;
      await tx.execute(
        sql`insert into billing_ledger(account_id,workspace_id,operation_id,lot_id,event_kind,source_key,units) values(${scope.accountId},${scope.workspaceId},${operationId},${allocation.lot_id},${target},${sourceKey},${units}) on conflict(account_id,event_kind,source_key) do nothing`,
      );
    }
    await tx.execute(
      sql`update billing_operations set state=${target}, evidence_version=evidence_version+1, updated_at=now() where id=${operationId}`,
    );
    return { operationId, state: target, replay: false };
  }

  async function reverseCapturedInTransaction(
    tx: BillingTransaction,
    operationId: string,
    evidence: { evidenceId: string; authority: string },
    verifiedScope: {
      accountId: string;
      workspaceId: string;
      actorId: string;
      action: string;
      units: string;
    },
  ) {
    if (
      !/^[a-zA-Z0-9:_-]{8,180}$/.test(evidence.evidenceId) ||
      !evidence.authority
    )
      throw new BillingError("INVALID_INPUT", "Reversal evidence is invalid");
    await tx.execute(
      sql`select id from billing_accounts where id=${verifiedScope.accountId} for update`,
    );
    const op = rows<{
      id: string;
      account_id: string;
      workspace_id: string;
      actor_id: string;
      action: string;
      units: string;
      state: string;
    }>(
      await tx.execute(sql`
        select id, account_id, workspace_id, actor_id, action, units::text, state
        from billing_operations where id=${operationId} for update
      `),
    )[0];
    if (
      !op ||
      op.account_id !== verifiedScope.accountId ||
      op.workspace_id !== verifiedScope.workspaceId ||
      op.actor_id !== verifiedScope.actorId ||
      op.action !== verifiedScope.action ||
      op.units !== verifiedScope.units
    )
      throw new BillingError("FORBIDDEN", "Reservation is unavailable");
    if (op.state === "reversed")
      return { operationId, state: "reversed", replay: true };
    if (op.state !== "captured")
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Only a captured reservation can be reversed",
      );
    const allocations = rows<{
      lot_id: string;
      units: string;
      expires_at: Date | string | null;
    }>(
      await tx.execute(sql`
        select a.lot_id, a.units::text, l.expires_at
        from billing_allocations a join billing_credit_lots l on l.id=a.lot_id
        where a.operation_id=${operationId} and a.state='captured'
        order by l.expires_at asc nulls last, l.id asc for update of l
      `),
    );
    const allocated = allocations.reduce(
      (sum, allocation) => sum + BigInt(allocation.units),
      BigInt(0),
    );
    if (allocated !== BigInt(op.units))
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Captured allocation evidence is incomplete",
        true,
      );
    for (const allocation of allocations) {
      const units = BigInt(allocation.units).toString();
      const expired =
        allocation.expires_at !== null &&
        new Date(allocation.expires_at).getTime() <= Date.now();
      await tx.execute(
        expired
          ? sql`update billing_credit_lots set captured=captured-${units}, expired=expired+${units} where id=${allocation.lot_id}`
          : sql`update billing_credit_lots set captured=captured-${units}, available=available+${units} where id=${allocation.lot_id}`,
      );
      await tx.execute(
        sql`update billing_allocations set state='reversed' where operation_id=${operationId} and lot_id=${allocation.lot_id} and state='captured'`,
      );
      await tx.execute(sql`
        insert into billing_ledger(account_id,workspace_id,operation_id,lot_id,event_kind,source_key,units)
        values(${verifiedScope.accountId},${verifiedScope.workspaceId},${operationId},${allocation.lot_id},'reverse',${`${evidence.evidenceId}:${allocation.lot_id}`},${units})
        on conflict(account_id,event_kind,source_key) do nothing
      `);
    }
    await tx.execute(sql`
      update billing_operations set state='reversed', evidence_version=evidence_version+1,
        updated_at=now() where id=${operationId}
    `);
    return { operationId, state: "reversed", replay: false };
  }

  return {
    reserve,
    reserveInTransaction,
    capture: (
      operationId: string,
      trustedDeliveryEvidence: { evidenceId: string; authority: string },
    ) => settle(operationId, "captured", trustedDeliveryEvidence),
    release: (
      operationId: string,
      trustedFailureEvidence: { evidenceId: string; authority: string },
    ) => settle(operationId, "released", trustedFailureEvidence),
    captureInTransaction: (
      tx: BillingTransaction,
      operationId: string,
      evidence: { evidenceId: string; authority: string },
      verifiedScope: { accountId: string; workspaceId: string },
    ) =>
      settleInTransaction(tx, operationId, "captured", evidence, verifiedScope),
    captureVerifiedInTransaction: (
      tx: BillingTransaction,
      operationId: string,
      evidence: { evidenceId: string; authority: string },
      verifiedScope: {
        accountId: string;
        workspaceId: string;
        actorId: string;
        action: string;
        units: string;
      },
    ) =>
      settleInTransaction(tx, operationId, "captured", evidence, verifiedScope),
    releaseInTransaction: (
      tx: BillingTransaction,
      operationId: string,
      evidence: { evidenceId: string; authority: string },
      verifiedScope: { accountId: string; workspaceId: string },
    ) =>
      settleInTransaction(tx, operationId, "released", evidence, verifiedScope),
    releaseVerifiedInTransaction: (
      tx: BillingTransaction,
      operationId: string,
      evidence: { evidenceId: string; authority: string },
      verifiedScope: {
        accountId: string;
        workspaceId: string;
        actorId: string;
        action: string;
        units: string;
      },
    ) =>
      settleInTransaction(tx, operationId, "released", evidence, verifiedScope),
    reverseCapturedInTransaction,
  };
}

export function unavailableEntitlements(): EntitlementDecision[] {
  const capabilities: BillingCapability[] = [
    "creative.dispatch",
    "creative.static",
    "creative.video",
    "storage.write",
    "api.access",
  ];
  return capabilities.map((capability) => ({
    capability,
    decision: "unavailable",
    reason: "billing_scope_not_configured",
    effectiveAt: null,
    cap: null,
    used: null,
  }));
}
