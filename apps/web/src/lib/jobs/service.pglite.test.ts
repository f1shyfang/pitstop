import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { AppDb, AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import {
  assertServiceWorkspaceSettlementContext,
  requireServiceWorkspaceSettlementInTransaction,
  serviceCapabilityForCli,
} from "./service";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(() => {
    throw new Error("settlement authorization must use its supplied tx");
  }),
}));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));

const database = new PGlite();
const ownerId = "10000000-0000-4000-8000-000000000071";
const removedUserId = "10000000-0000-4000-8000-000000000072";
const workspaceId = "20000000-0000-4000-8000-000000000071";
const locator = {
  workspaceId,
  initiatorUserId: removedUserId,
  operationId: "30000000-0000-4000-8000-000000000071",
  requestId: "40000000-0000-4000-8000-000000000071",
  attemptId: "50000000-0000-4000-8000-000000000071",
  outboxId: "60000000-0000-4000-8000-000000000071",
} as const;
let applicationDb: AppDb;

async function migrate(name: string) {
  const contents = await readFile(
    new URL(`../../../drizzle/${name}`, import.meta.url),
    "utf8",
  );
  await database.exec(contents);
}

describe("Planning existing-effect settlement Identity context on PGlite", () => {
  beforeAll(async () => {
    await migrate("0000_create_users.sql");
    await migrate("0001_sudden_salo.sql");
    await migrate("0003_identity_foundation.sql");
    applicationDb = drizzle(database, { schema }) as unknown as AppDb;
    await database.query(
      "insert into users (id,clerk_user_id,email) values ($1,'settlement_owner','settlement-owner@example.test'),($2,'settlement_removed','settlement-removed@example.test')",
      [ownerId, removedUserId],
    );
    await database.transaction(async (tx) => {
      await tx.query(
        "insert into identity_workspaces (id,name,owner_user_id) values ($1,'Settlement workspace',$2)",
        [workspaceId, ownerId],
      );
      await tx.query(
        "insert into identity_memberships (workspace_id,user_id) values ($1,$2)",
        [workspaceId, ownerId],
      );
    });
    // The original initiator has no current membership row.
  });
  afterAll(async () => database.close());
  afterEach(() => vi.unstubAllEnvs());

  it("locks an existing workspace and accepts the original actor locator without current membership", async () => {
    vi.stubEnv(
      "INTERNAL_JOB_TOKEN",
      "synthetic-settlement-test-token-0123456789",
    );
    vi.stubEnv("INTERNAL_JOB_SCOPES", "planning.jobs.run");
    const capability = serviceCapabilityForCli("planning.jobs.run");

    await applicationDb.transaction(async (rawTx) => {
      const tx = rawTx as AppTx;
      const execute = vi.spyOn(tx, "execute");
      const context = await requireServiceWorkspaceSettlementInTransaction(
        tx,
        capability,
        locator,
      );
      expect(context).toMatchObject({
        authority: "planning-existing-effect-settlement-v1",
        ...locator,
      });
      expect("role" in context).toBe(false);
      expect(execute).toHaveBeenCalledTimes(1);
      const lockQuery = new PgDialect().sqlToQuery(
        execute.mock.calls[0]?.[0] as SQL,
      );
      expect(lockQuery.sql.toLowerCase()).toContain("for update");
      assertServiceWorkspaceSettlementContext(tx, context, locator);
      expect(mocks.getDb).not.toHaveBeenCalled();
    });
  });

  it("rejects a missing workspace and a context from another transaction", async () => {
    vi.stubEnv(
      "INTERNAL_JOB_TOKEN",
      "synthetic-settlement-test-token-0123456789",
    );
    vi.stubEnv("INTERNAL_JOB_SCOPES", "planning.jobs.run");
    const capability = serviceCapabilityForCli("planning.jobs.run");
    const missing = {
      ...locator,
      workspaceId: "20000000-0000-4000-8000-000000000099",
    };

    await expect(
      applicationDb.transaction((tx) =>
        requireServiceWorkspaceSettlementInTransaction(
          tx as AppTx,
          capability,
          missing,
        ),
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    let escaped:
      | Awaited<
          ReturnType<typeof requireServiceWorkspaceSettlementInTransaction>
        >
      | undefined;
    await applicationDb.transaction(async (tx) => {
      escaped = await requireServiceWorkspaceSettlementInTransaction(
        tx as AppTx,
        capability,
        locator,
      );
    });
    await applicationDb.transaction(async (tx) => {
      expect(() =>
        assertServiceWorkspaceSettlementContext(
          tx as AppTx,
          escaped as NonNullable<typeof escaped>,
          locator,
        ),
      ).toThrowError();
    });
  });
});
