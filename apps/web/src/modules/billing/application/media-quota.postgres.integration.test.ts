import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BillingDatabase } from "./credit-ledger";
import {
  createBillingOccupancyMediaStorageAdapter,
  createMediaQuota,
} from "./media-quota";

const testUrl = process.env.TEST_DATABASE_URL;
const describeDatabase = testUrl ? describe : describe.skip;
function resultRows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}

describeDatabase("media quota native PostgreSQL competing sessions", () => {
  const schema = `media_quota_test_${randomUUID().replaceAll("-", "")}`;
  let admin: ReturnType<typeof postgres>;
  let clientA: ReturnType<typeof postgres>;
  let clientB: ReturnType<typeof postgres>;
  let dbA: ReturnType<typeof drizzle>;
  let dbB: ReturnType<typeof drizzle>;
  let workspaceId = "";
  const accountId = randomUUID();
  const actorId = `actor_${randomUUID()}`;
  const context = {
    actorId,
    workspaceId: "",
    role: "owner" as const,
    membershipVersion: "1",
    ownershipVersion: "1",
  };

  beforeAll(async () => {
    if (!testUrl) return;
    const url = new URL(testUrl);
    const dbName = decodeURIComponent(url.pathname.slice(1));
    if (
      !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname) ||
      !(
        dbName === "slowlane_backend_20261025" ||
        /^slowlane_test_[a-zA-Z0-9_]+$/.test(dbName) ||
        dbName === "billing_test"
      )
    )
      throw new Error(
        "TEST_DATABASE_URL must point to the approved isolated local Slowlane test database",
      );
    admin = postgres(testUrl, { max: 1 });
    await admin.unsafe(`create schema ${schema}`);
    const scopedUrl = new URL(testUrl);
    scopedUrl.searchParams.set("options", `-c search_path=${schema}`);
    clientA = postgres(scopedUrl.toString(), { max: 1 });
    clientB = postgres(scopedUrl.toString(), { max: 1 });
    await clientA.unsafe("CREATE TABLE billing_accounts (id uuid PRIMARY KEY)");
    await clientA`INSERT INTO billing_accounts(id) VALUES (${accountId})`;
    await clientA.unsafe(`CREATE TABLE billing_occupancy (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id text NOT NULL, account_id uuid,
      meter varchar(48) NOT NULL, used bigint NOT NULL DEFAULT 0 CHECK(used>=0),
      reserved bigint NOT NULL DEFAULT 0 CHECK(reserved>=0), version integer NOT NULL DEFAULT 1,
      UNIQUE(workspace_id,meter)
    )`);
    await clientA.unsafe(
      await readFile(
        "src/modules/billing/infrastructure/media-quota.sql",
        "utf8",
      ),
    );
    dbA = drizzle(clientA);
    dbB = drizzle(clientB);
    workspaceId = randomUUID();
  }, 30_000);

  afterAll(async () => {
    if (clientA) await clientA.end();
    if (clientB) await clientB.end();
    if (admin) {
      await admin.unsafe(`drop schema if exists ${schema} cascade`);
      await admin.end();
    }
  });

  it("allows only one of two independent sessions to claim the remaining storage bytes", async () => {
    const auth = {
      lockAuthorizedBillingScope: async () => ({
        accountId,
        linkId: "link",
        linkVersion: "1",
      }),
      authorizeOperation: async () => {},
    };
    const entitlements = { resolveStorageCap: async () => BigInt(10) };
    const evidence = {
      verifyAndAuditTerminalUpload: async (
        _tx: unknown,
        facts: {
          operationId: string;
          workspaceId: string;
          initiatorUserId: string;
          providerRequestId: string;
          leaseToken: string;
          fenceVersion: number;
          evidenceId: string;
          authority: string;
          outcome: "committed" | "released" | "deleted";
          actualBytes?: bigint | number | string;
          uploadId: string;
        },
      ) => ({
        operationId: facts.operationId,
        workspaceId: facts.workspaceId,
        initiatorUserId: facts.initiatorUserId,
        uploadId: facts.uploadId,
        accountId,
        providerRequestId: facts.providerRequestId,
        leaseToken: facts.leaseToken,
        fenceVersion: facts.fenceVersion,
        evidenceId: facts.evidenceId,
        authority: facts.authority,
        outcome: facts.outcome,
        actualBytes:
          facts.actualBytes === undefined
            ? null
            : BigInt(facts.actualBytes).toString(),
        auditId: `audit:${facts.evidenceId}`,
      }),
    };
    const a = createMediaQuota(
      dbA as unknown as BillingDatabase,
      auth,
      entitlements,
      evidence,
      createBillingOccupancyMediaStorageAdapter(),
    ).forWorkspace({ ...context, workspaceId });
    const b = createMediaQuota(
      dbB as unknown as BillingDatabase,
      auth,
      entitlements,
      evidence,
      createBillingOccupancyMediaStorageAdapter(),
    ).forWorkspace({ ...context, workspaceId });
    const results = await Promise.allSettled([
      a.reserve({
        workspaceId,
        actorId,
        bytes: 7,
        reservationKey: "pg-media-quota-key-0001",
      }),
      b.reserve({
        workspaceId,
        actorId,
        bytes: 7,
        reservationKey: "pg-media-quota-key-0002",
      }),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    const winning = results.find(
      (result): result is PromiseFulfilledResult<{ id: string }> =>
        result.status === "fulfilled",
    );
    if (!winning)
      throw new Error("Expected one successful competing reservation");
    await a.commit(winning.value.id, 9);
    await b.commit(winning.value.id, 9);
    await expect(b.commit(winning.value.id, 8)).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
    });

    const duplicates = await Promise.all([
      a.reserve({
        workspaceId,
        actorId,
        bytes: 1,
        reservationKey: "pg-media-quota-duplicate-0001",
      }),
      b.reserve({
        workspaceId,
        actorId,
        bytes: 1,
        reservationKey: "pg-media-quota-duplicate-0001",
      }),
    ]);
    expect(duplicates[0]?.id).toBe(duplicates[1]?.id);
    await expect(
      b.reserve({
        workspaceId,
        actorId,
        bytes: 2,
        reservationKey: "pg-media-quota-duplicate-0001",
      }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    const usage = resultRows<{ used: string; reserved: string }>(
      await dbA.execute(
        sql`select used::text,reserved::text from billing_occupancy where workspace_id=${workspaceId} and meter='storage_bytes'`,
      ),
    );
    expect(usage[0]).toEqual({ used: "9", reserved: "1" });
  });
});
