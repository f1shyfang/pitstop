import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import { queryInTransaction } from "@/lib/db/query";
import * as schema from "@/lib/db/schema";
import {
  bindDatasetWorkspaceWithDb,
  resolveDatasetBindingInTransaction,
} from "../application/dataset-bindings";
import { userId } from "../domain/ids";

const connection = process.env.TEST_DATABASE_URL_UNPOOLED;
async function createLegacyWorkspaceFixture(
  db: AppDb,
  actor: Actor,
  name: string,
) {
  return db.transaction(async (tx) => {
    await tx
      .insert(schema.identityPreferences)
      .values({ userId: actor.userId })
      .onConflictDoNothing();
    const [workspace] = await tx
      .insert(schema.identityWorkspaces)
      .values({ name, ownerUserId: actor.userId })
      .returning({ id: schema.identityWorkspaces.id });
    await tx.insert(schema.identityMemberships).values({
      workspaceId: workspace.id,
      userId: actor.userId,
    });
    await tx.insert(schema.identityWorkspacePreferences).values({
      workspaceId: workspace.id,
    });
    await tx.insert(schema.identityMemberPreferences).values({
      workspaceId: workspace.id,
      userId: actor.userId,
    });
    return workspace;
  });
}

describe.skipIf(!connection)(
  "Identity/Dataset bridge on isolated native PostgreSQL",
  () => {
    let client: ReturnType<typeof postgres>,
      admin: ReturnType<typeof postgres>,
      db: AppDb;
    const namespace = `bridge_${randomUUID().replaceAll("-", "")}`;
    const owner = {
      userId: userId(randomUUID()),
      clerkUserId: "user_bridge_owner",
      sessionId: "session",
    } as Actor;
    const member = {
      userId: userId(randomUUID()),
      clerkUserId: "user_bridge_member",
      sessionId: "session",
    } as Actor;
    const outsider = {
      userId: userId(randomUUID()),
      clerkUserId: "user_bridge_outsider",
      sessionId: "session",
    } as Actor;
    const dataset = randomUUID(),
      raceDataset = randomUUID();
    let workspace: string, otherWorkspace: string;
    const migrate = (sql: string) =>
      client.unsafe(sql.replaceAll('"public".', `"${namespace}".`));
    const read = (name: string) =>
      readFile(new URL(`../../../../drizzle/${name}`, import.meta.url), "utf8");
    beforeAll(async () => {
      if (!connection) throw new Error("Explicit isolated database required");
      const url = new URL(connection);
      if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
        throw new Error("Bridge tests require a local disposable database");
      admin = postgres(connection, { max: 1, prepare: false });
      await admin.unsafe(`create schema "${namespace}"`);
      client = postgres(connection, {
        max: 4,
        prepare: false,
        connection: {
          search_path: namespace,
          application_name: namespace,
          lock_timeout: 5000,
          statement_timeout: 10000,
        },
      });
      await migrate(await read("0000_create_users.sql"));
      await migrate(await read("0001_sudden_salo.sql"));
      const datasetDDL = await read("0002_wakeful_mongu.sql");
      for (const table of ["dataset_workspaces", "dataset_memberships"]) {
        const match = new RegExp(
          `CREATE TABLE "${table}" \\([\\s\\S]*?\\n\\);`,
        ).exec(datasetDDL);
        if (!match) throw new Error("Missing owned Dataset DDL");
        await migrate(match[0]);
      }
      const fk = datasetDDL
        .split("--> statement-breakpoint")
        .find((sql) =>
          sql.includes('ALTER TABLE "dataset_memberships" ADD CONSTRAINT'),
        );
      if (!fk) throw new Error("Missing Dataset membership constraint");
      await migrate(fk);
      await migrate(await read("0003_identity_foundation.sql"));
      await migrate(await read("0004_identity_dataset_bridge.sql"));
      await migrate(
        "ALTER TABLE identity_operations ADD COLUMN purpose varchar(32) NOT NULL DEFAULT 'workspace_create'",
      );
      db = drizzle(client, { schema });
      for (const actor of [owner, member, outsider])
        await client`insert into users(id,clerk_user_id) values (${actor.userId},${actor.clerkUserId})`;
      workspace = (
        await createLegacyWorkspaceFixture(db, owner, "Identity workspace")
      ).id;
      otherWorkspace = (
        await createLegacyWorkspaceFixture(
          db,
          owner,
          "Another identity workspace",
        )
      ).id;
      await client`insert into identity_memberships(workspace_id,user_id) values (${workspace},${member.userId})`;
      await client`insert into dataset_workspaces(id,name) values (${dataset},'Existing Dataset'),(${raceDataset},'Race Dataset')`;
      await client`insert into dataset_memberships(workspace_id,user_id,role) values (${dataset},${owner.clerkUserId},'administrator'),(${dataset},${member.clerkUserId},'consumer'),(${raceDataset},${owner.clerkUserId},'administrator')`;
    }, 30000);
    afterAll(async () => {
      await client?.end();
      if (admin) {
        await admin.unsafe(`drop schema if exists "${namespace}" cascade`);
        await admin.end();
      }
    });

    it("does not auto-link names or IDs; requires explicit dual-domain approval", async () => {
      await expect(
        db.transaction((tx) =>
          resolveDatasetBindingInTransaction(tx, owner, workspace),
        ),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        bindDatasetWorkspaceWithDb(db, member, workspace, {
          datasetWorkspaceId: dataset,
          expectedVersion: 0,
          enabled: true,
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      const bound = await bindDatasetWorkspaceWithDb(db, owner, workspace, {
        datasetWorkspaceId: dataset,
        expectedVersion: 0,
        enabled: true,
      });
      expect(bound).toMatchObject({
        workspaceId: workspace,
        datasetWorkspaceId: dataset,
        version: 1,
        enabled: true,
      });
      expect(
        (
          await db.transaction((tx) =>
            resolveDatasetBindingInTransaction(tx, member, workspace),
          )
        ).datasetRole,
      ).toBe("consumer");
      await expect(
        bindDatasetWorkspaceWithDb(db, owner, otherWorkspace, {
          datasetWorkspaceId: dataset,
          expectedVersion: 0,
          enabled: true,
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    });
    it("denies foreign actors, forged Clerk mappings and stale writes without partial audit", async () => {
      await expect(
        db.transaction((tx) =>
          resolveDatasetBindingInTransaction(tx, outsider, workspace),
        ),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        db.transaction((tx) =>
          resolveDatasetBindingInTransaction(
            tx,
            { ...owner, clerkUserId: outsider.clerkUserId },
            workspace,
          ),
        ),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      const [before] =
        await client`select count(*)::int as n from identity_audit_events where action='identity.dataset_binding.updated'`;
      await expect(
        bindDatasetWorkspaceWithDb(db, owner, workspace, {
          datasetWorkspaceId: dataset,
          expectedVersion: 0,
          enabled: false,
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      const [after] =
        await client`select count(*)::int as n from identity_audit_events where action='identity.dataset_binding.updated'`;
      expect(after.n).toBe(before.n);
    });
    it("sees uncommitted permission revocation through the supplied AppTx and rolls it back", async () => {
      await expect(
        db.transaction(async (tx) => {
          const query = queryInTransaction(tx);
          await query.query(
            "UPDATE dataset_memberships SET enabled=false WHERE workspace_id=$1 AND user_id=$2",
            [dataset, owner.clerkUserId],
          );
          await expect(
            resolveDatasetBindingInTransaction(tx, owner, workspace),
          ).rejects.toMatchObject({ code: "NOT_FOUND" });
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      expect(
        (
          await db.transaction((tx) =>
            resolveDatasetBindingInTransaction(tx, owner, workspace),
          )
        ).bindingVersion,
      ).toBe(1);
    });
    it("allows revocation after Dataset authority loss but cannot grant access again", async () => {
      await client`update dataset_memberships set enabled=false where workspace_id=${dataset} and user_id=${owner.clerkUserId}`;
      expect(
        (
          await bindDatasetWorkspaceWithDb(db, owner, workspace, {
            datasetWorkspaceId: dataset,
            expectedVersion: 1,
            enabled: false,
          })
        ).version,
      ).toBe(2);
      await expect(
        bindDatasetWorkspaceWithDb(db, owner, workspace, {
          datasetWorkspaceId: dataset,
          expectedVersion: 2,
          enabled: true,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await client`update dataset_memberships set enabled=true where workspace_id=${dataset} and user_id=${owner.clerkUserId}`;
      await bindDatasetWorkspaceWithDb(db, owner, workspace, {
        datasetWorkspaceId: dataset,
        expectedVersion: 2,
        enabled: true,
      });
    });
    it("serializes competing active bindings using real independent connections", async () => {
      const third = (await createLegacyWorkspaceFixture(db, owner, "Race one"))
        .id;
      const fourth = (await createLegacyWorkspaceFixture(db, owner, "Race two"))
        .id;
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked!: () => void;
      const ready = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const blocker = admin.begin(async (tx) => {
        await tx.unsafe(
          'select id from "' +
            namespace +
            '".dataset_workspaces where id=$1 for update',
          [raceDataset],
        );
        locked();
        await held;
      });
      await ready;
      const pending = [third, fourth].map((id) =>
        bindDatasetWorkspaceWithDb(db, owner, id, {
          datasetWorkspaceId: raceDataset,
          expectedVersion: 0,
          enabled: true,
        }),
      );
      let waiters = 0;
      try {
        for (let i = 0; i < 100; i++) {
          const [row] =
            await client`select count(*)::int as n from pg_stat_activity where application_name=${namespace} and wait_event_type='Lock'`;
          waiters = row.n;
          if (waiters >= 2) break;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      } finally {
        release();
        await blocker;
      }
      const results = await Promise.allSettled(pending);
      expect(waiters).toBe(2);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    });
    it("preserves arrays, Dates, JSON and quoted placeholders on the actual postgres.js/Drizzle path", async () => {
      await db.transaction(async (tx) => {
        const [result] = await queryInTransaction(tx).query<{
          items: string[];
          at: string;
          payload: { safe: boolean };
          literal: string;
          tagged: string;
        }>(
          "select $1::text[] as items,$2::timestamptz as at,$3::jsonb as payload,'$1' as literal,$$not $2$$ as tagged",
          [
            ["alpha", "beta"],
            new Date("2026-10-29T10:00:00Z"),
            JSON.stringify({ safe: true }),
          ],
        );
        expect(result.items).toEqual(["alpha", "beta"]);
        expect(new Date(result.at).toISOString()).toBe(
          "2026-10-29T10:00:00.000Z",
        );
        expect(result.payload).toEqual({ safe: true });
        expect(result.literal).toBe("$1");
        expect(result.tagged).toBe("not $2");
      });
    });
  },
);
