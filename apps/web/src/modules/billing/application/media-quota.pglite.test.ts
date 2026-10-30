import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type ServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { BillingError } from "../domain/contracts";
import type { BillingDatabase } from "./credit-ledger";
import {
  createBillingOccupancyMediaStorageAdapter,
  createMediaQuota,
  type VerifiedUploadFacts,
} from "./media-quota";

const workspaceId = "10000000-0000-4000-8000-000000000001";
const otherWorkspaceId = "10000000-0000-4000-8000-000000000002";
const actorId = "10000000-0000-4000-8000-000000000004";
const accountId = "10000000-0000-4000-8000-000000000003";
const context = {
  actorId,
  workspaceId,
  role: "owner" as const,
  membershipVersion: "1",
  ownershipVersion: "1",
};
const secondContext = { ...context, workspaceId: otherWorkspaceId };
function resultRows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}
function errorCode(code: string) {
  return (error: unknown) =>
    error instanceof BillingError && error.code === code;
}
let serviceCapability: ServiceCapability;
let membershipRevoked = false;
let verificationMode: "valid" | "foreign" | "stale" | "altered" = "valid";
function completionFacts(input: {
  workspaceId: string;
  reservationKey: string;
  evidenceId: string;
  outcome: VerifiedUploadFacts["outcome"];
  actualBytes?: number;
}): VerifiedUploadFacts {
  return {
    operationId: randomUUID(),
    workspaceId: input.workspaceId,
    actorId,
    initiatorUserId: actorId,
    uploadId: input.reservationKey,
    reservationKey: input.reservationKey,
    providerRequestId: `request:${input.reservationKey}`,
    leaseToken: randomUUID(),
    fenceVersion: 1,
    serviceCapability,
    evidenceId: input.evidenceId,
    authority: "verified_storage",
    outcome: input.outcome,
    actualBytes: input.actualBytes,
  };
}

describe("workspace media byte quota PGlite contract", () => {
  const originalJobToken = process.env.INTERNAL_JOB_TOKEN;
  const originalJobScopes = process.env.INTERNAL_JOB_SCOPES;
  const client = new PGlite();
  const rawDb = drizzle(client);
  const db = rawDb as unknown as BillingDatabase;
  let cap: bigint | null = BigInt(100);
  const quota = createMediaQuota(
    db,
    {
      lockAuthorizedBillingScope: async (_tx, scope) => ({
        accountId,
        linkId: "link",
        linkVersion: scope.ownershipVersion,
      }),
      authorizeOperation: async () => {
        if (membershipRevoked)
          throw new BillingError("FORBIDDEN", "Membership was revoked");
      },
    },
    {
      resolveStorageCap: async () => cap,
    },
    {
      verifyAndAuditTerminalUpload: async (_tx, facts) => ({
        operationId:
          verificationMode === "foreign" ? randomUUID() : facts.operationId,
        workspaceId: facts.workspaceId,
        initiatorUserId: facts.initiatorUserId,
        uploadId: facts.uploadId,
        accountId,
        providerRequestId: facts.providerRequestId,
        leaseToken: facts.leaseToken,
        fenceVersion:
          verificationMode === "stale"
            ? facts.fenceVersion + 1
            : facts.fenceVersion,
        evidenceId: facts.evidenceId,
        authority: facts.authority,
        outcome: facts.outcome,
        actualBytes:
          verificationMode === "altered"
            ? "999"
            : facts.actualBytes === undefined
              ? null
              : BigInt(facts.actualBytes).toString(),
        auditId: `audit:${facts.evidenceId}`,
      }),
    },
    createBillingOccupancyMediaStorageAdapter(),
  );
  const port = quota.forWorkspace(context);
  const secondPort = quota.forWorkspace(secondContext);

  beforeAll(async () => {
    process.env.INTERNAL_JOB_TOKEN =
      "media-quota-test-token-012345678901234567890123";
    process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
    serviceCapability = serviceCapabilityForCli("creative.jobs.run");
    await client.exec("CREATE TABLE identity_workspaces (id uuid PRIMARY KEY)");
    await client.exec("CREATE TABLE billing_accounts (id uuid PRIMARY KEY)");
    await client.query("INSERT INTO billing_accounts(id) VALUES ($1)", [
      accountId,
    ]);
    await client.exec(`CREATE TABLE billing_occupancy (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id text NOT NULL, account_id uuid,
      meter varchar(48) NOT NULL, used bigint NOT NULL DEFAULT 0 CHECK(used>=0),
      reserved bigint NOT NULL DEFAULT 0 CHECK(reserved>=0), version integer NOT NULL DEFAULT 1,
      UNIQUE(workspace_id,meter)
    )`);
    await client.exec(
      await readFile(
        "src/modules/billing/infrastructure/media-quota.sql",
        "utf8",
      ),
    );
  });
  afterAll(async () => {
    await client.close();
    if (originalJobToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
    else process.env.INTERNAL_JOB_TOKEN = originalJobToken;
    if (originalJobScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
    else process.env.INTERNAL_JOB_SCOPES = originalJobScopes;
  });

  it("reserves exact bytes, replays immutable identity, commits measured growth, and keeps unknown holds", async () => {
    const reservation = await port.reserve({
      workspaceId,
      actorId,
      bytes: "10",
      reservationKey: "upload-reservation-0001",
    });
    const replay = await port.reserve({
      workspaceId,
      actorId,
      bytes: BigInt(10),
      reservationKey: "upload-reservation-0001",
    });
    expect(replay.id).toBe(reservation.id);
    await expect(
      port.reserve({
        workspaceId,
        actorId,
        bytes: 11,
        reservationKey: "upload-reservation-0001",
      }),
    ).rejects.toSatisfy(errorCode("IDEMPOTENCY_CONFLICT"));
    expect((await port.lookup(reservation.id))?.state).toBe("held");
    await port.commit(reservation.id, 15);
    const settled = await port.lookup(reservation.id);
    expect(settled).toMatchObject({
      state: "committed",
      requestedBytes: "10",
      actualBytes: "15",
      uploadId: "upload-reservation-0001",
    });
    await port.commit(reservation.id, "15");
    await expect(port.commit(reservation.id, 16)).rejects.toSatisfy(
      errorCode("IDEMPOTENCY_CONFLICT"),
    );
  });

  it("serializes workspace quota holds and rolls back a failed measured grow", async () => {
    cap = BigInt(30);
    const reserve = await port.reserve({
      workspaceId,
      actorId,
      bytes: 10,
      reservationKey: "upload-reservation-0002",
    });
    const over = await port
      .reserve({
        workspaceId,
        actorId,
        bytes: 6,
        reservationKey: "upload-reservation-0003",
      })
      .catch((error) => error);
    expect(over).toMatchObject({ code: "ENTITLEMENT_DENIED" });
    await expect(port.commit(reserve.id, 16)).rejects.toSatisfy(
      errorCode("ENTITLEMENT_DENIED"),
    );
    expect(await port.lookup(reserve.id)).toMatchObject({
      state: "held",
      requestedBytes: "10",
      actualBytes: null,
    });
    const usage = resultRows<{ used: string; reserved: string }>(
      await rawDb.execute(
        sql`select used::text,reserved::text from billing_occupancy where workspace_id=${workspaceId} and meter='storage_bytes'`,
      ),
    )[0];
    expect(usage).toEqual({ used: "15", reserved: "10" });
  });

  it("scopes operations to the bound workspace and actor, and prohibits release after commit", async () => {
    const committed = await port.reserve({
      workspaceId,
      actorId,
      bytes: 1,
      reservationKey: "upload-reservation-0004",
    });
    await port.commit(committed.id, 1);
    await expect(port.release(committed.id)).rejects.toSatisfy(
      errorCode("IDEMPOTENCY_CONFLICT"),
    );
    await expect(secondPort.lookup(committed.id)).resolves.toBeNull();
    expect(() =>
      port.reserve({
        workspaceId: otherWorkspaceId,
        actorId,
        bytes: 1,
        reservationKey: "upload-reservation-0005",
      }),
    ).toThrow("Storage reservation scope differs");
  });

  it("releases holds idempotently, rejects re-use, and reconciles verified late results idempotently", async () => {
    const released = await port.reserve({
      workspaceId,
      actorId,
      bytes: 2,
      reservationKey: "upload-reservation-0006",
    });
    await port.release(released.id);
    await port.release(released.id);
    expect((await port.lookup(released.id))?.state).toBe("released");
    await expect(port.commit(released.id, 2)).rejects.toSatisfy(
      errorCode("IDEMPOTENCY_CONFLICT"),
    );
    await expect(
      port.reserve({
        workspaceId,
        actorId,
        bytes: 2,
        reservationKey: "upload-reservation-0006",
      }),
    ).rejects.toSatisfy(errorCode("IDEMPOTENCY_CONFLICT"));

    const uncertain = await port.reserve({
      workspaceId,
      actorId,
      bytes: 4,
      reservationKey: "upload-reservation-0007",
    });
    expect((await port.lookup(uncertain.id))?.state).toBe("held");
    const facts = completionFacts({
      workspaceId,
      reservationKey: "upload-reservation-0007",
      evidenceId: "storage-event-1",
      outcome: "committed",
      actualBytes: 4,
    });
    await db.transaction((tx) =>
      quota.reconcileVerifiedUploadInTransaction(tx, facts),
    );
    await db.transaction((tx) =>
      quota.reconcileVerifiedUploadInTransaction(tx, facts),
    );
    expect((await port.lookup(uncertain.id))?.state).toBe("committed");
  });

  it("fails closed when entitlement cap is unavailable", async () => {
    cap = null;
    await expect(
      port.reserve({
        workspaceId,
        actorId,
        bytes: 1,
        reservationKey: "upload-reservation-0008",
      }),
    ).rejects.toSatisfy(errorCode("CONFIGURATION_UNAVAILABLE"));
  });

  it("settles an existing hold after downgrade or lost cap configuration", async () => {
    cap = BigInt(100);
    const isolated = quota.forWorkspace({
      ...context,
      workspaceId: "10000000-0000-4000-8000-000000000009",
    });
    const held = await isolated.reserve({
      workspaceId: "10000000-0000-4000-8000-000000000009",
      actorId,
      bytes: 10,
      reservationKey: "upload-reservation-0009",
    });
    cap = BigInt(5);
    await isolated.commit(held.id, 8);
    expect(await isolated.lookup(held.id)).toMatchObject({
      state: "committed",
      actualBytes: "8",
    });

    cap = BigInt(100);
    const evidenceWorkspace = "10000000-0000-4000-8000-000000000011";
    const evidencePort = quota.forWorkspace({
      ...context,
      workspaceId: evidenceWorkspace,
    });
    const evidenceHold = await evidencePort.reserve({
      workspaceId: evidenceWorkspace,
      actorId,
      bytes: 10,
      reservationKey: "upload-reservation-0011",
    });
    cap = null;
    await db.transaction((tx) =>
      quota.reconcileVerifiedUploadInTransaction(
        tx,
        completionFacts({
          workspaceId: evidenceWorkspace,
          reservationKey: "upload-reservation-0011",
          evidenceId: "storage-event-11",
          outcome: "committed",
          actualBytes: 8,
        }),
      ),
    );
    expect(await evidencePort.lookup(evidenceHold.id)).toMatchObject({
      state: "committed",
      actualBytes: "8",
    });
  });

  it("requires a genuine service capability and rejects foreign or stale provider fences while allowing revoked submitted work to settle once", async () => {
    cap = BigInt(100);
    const terminalWorkspace = "10000000-0000-4000-8000-000000000012";
    const terminalPort = quota.forWorkspace({
      ...context,
      workspaceId: terminalWorkspace,
    });
    const held = await terminalPort.reserve({
      workspaceId: terminalWorkspace,
      actorId,
      bytes: 5,
      reservationKey: "upload-reservation-0012",
    });
    const facts = completionFacts({
      workspaceId: terminalWorkspace,
      reservationKey: "upload-reservation-0012",
      evidenceId: "storage-terminal-event-12",
      outcome: "committed",
      actualBytes: 5,
    });
    const forged = {
      ...facts,
      serviceCapability: { purpose: "creative.jobs.run" } as ServiceCapability,
    };
    await expect(
      db.transaction((tx) =>
        quota.reconcileVerifiedUploadInTransaction(tx, forged),
      ),
    ).rejects.toSatisfy(errorCode("FORBIDDEN"));

    verificationMode = "foreign";
    await expect(
      db.transaction((tx) =>
        quota.reconcileVerifiedUploadInTransaction(tx, facts),
      ),
    ).rejects.toSatisfy(errorCode("FORBIDDEN"));
    verificationMode = "stale";
    await expect(
      db.transaction((tx) =>
        quota.reconcileVerifiedUploadInTransaction(tx, facts),
      ),
    ).rejects.toSatisfy(errorCode("FORBIDDEN"));

    verificationMode = "altered";
    await expect(
      db.transaction((tx) =>
        quota.reconcileVerifiedUploadInTransaction(tx, facts),
      ),
    ).rejects.toSatisfy(errorCode("FORBIDDEN"));

    verificationMode = "valid";
    membershipRevoked = true;
    try {
      await db.transaction((tx) =>
        quota.reconcileVerifiedUploadInTransaction(tx, facts),
      );
      await db.transaction((tx) =>
        quota.reconcileVerifiedUploadInTransaction(tx, facts),
      );
    } finally {
      membershipRevoked = false;
      verificationMode = "valid";
    }
    expect(await terminalPort.lookup(held.id)).toMatchObject({
      state: "committed",
      actualBytes: "5",
    });
    const usage = resultRows<{ used: string; reserved: string }>(
      await rawDb.execute(sql`
      select used::text,reserved::text from billing_occupancy
      where workspace_id=${terminalWorkspace} and meter='storage_bytes'`),
    )[0];
    expect(usage).toEqual({ used: "5", reserved: "0" });
  });

  it("frees committed bytes only with verified deletion evidence and applies it once", async () => {
    cap = BigInt(100);
    const isolated = quota.forWorkspace({
      ...context,
      workspaceId: "10000000-0000-4000-8000-000000000010",
    });
    const deletionWorkspace = "10000000-0000-4000-8000-000000000010";
    const held = await isolated.reserve({
      workspaceId: deletionWorkspace,
      actorId,
      bytes: 6,
      reservationKey: "upload-reservation-0010",
    });
    await isolated.commit(held.id, 6);
    const deleted = completionFacts({
      workspaceId: deletionWorkspace,
      reservationKey: "upload-reservation-0010",
      evidenceId: "storage-delete-event-1",
      outcome: "deleted",
      actualBytes: 6,
    });
    await db.transaction((tx) =>
      quota.reconcileVerifiedUploadInTransaction(tx, deleted),
    );
    await db.transaction((tx) =>
      quota.reconcileVerifiedUploadInTransaction(tx, deleted),
    );
    const usage = resultRows<{ used: string }>(
      await rawDb.execute(
        sql`select used::text from billing_occupancy where workspace_id=${deletionWorkspace} and meter='storage_bytes'`,
      ),
    )[0];
    expect(usage.used).toBe("0");
    expect(await isolated.lookup(held.id)).toMatchObject({
      state: "deleted",
      deletedBytes: "6",
    });
    await expect(isolated.release(held.id)).rejects.toSatisfy(
      errorCode("IDEMPOTENCY_CONFLICT"),
    );
    await expect(
      isolated.reserve({
        workspaceId: deletionWorkspace,
        actorId,
        bytes: 6,
        reservationKey: "upload-reservation-0010",
      }),
    ).rejects.toSatisfy(errorCode("IDEMPOTENCY_CONFLICT"));
    await expect(isolated.commit(held.id, 6)).rejects.toSatisfy(
      errorCode("IDEMPOTENCY_CONFLICT"),
    );
    await expect(
      db.transaction((tx) =>
        quota.reconcileVerifiedUploadInTransaction(tx, {
          ...deleted,
          evidenceId: "late-recreate-event",
          outcome: "committed",
          actualBytes: 6,
        }),
      ),
    ).rejects.toSatisfy(errorCode("RECONCILIATION_PENDING"));
    await expect(
      db.transaction((tx) =>
        quota.reconcileVerifiedUploadInTransaction(tx, {
          ...deleted,
          evidenceId: "storage-delete-event-2",
        }),
      ),
    ).rejects.toSatisfy(errorCode("IDEMPOTENCY_CONFLICT"));
  });
});
