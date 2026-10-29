import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { userId } from "@/modules/identity/domain/ids";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(() => {
    throw new Error("requireWorkspaceInTransaction must use its tx argument");
  }),
}));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));

const database = new PGlite();
const ownerId = "10000000-0000-4000-8000-000000000041";
const outsiderId = "10000000-0000-4000-8000-000000000042";
const workspace = "20000000-0000-4000-8000-000000000041";
const ownerActor = {
  userId: userId(ownerId),
  clerkUserId: "user_tx_owner",
  sessionId: "session_tx_owner",
} as Actor;
const outsiderActor = {
  userId: userId(outsiderId),
  clerkUserId: "user_tx_outsider",
  sessionId: "session_tx_outsider",
} as Actor;
let applicationDb: AppDb;

async function migrate(name: string) {
  const contents = await readFile(
    new URL(`../../../drizzle/${name}`, import.meta.url),
    "utf8",
  );
  await database.exec(contents);
}

describe("requireWorkspaceInTransaction", () => {
  beforeAll(async () => {
    await migrate("0000_create_users.sql");
    await migrate("0001_sudden_salo.sql");
    await migrate("0003_identity_foundation.sql");
    applicationDb = drizzle(database, { schema }) as unknown as AppDb;
    await database.query(
      "insert into users (id,clerk_user_id,email) values ($1,'user_tx_owner','tx-owner@example.test'),($2,'user_tx_outsider','tx-outsider@example.test')",
      [ownerId, outsiderId],
    );
    await database.transaction(async (tx) => {
      await tx.query(
        "insert into identity_workspaces (id,name,owner_user_id) values ($1,'Transaction workspace',$2)",
        [workspace, ownerId],
      );
      await tx.query(
        "insert into identity_memberships (workspace_id,user_id) values ($1,$2)",
        [workspace, ownerId],
      );
    });
  });
  afterAll(async () => database.close());

  it("checks current membership and owner role using the supplied transaction and locks first", async () => {
    await applicationDb.transaction(async (rawTx) => {
      const tx = rawTx as AppTx;
      const execute = vi.spyOn(tx, "execute");
      const context = await requireWorkspaceInTransaction(
        tx,
        ownerActor,
        workspace,
        "owner",
      );
      expect(context).toMatchObject({ workspaceId: workspace, role: "owner" });
      expect(execute).toHaveBeenCalledTimes(1);
      const lockQuery = new PgDialect().sqlToQuery(
        execute.mock.calls[0]?.[0] as SQL,
      );
      expect(lockQuery.sql.toLowerCase()).toContain("for update");
      await expect(
        requireWorkspaceInTransaction(tx, outsiderActor, workspace),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
});
