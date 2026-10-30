import { sql } from "drizzle-orm";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import type { WorkspaceContext } from "../domain/contracts";
import { BillingError } from "../domain/contracts";
import type {
  BillingAuthorizationPort,
  BillingDatabase,
  BillingTransaction,
} from "./credit-ledger";

const MAX_BYTES = BigInt("9000000000000000");
const MAX_KEY = /^[a-zA-Z0-9:_-]{16,128}$/;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type MediaQuotaReservationState =
  | "held"
  | "committed"
  | "released"
  | "deleted";
export type MediaQuotaReservation = {
  id: string;
  workspaceId: string;
  actorId: string;
  uploadId: string;
  reservationKey: string;
  requestedBytes: string;
  actualBytes: string | null;
  deletedBytes: string | null;
  state: MediaQuotaReservationState;
};
export type MediaQuotaReserveCommand = {
  workspaceId: string;
  actorId: string;
  bytes: bigint | number | string;
  reservationKey: string;
};
export interface MediaQuotaPort {
  reserve(command: MediaQuotaReserveCommand): Promise<{ id: string }>;
  commit(
    reservationId: string,
    actualBytes: bigint | number | string,
  ): Promise<void>;
  release(reservationId: string): Promise<void>;
  lookup(reservationId: string): Promise<MediaQuotaReservation | null>;
}
export interface MediaQuotaEntitlementPort {
  /** Resolves cap for an already-authorized account allocation; null means unknown/unavailable. */
  resolveStorageCap(
    tx: BillingTransaction,
    scope: { workspaceId: string; actorId: string; accountId: string },
  ): Promise<bigint | null>;
}
export type MediaQuotaAllocationScope = {
  workspaceId: string;
  actorId: string;
  accountId: string;
};
export type MediaQuotaStorageSnapshot = {
  usedBytes: string;
  heldBytes: string;
};
/** Adapter over the single authoritative workspace storage meter shared with occupancy/projections. */
export interface MediaQuotaStorageAdapter {
  lock(
    tx: BillingTransaction,
    scope: MediaQuotaAllocationScope,
  ): Promise<MediaQuotaStorageSnapshot>;
  reserve(
    tx: BillingTransaction,
    scope: MediaQuotaAllocationScope,
    bytes: string,
  ): Promise<void>;
  settle(
    tx: BillingTransaction,
    scope: MediaQuotaAllocationScope,
    heldBytes: string,
    actualBytes: string,
  ): Promise<void>;
  release(
    tx: BillingTransaction,
    scope: MediaQuotaAllocationScope,
    bytes: string,
  ): Promise<void>;
  delete(
    tx: BillingTransaction,
    scope: MediaQuotaAllocationScope,
    bytes: string,
  ): Promise<void>;
}
export type VerifiedUploadFacts = {
  operationId: string;
  workspaceId: string;
  actorId: string;
  initiatorUserId: string;
  uploadId: string;
  reservationKey: string;
  providerRequestId: string;
  leaseToken: string;
  fenceVersion: number;
  serviceCapability: ServiceCapability;
  evidenceId: string;
  authority: string;
  outcome: "committed" | "released" | "deleted";
  actualBytes?: bigint | number | string;
};
export interface MediaQuotaEvidencePort {
  /**
   * In this transaction, verify the persisted operation/workspace/initiator/provider-request
   * binding and active lease/fence, then append the terminal audit. Exact audited replay may
   * return its original result. This service authority does not recheck current membership.
   */
  verifyAndAuditTerminalUpload(
    tx: BillingTransaction,
    facts: VerifiedUploadFacts,
  ): Promise<{
    operationId: string;
    workspaceId: string;
    initiatorUserId: string;
    uploadId: string;
    accountId: string;
    providerRequestId: string;
    leaseToken: string;
    fenceVersion: number;
    evidenceId: string;
    authority: string;
    outcome: VerifiedUploadFacts["outcome"];
    actualBytes: string | null;
    auditId: string;
  }>;
}
type MediaQuotaAuthorization = Pick<
  BillingAuthorizationPort,
  "lockAuthorizedBillingScope" | "authorizeOperation"
>;
function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}
function byteCount(value: bigint | number | string, allowZero = false): bigint {
  let parsed: bigint;
  try {
    if (typeof value === "number" && !Number.isSafeInteger(value))
      throw new Error();
    parsed = BigInt(value);
  } catch {
    throw new BillingError(
      "INVALID_INPUT",
      "Byte count must be an exact integer",
    );
  }
  if (parsed < (allowZero ? BigInt(0) : BigInt(1)) || parsed > MAX_BYTES)
    throw new BillingError(
      "INVALID_INPUT",
      "Byte count is outside the supported range",
    );
  return parsed;
}
function validReservationKey(value: string) {
  if (!MAX_KEY.test(value))
    throw new BillingError("INVALID_INPUT", "Reservation key is invalid");
}
function asReservation(row: DbReservation): MediaQuotaReservation {
  const deletedBytes = row.deleted_bytes ?? null;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    actorId: row.actor_id,
    uploadId: row.upload_id,
    reservationKey: row.reservation_key,
    requestedBytes: row.requested_bytes,
    actualBytes: row.actual_bytes,
    deletedBytes,
    state:
      deletedBytes === null
        ? (row.state as MediaQuotaReservationState)
        : "deleted",
  };
}
type DbReservation = {
  id: string;
  workspace_id: string;
  actor_id: string;
  upload_id: string;
  reservation_key: string;
  account_id: string;
  requested_bytes: string;
  actual_bytes: string | null;
  deleted_bytes?: string | null;
  state: string;
};

/** Default adapter shares the existing storage_bytes occupancy row used by quota projection. */
export function createBillingOccupancyMediaStorageAdapter(): MediaQuotaStorageAdapter {
  return {
    async lock(tx, scope) {
      await tx.execute(sql`
        insert into billing_occupancy(workspace_id,account_id,meter,used,reserved)
        values(${scope.workspaceId},${scope.accountId},'storage_bytes',0,0)
        on conflict(workspace_id,meter) do nothing`);
      const row = rows<{
        account_id: string | null;
        used: string;
        reserved: string;
      }>(
        await tx.execute(sql`
        select account_id,used::text,reserved::text from billing_occupancy
        where workspace_id=${scope.workspaceId} and meter='storage_bytes' for update`),
      )[0];
      if (!row || row.account_id !== scope.accountId)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Workspace storage occupancy needs an explicit funding transfer",
          true,
        );
      return { usedBytes: row.used, heldBytes: row.reserved };
    },
    async reserve(tx, scope, bytes) {
      const changed = rows<{ workspace_id: string }>(
        await tx.execute(sql`
        update billing_occupancy set reserved=reserved+${bytes},version=version+1
        where workspace_id=${scope.workspaceId} and account_id=${scope.accountId} and meter='storage_bytes'
        returning workspace_id`),
      )[0];
      if (!changed)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Workspace storage occupancy changed",
          true,
        );
    },
    async settle(tx, scope, heldBytes, actualBytes) {
      const changed = rows<{ workspace_id: string }>(
        await tx.execute(sql`
        update billing_occupancy set reserved=reserved-${heldBytes},used=used+${actualBytes},version=version+1
        where workspace_id=${scope.workspaceId} and account_id=${scope.accountId} and meter='storage_bytes' and reserved >= ${heldBytes}
        returning workspace_id`),
      )[0];
      if (!changed)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Workspace storage occupancy is inconsistent",
          true,
        );
    },
    async release(tx, scope, bytes) {
      const changed = rows<{ workspace_id: string }>(
        await tx.execute(sql`
        update billing_occupancy set reserved=reserved-${bytes},version=version+1
        where workspace_id=${scope.workspaceId} and account_id=${scope.accountId} and meter='storage_bytes' and reserved >= ${bytes}
        returning workspace_id`),
      )[0];
      if (!changed)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Workspace storage occupancy is inconsistent",
          true,
        );
    },
    async delete(tx, scope, bytes) {
      const changed = rows<{ workspace_id: string }>(
        await tx.execute(sql`
        update billing_occupancy set used=used-${bytes},version=version+1
        where workspace_id=${scope.workspaceId} and account_id=${scope.accountId} and meter='storage_bytes' and used >= ${bytes}
        returning workspace_id`),
      )[0];
      if (!changed)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Workspace storage occupancy is inconsistent",
          true,
        );
    },
  };
}

/**
 * Workspace-scoped storage quota. Transaction helpers deliberately accept a caller-supplied
 * executor so Creative can persist an upload intent and reserve bytes under one Identity fence.
 */
export function createMediaQuota(
  db: BillingDatabase,
  authorization: MediaQuotaAuthorization,
  entitlements: MediaQuotaEntitlementPort,
  evidence: MediaQuotaEvidencePort,
  storage: MediaQuotaStorageAdapter,
) {
  async function lockScope(tx: BillingTransaction, context: WorkspaceContext) {
    const scope = await authorization.lockAuthorizedBillingScope(tx, context);
    await authorization.authorizeOperation(tx, context, scope.accountId);
    return {
      workspaceId: context.workspaceId,
      actorId: context.actorId,
      accountId: scope.accountId,
    };
  }

  async function reserveInTransaction(
    tx: BillingTransaction,
    context: WorkspaceContext,
    command: Omit<MediaQuotaReserveCommand, "workspaceId" | "actorId">,
  ): Promise<{ id: string }> {
    const requested = byteCount(command.bytes);
    validReservationKey(command.reservationKey);
    const scope = await lockScope(tx, context);
    const usage = await storage.lock(tx, scope);

    const prior = rows<DbReservation>(
      await tx.execute(sql`
      select id,workspace_id,actor_id,upload_id,reservation_key,account_id,requested_bytes::text,actual_bytes::text,state
      from billing_media_quota_reservations
      where workspace_id=${context.workspaceId} and reservation_key=${command.reservationKey}
      for update`),
    )[0];
    if (prior) {
      if (
        prior.actor_id !== context.actorId ||
        prior.account_id !== scope.accountId ||
        prior.requested_bytes !== requested.toString() ||
        prior.upload_id !== command.reservationKey
      )
        throw new BillingError(
          "IDEMPOTENCY_CONFLICT",
          "Reservation key is already bound to another upload or byte count",
        );
      if (await deletionFor(tx, prior))
        throw new BillingError(
          "IDEMPOTENCY_CONFLICT",
          "Deleted upload reservation is terminal and cannot be reused",
        );
      if (prior.state === "released")
        throw new BillingError(
          "IDEMPOTENCY_CONFLICT",
          "Released upload reservation cannot be reused",
        );
      return { id: prior.id };
    }

    const cap = await entitlements.resolveStorageCap(tx, scope);
    if (cap === null || cap < BigInt(0) || cap > MAX_BYTES)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Approved storage cap is unavailable",
        true,
      );
    if (BigInt(usage.usedBytes) + BigInt(usage.heldBytes) + requested > cap)
      throw new BillingError(
        "ENTITLEMENT_DENIED",
        "Workspace storage quota would be exceeded",
      );

    const inserted = rows<{ id: string }>(
      await tx.execute(sql`
      insert into billing_media_quota_reservations
        (workspace_id,actor_id,upload_id,reservation_key,account_id,requested_bytes,state)
      values(${context.workspaceId},${context.actorId},${command.reservationKey},${command.reservationKey},${scope.accountId},${requested.toString()},'held')
      returning id`),
    )[0];
    if (!inserted)
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Storage reservation could not be persisted",
        true,
      );
    await storage.reserve(tx, scope, requested.toString());
    return { id: inserted.id };
  }

  async function ownedReservation(
    tx: BillingTransaction,
    context: WorkspaceContext,
    reservationId: string,
  ) {
    if (!/^[0-9a-f-]{36}$/i.test(reservationId))
      throw new BillingError("INVALID_INPUT", "Reservation id is invalid");
    const row = rows<DbReservation>(
      await tx.execute(sql`
      select id,workspace_id,actor_id,upload_id,reservation_key,account_id,requested_bytes::text,actual_bytes::text,state
      from billing_media_quota_reservations
      where id=${reservationId} and workspace_id=${context.workspaceId} for update`),
    )[0];
    if (!row || row.actor_id !== context.actorId)
      throw new BillingError(
        "FORBIDDEN",
        "Storage reservation is outside this workspace or actor scope",
      );
    return row;
  }

  async function deletionFor(tx: BillingTransaction, row: DbReservation) {
    return (
      rows<{ evidence_id: string; deleted_bytes: string }>(
        await tx.execute(sql`
      select evidence_id,deleted_bytes::text from billing_media_quota_deletions
      where workspace_id=${row.workspace_id} and reservation_id=${row.id} for update`),
      )[0] ?? null
    );
  }

  async function commitInTransaction(
    tx: BillingTransaction,
    context: WorkspaceContext,
    reservationId: string,
    actualByteInput: bigint | number | string,
  ): Promise<void> {
    const actualBytes = byteCount(actualByteInput, true);
    const currentScope = await lockScope(tx, context);
    const usage = await storage.lock(tx, currentScope);
    const row = await ownedReservation(tx, context, reservationId);
    if (await deletionFor(tx, row))
      throw new BillingError(
        "IDEMPOTENCY_CONFLICT",
        "Deleted upload cannot be committed or materialized again",
      );
    if (row.state === "committed") {
      if (row.actual_bytes !== actualBytes.toString())
        throw new BillingError(
          "IDEMPOTENCY_CONFLICT",
          "Upload commit replay changed its measured byte count",
        );
      return;
    }
    if (row.state !== "held")
      throw new BillingError(
        "IDEMPOTENCY_CONFLICT",
        "Released upload reservation cannot be committed",
      );
    if (row.account_id !== currentScope.accountId)
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Upload reservation belongs to its original funding allocation",
        true,
      );
    if (BigInt(usage.heldBytes) < BigInt(row.requested_bytes))
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Workspace storage quota accounting is inconsistent",
        true,
      );
    if (actualBytes > BigInt(row.requested_bytes)) {
      const cap = await entitlements.resolveStorageCap(tx, currentScope);
      if (cap === null || cap < BigInt(0) || cap > MAX_BYTES)
        throw new BillingError(
          "CONFIGURATION_UNAVAILABLE",
          "Approved storage cap is unavailable for upload growth",
          true,
        );
      const delta = actualBytes - BigInt(row.requested_bytes);
      if (BigInt(usage.usedBytes) + BigInt(usage.heldBytes) + delta > cap)
        throw new BillingError(
          "ENTITLEMENT_DENIED",
          "Measured upload growth exceeds remaining workspace storage quota",
        );
    }
    await storage.settle(
      tx,
      currentScope,
      row.requested_bytes,
      actualBytes.toString(),
    );
    await tx.execute(sql`
      update billing_media_quota_reservations set state='committed',actual_bytes=${actualBytes.toString()},updated_at=now()
      where id=${reservationId} and workspace_id=${context.workspaceId}`);
  }

  async function releaseInTransaction(
    tx: BillingTransaction,
    context: WorkspaceContext,
    reservationId: string,
  ): Promise<void> {
    const scope = await lockScope(tx, context);
    await storage.lock(tx, scope);
    const row = await ownedReservation(tx, context, reservationId);
    if (row.state === "released") return;
    if (row.state !== "held")
      throw new BillingError(
        "IDEMPOTENCY_CONFLICT",
        "Committed upload reservation cannot be released",
      );
    if (row.account_id !== scope.accountId)
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Upload reservation belongs to its original funding allocation",
        true,
      );
    await storage.release(tx, scope, row.requested_bytes);
    await tx.execute(sql`
      update billing_media_quota_reservations set state='released',updated_at=now()
      where id=${reservationId} and workspace_id=${context.workspaceId}`);
  }

  async function lookupInTransaction(
    tx: BillingTransaction,
    context: WorkspaceContext,
    reservationId: string,
  ): Promise<MediaQuotaReservation | null> {
    await lockScope(tx, context);
    if (!/^[0-9a-f-]{36}$/i.test(reservationId))
      throw new BillingError("INVALID_INPUT", "Reservation id is invalid");
    const row = rows<DbReservation>(
      await tx.execute(sql`
      select r.id,r.workspace_id,r.actor_id,r.upload_id,r.reservation_key,r.account_id,
        r.requested_bytes::text,r.actual_bytes::text,r.state,d.deleted_bytes::text as deleted_bytes
      from billing_media_quota_reservations r
      left join billing_media_quota_deletions d on d.workspace_id=r.workspace_id and d.reservation_id=r.id
      where r.id=${reservationId} and r.workspace_id=${context.workspaceId}`),
    )[0];
    if (!row) return null;
    if (row.actor_id !== context.actorId)
      throw new BillingError(
        "FORBIDDEN",
        "Storage reservation is outside this workspace or actor scope",
      );
    return asReservation(row);
  }

  async function lookupByReservationKeyInTransaction(
    tx: BillingTransaction,
    context: WorkspaceContext,
    reservationKey: string,
  ): Promise<MediaQuotaReservation | null> {
    validReservationKey(reservationKey);
    await lockScope(tx, context);
    const [row] = rows<{ id: string }>(
      await tx.execute(sql`
      select id from billing_media_quota_reservations
      where workspace_id=${context.workspaceId} and reservation_key=${reservationKey}
    `),
    );
    return row ? lookupInTransaction(tx, context, row.id) : null;
  }

  async function reconcileVerifiedUploadInTransaction(
    tx: BillingTransaction,
    facts: VerifiedUploadFacts,
  ): Promise<void> {
    if (
      !facts.evidenceId ||
      !facts.authority ||
      !MAX_KEY.test(facts.reservationKey) ||
      facts.uploadId !== facts.reservationKey ||
      !UUID.test(facts.operationId) ||
      !UUID.test(facts.workspaceId) ||
      !UUID.test(facts.initiatorUserId) ||
      facts.actorId !== facts.initiatorUserId ||
      !facts.providerRequestId ||
      !facts.leaseToken ||
      ((facts.outcome === "committed" || facts.outcome === "deleted") &&
        facts.actualBytes === undefined) ||
      (facts.outcome === "released" && facts.actualBytes !== undefined) ||
      !Number.isSafeInteger(facts.fenceVersion) ||
      facts.fenceVersion < 1
    )
      throw new BillingError(
        "INVALID_INPUT",
        "Verified upload evidence is invalid",
      );
    const measuredBytes =
      facts.actualBytes === undefined
        ? null
        : byteCount(facts.actualBytes, true).toString();
    try {
      assertServiceCapability(facts.serviceCapability, "creative.jobs.run");
    } catch {
      throw new BillingError(
        "FORBIDDEN",
        "A live Creative completion service capability is required",
      );
    }
    await tx.execute(
      sql`select id from identity_workspaces where id=${facts.workspaceId} for update`,
    );
    const verified = await evidence.verifyAndAuditTerminalUpload(tx, facts);
    if (
      !verified.auditId ||
      verified.operationId !== facts.operationId ||
      verified.workspaceId !== facts.workspaceId ||
      verified.initiatorUserId !== facts.initiatorUserId ||
      verified.uploadId !== facts.uploadId ||
      verified.providerRequestId !== facts.providerRequestId ||
      verified.leaseToken !== facts.leaseToken ||
      verified.fenceVersion !== facts.fenceVersion ||
      verified.evidenceId !== facts.evidenceId ||
      verified.authority !== facts.authority ||
      verified.outcome !== facts.outcome ||
      verified.actualBytes !== measuredBytes
    )
      throw new BillingError(
        "FORBIDDEN",
        "Upload evidence does not match its authoritative workspace owner",
      );
    const allocation: MediaQuotaAllocationScope = {
      workspaceId: facts.workspaceId,
      actorId: facts.actorId,
      accountId: verified.accountId,
    };
    const usage = await storage.lock(tx, allocation);
    const row = rows<DbReservation>(
      await tx.execute(sql`
      select id,workspace_id,actor_id,upload_id,reservation_key,account_id,requested_bytes::text,actual_bytes::text,state
      from billing_media_quota_reservations
      where workspace_id=${facts.workspaceId} and reservation_key=${facts.reservationKey} for update`),
    )[0];
    if (
      !row ||
      row.actor_id !== facts.actorId ||
      row.upload_id !== facts.uploadId ||
      row.account_id !== allocation.accountId
    )
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Verified upload has no matching original funding reservation",
        true,
      );

    if (facts.outcome === "deleted") {
      if (row.state !== "committed" || row.actual_bytes === null)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Only a committed upload can be confirmed deleted",
          true,
        );
      if (
        byteCount(facts.actualBytes ?? -1, true).toString() !== row.actual_bytes
      )
        throw new BillingError(
          "IDEMPOTENCY_CONFLICT",
          "Deletion evidence byte count differs from the committed upload",
        );
      const prior = rows<{ evidence_id: string; deleted_bytes: string }>(
        await tx.execute(sql`
        select evidence_id,deleted_bytes::text from billing_media_quota_deletions
        where workspace_id=${facts.workspaceId} and reservation_id=${row.id} for update`),
      )[0];
      if (prior) {
        if (
          prior.evidence_id === facts.evidenceId &&
          prior.deleted_bytes === row.actual_bytes
        )
          return;
        throw new BillingError(
          "IDEMPOTENCY_CONFLICT",
          "Upload already has a different deletion result",
        );
      }
      await storage.delete(tx, allocation, row.actual_bytes);
      await tx.execute(sql`
        insert into billing_media_quota_deletions(workspace_id,reservation_id,evidence_id,deleted_bytes)
        values(${facts.workspaceId},${row.id},${facts.evidenceId},${row.actual_bytes})`);
      return;
    }

    if (await deletionFor(tx, row))
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Upload deletion is terminal; late materialization requires quarantine",
        true,
      );
    if (row.state === "committed") {
      if (
        facts.outcome === "committed" &&
        row.actual_bytes === byteCount(facts.actualBytes ?? -1, true).toString()
      )
        return;
      throw new BillingError(
        "IDEMPOTENCY_CONFLICT",
        "Late upload evidence conflicts with the settled reservation",
      );
    }
    if (row.state === "released") {
      if (facts.outcome === "released") return;
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "A late upload exists after release and requires manual review",
        true,
      );
    }
    if (facts.outcome === "committed") {
      if (facts.actualBytes === undefined)
        throw new BillingError(
          "INVALID_INPUT",
          "Committed upload evidence needs measured bytes",
        );
      const actual = byteCount(facts.actualBytes, true);
      if (actual > BigInt(row.requested_bytes)) {
        const cap = await entitlements.resolveStorageCap(tx, allocation);
        if (cap === null || cap < BigInt(0) || cap > MAX_BYTES)
          throw new BillingError(
            "CONFIGURATION_UNAVAILABLE",
            "Approved storage cap is unavailable for upload growth",
            true,
          );
        const delta = actual - BigInt(row.requested_bytes);
        if (BigInt(usage.usedBytes) + BigInt(usage.heldBytes) + delta > cap)
          throw new BillingError(
            "ENTITLEMENT_DENIED",
            "Verified upload growth exceeds remaining workspace storage quota",
          );
      }
      if (BigInt(usage.heldBytes) < BigInt(row.requested_bytes))
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Workspace quota accounting is inconsistent",
          true,
        );
      await storage.settle(
        tx,
        allocation,
        row.requested_bytes,
        actual.toString(),
      );
      await tx.execute(
        sql`update billing_media_quota_reservations set state='committed',actual_bytes=${actual.toString()},updated_at=now() where id=${row.id}`,
      );
    } else {
      await storage.release(tx, allocation, row.requested_bytes);
      await tx.execute(
        sql`update billing_media_quota_reservations set state='released',updated_at=now() where id=${row.id}`,
      );
    }
  }

  function forWorkspace(context: WorkspaceContext): MediaQuotaPort {
    return {
      reserve(command) {
        if (
          command.workspaceId !== context.workspaceId ||
          command.actorId !== context.actorId
        )
          throw new BillingError(
            "FORBIDDEN",
            "Storage reservation scope differs from the bound workspace identity",
          );
        return db.transaction((tx) =>
          reserveInTransaction(tx, context, command),
        );
      },
      commit(reservationId, bytes) {
        return db.transaction((tx) =>
          commitInTransaction(tx, context, reservationId, bytes),
        );
      },
      release(reservationId) {
        return db.transaction((tx) =>
          releaseInTransaction(tx, context, reservationId),
        );
      },
      lookup(reservationId) {
        return db.transaction((tx) =>
          lookupInTransaction(tx, context, reservationId),
        );
      },
    };
  }

  return {
    forWorkspace,
    reserveInTransaction,
    commitInTransaction,
    releaseInTransaction,
    lookupInTransaction,
    lookupByReservationKeyInTransaction,
    reconcileVerifiedUploadInTransaction,
  };
}
