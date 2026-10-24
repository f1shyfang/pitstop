import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const connectionString = process.env.TEST_DATABASE_URL_UNPOOLED;
const native = describe.skipIf(!connectionString)(
  "identity foundation on isolated native PostgreSQL",
  () => {
    let admin: ReturnType<typeof postgres>;
    let db: ReturnType<typeof postgres>;
    const schema = `identity_test_${crypto.randomUUID().replaceAll("-", "")}`;
    const owner = "10000000-0000-4000-8000-000000000001";
    const firstLegacy = "10000000-0000-4000-8000-000000000011";
    const secondLegacy = "10000000-0000-4000-8000-000000000012";
    const linked = "10000000-0000-4000-8000-000000000013";
    beforeAll(async () => {
      const url = new URL(connectionString!);
      if (
        /neon\.tech$/i.test(url.hostname) ||
        /production|prod/i.test(url.pathname)
      )
        throw new Error(
          "Native identity tests require the isolated TEST_DATABASE_URL_UNPOOLED database.",
        );
      admin = postgres(connectionString!, {
        max: 1,
        prepare: false,
        connect_timeout: 10,
      });
      await admin.unsafe(`create schema "${schema}"`);
      db = postgres(connectionString!, {
        max: 4,
        prepare: false,
        connect_timeout: 10,
        connection: {
          search_path: schema,
          statement_timeout: 10_000,
          lock_timeout: 5_000,
        },
      });
      const read = (name: string) =>
        readFile(
          new URL(`../../../../drizzle/${name}`, import.meta.url),
          "utf8",
        );
      await runMigration(await read("0000_create_users.sql"));
      await runMigration(await read("0001_sudden_salo.sql"));
      await db`insert into users (id,email) values (${firstLegacy},'legacy@example.test'),(${secondLegacy},'legacy@example.test')`;
      let migration = await read("0002_identity_foundation.sql");
      migration = migration.replaceAll('"public".', `"${schema}".`);
      await runMigration(migration);
      await db`insert into users (id,clerk_user_id,email) values (${owner},'user_owner_test','owner@example.test')`;
    }, 30_000);
    async function runMigration(sqlText: string) {
      for (const statement of sqlText
        .split(/-->\s*statement-breakpoint/g)
        .map((part) => part.trim())
        .filter(Boolean))
        await db.unsafe(statement);
    }
    afterAll(async () => {
      if (db) await db.end({ timeout: 5 });
      if (admin) {
        await admin.unsafe(`drop schema if exists "${schema}" cascade`);
        await admin.end({ timeout: 5 });
      }
    });

    it("preserves unclaimed duplicate-email UUID rows without linking a Clerk subject", async () => {
      const legacy = await Promise.all(
        [firstLegacy, secondLegacy].map(
          (id) => db`select id,email,clerk_user_id from users where id=${id}`,
        ),
      );
      expect(legacy.flat()).toHaveLength(2);
      expect(legacy.flat().map((r) => r.clerk_user_id)).toEqual([null, null]);
      const inserted =
        await db`insert into users (id,clerk_user_id,email) values (${linked},'user_legacy_collision','legacy@example.test') returning id`;
      expect(inserted[0].id).toBe(linked);
      const replay =
        await db`insert into users (clerk_user_id,email) values ('user_legacy_collision','new@example.test') on conflict (clerk_user_id) do update set email=excluded.email returning id`;
      expect(replay[0].id).toBe(linked);
      expect(
        await db`select id from users where email='legacy@example.test'`,
      ).toHaveLength(3);
    });

    it("enforces deferred owner membership and composite tenant membership preferences", async () => {
      const workspace = "20000000-0000-4000-8000-000000000001";
      await db.begin(async (tx) => {
        await tx`insert into identity_workspaces (id,name,owner_user_id) values (${workspace},'Owner workspace',${owner})`;
        await tx`insert into identity_memberships (workspace_id,user_id) values (${workspace},${owner})`;
        await tx`insert into identity_workspace_preferences (workspace_id) values (${workspace})`;
      });
      const missingMembership = "20000000-0000-4000-8000-000000000002";
      await expect(
        db.begin(
          async (tx) =>
            tx`insert into identity_workspaces (id,name,owner_user_id) values (${missingMembership},'Invalid workspace',${owner})`,
        ),
      ).rejects.toMatchObject({ code: "23503" });
      await expect(
        db`insert into identity_member_preferences (workspace_id,user_id) values (${workspace},${firstLegacy})`,
      ).rejects.toMatchObject({ code: "23503" });
    });

    it("serializes duplicate actor operation keys across independent connections", async () => {
      const operation = "30000000-0000-4000-8000-000000000001";
      await db`insert into identity_preferences (user_id) values (${owner}) on conflict do nothing`;
      const second = postgres(connectionString!, {
        max: 1,
        prepare: false,
        connect_timeout: 10,
        connection: {
          search_path: schema,
          statement_timeout: 10_000,
          lock_timeout: 5_000,
        },
      });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let ready = 0;
      let both!: () => void;
      const joined = new Promise<void>((resolve) => {
        both = resolve;
      });
      const create = (client: ReturnType<typeof postgres>) =>
        client.begin(async (tx) => {
          ready++;
          if (ready === 2) both();
          await gate;
          await tx`select user_id from identity_preferences where user_id=${owner} for update`;
          const [prior] =
            await tx`select result_workspace_id from identity_operations where actor_user_id=${owner} and operation_id=${operation}`;
          if (prior?.result_workspace_id)
            return prior.result_workspace_id as string;
          const [workspace] =
            await tx`insert into identity_workspaces (name,owner_user_id) values ('Concurrent key workspace',${owner}) returning id`;
          await tx`insert into identity_memberships (workspace_id,user_id) values (${workspace.id},${owner})`;
          await tx`insert into identity_operations (actor_user_id,operation_id,payload_hash,result_workspace_id) values (${owner},${operation},'same-payload',${workspace.id})`;
          return workspace.id as string;
        });
      const left = create(db),
        right = create(second);
      await joined;
      release();
      const results = await Promise.all([left, right]);
      expect(results[0]).toBe(results[1]);
      expect(
        await db`select id from identity_workspaces where name='Concurrent key workspace'`,
      ).toHaveLength(1);
      expect(
        await db`select id from identity_operations where actor_user_id=${owner} and operation_id=${operation}`,
      ).toHaveLength(1);
      await second.end({ timeout: 5 });
    });
  },
);
void native;
