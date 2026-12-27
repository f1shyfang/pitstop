import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import * as schemaExports from "@/lib/db/schema";
import { installPilotPolicyInTransaction } from "@/modules/billing/application/pilot-service";
import { identityNativeTarget } from "./identity-native.test-fixture";

vi.mock("@/lib/auth/actor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/actor")>();
  return { ...actual, requireActor: vi.fn() };
});

const canonical = identityNativeTarget();
const connectionString =
  canonical?.raw ?? process.env.PILOT_IDENTITY_WORKSPACE_TEST_DATABASE_URL;
const native = describe.skipIf(!connectionString)(
  "pilot create rollback on policy and late collector persistence failures",
  () => {
    const schema = `pilot_failure_${randomUUID().replaceAll("-", "")}`;
    let admin: ReturnType<typeof postgres>;
    let schemaCreated = false;
    let db: ReturnType<typeof postgres>;
    let actorModule: typeof import("@/lib/auth/actor");
    let closeDb: typeof import("@/lib/db").closeDb;
    let post: typeof import("@/app/api/identity/workspaces/route").POST;
    let actor: Actor;
    let oldDatabaseUrl: string | undefined;
    let oldDatabaseUrlUnpooled: string | undefined;
    let oldAppOrigin: string | undefined;

    beforeAll(async () => {
      oldDatabaseUrl = process.env.DATABASE_URL;
      oldDatabaseUrlUnpooled = process.env.DATABASE_URL_UNPOOLED;
      oldAppOrigin = process.env.APP_ORIGIN;
      if (!connectionString)
        throw new Error("Missing explicit test database URL.");
      const url = new URL(connectionString);
      const database = url.pathname.slice(1);
      if (
        !/^test_[a-z0-9_]+$/i.test(database) ||
        !["127.0.0.1", "::1", "localhost"].includes(url.hostname)
      )
        throw new Error(
          "Failure tests require an explicit loopback test_ database.",
        );
      admin = postgres(connectionString, {
        max: 1,
        prepare: false,
        connect_timeout: 10,
      });
      if (canonical) await canonical.attest(admin);
      else {
        const [identity] = await admin<
          {
            database: string;
            role: string;
            address: string;
            port: number;
            oid: string;
          }[]
        >`
        select current_database() as database, current_user as role,
               host(inet_server_addr()) as address, inet_server_port() as port,
               (select oid from pg_database where datname=current_database())::text as oid
      `;
        if (
          identity.database !== database ||
          identity.role !== decodeURIComponent(url.username) ||
          !["127.0.0.1", "::1"].includes(identity.address) ||
          identity.port !== Number(url.port) ||
          (database === "test_identitycanonical_20261105" &&
            (identity.role !== "backend_test" ||
              identity.port !== 55484 ||
              identity.oid !== "126576"))
        )
          throw new Error(
            `Unexpected canonical test database identity: ${JSON.stringify(identity)}`,
          );
      }
      const extensions = await admin<{ extname: string; schema: string }[]>`
        select e.extname,n.nspname as schema from pg_extension e join pg_namespace n on n.oid=e.extnamespace
         where e.extname in ('vector','pgcrypto')
      `;
      if (
        !["vector", "pgcrypto"].every((name) =>
          extensions.some(
            (row) => row.extname === name && row.schema === "public",
          ),
        )
      )
        throw new Error(
          "Canonical fixture database must already provide public vector and pgcrypto.",
        );

      await admin.unsafe(`create schema "${schema}"`);
      schemaCreated = true;
      db = postgres(connectionString, {
        max: 3,
        prepare: false,
        connect_timeout: 10,
        connection: {
          search_path: `${schema},public`,
          statement_timeout: 10_000,
          lock_timeout: 5_000,
        },
      });
      const read = (name: string) =>
        readFile(
          new URL(`../../../../drizzle/${name}`, import.meta.url),
          "utf8",
        );
      const journal = JSON.parse(
        await readFile(
          new URL("../../../../drizzle/meta/_journal.json", import.meta.url),
          "utf8",
        ),
      ) as { entries: Array<{ tag: string }> };
      const migrations = await Promise.all(
        journal.entries.map(async ({ tag }) => read(`${tag}.sql`)),
      );
      for (const migration of migrations) {
        const scoped = migration
          .replaceAll('"public".', `"${schema}".`)
          .replaceAll("public.", `"${schema}".`);
        await db.begin(async (tx) => {
          for (const statement of scoped
            .split(/-->\s*statement-breakpoint/g)
            .map((part) => part.trim())
            .filter(Boolean)) {
            // Keep the canonical table/schema, while making its reviewed
            // application-installed policy intentionally absent for case one.
            if (/^INSERT INTO .*billing_pilot_policies\(/i.test(statement))
              continue;
            await tx.unsafe(statement);
          }
        });
      }
      const appUrl = new URL(connectionString);
      appUrl.searchParams.set("options", `-c search_path=${schema},public`);

      process.env.DATABASE_URL = appUrl.toString();
      delete process.env.DATABASE_URL_UNPOOLED;
      process.env.APP_ORIGIN = "http://localhost:3000";
      const actorId = randomUUID();
      const clerkUserId = `user_pilot_failure_${randomUUID()}`;
      await db`insert into users(id,clerk_user_id,email) values (${actorId},${clerkUserId},${`${clerkUserId}@example.test`})`;
      actor = {
        userId: actorId as Actor["userId"],
        clerkUserId,
        sessionId: randomUUID(),
      } as Actor;
      actorModule = await import("@/lib/auth/actor");
      vi.mocked(actorModule.requireActor).mockResolvedValue(actor);
      ({ POST: post } = await import("@/app/api/identity/workspaces/route"));
      const appDb = await import("@/lib/db");
      closeDb = appDb.closeDb;
      const [session] = await appDb
        .getDb()
        .execute(sql`select current_schema() as namespace`);
      expect(session.namespace).toBe(schema);
    }, 60_000);

    afterAll(async () => {
      if (closeDb) await closeDb();
      if (db) await db.end({ timeout: 5 });
      if (admin) {
        try {
          if (schemaCreated)
            await admin.unsafe(`drop schema if exists "${schema}" cascade`);
        } finally {
          await admin.end({ timeout: 5 });
        }
      }
      if (oldDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = oldDatabaseUrl;
      if (oldDatabaseUrlUnpooled === undefined)
        delete process.env.DATABASE_URL_UNPOOLED;
      else process.env.DATABASE_URL_UNPOOLED = oldDatabaseUrlUnpooled;
      if (oldAppOrigin === undefined) delete process.env.APP_ORIGIN;
      else process.env.APP_ORIGIN = oldAppOrigin;
    });

    function request(name: string, operationId = randomUUID()) {
      return post(
        new Request("http://localhost/api/identity/workspaces", {
          method: "POST",
          headers: {
            origin: "http://localhost:3000",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify({ name, operationId }),
        }),
      );
    }

    it("fails closed on a missing installed pilot policy and rolls Identity writes back", async () => {
      expect(
        await db`select policy_version from billing_pilot_policies`,
      ).toHaveLength(0);
      const name = `missing policy ${randomUUID()}`;
      const response = await request(name);
      expect(response.status).toBe(503);
      const facts = await db<
        {
          workspaces: number;
          operations: number;
          audits: number;
          grants: number;
          slots: number;
        }[]
      >`
        select
          (select count(*)::int from identity_workspaces where owner_user_id=${actor.userId} and name=${name}) as workspaces,
          (select count(*)::int from identity_operations where actor_user_id=${actor.userId}) as operations,
          (select count(*)::int from identity_audit_events where actor_user_id=${actor.userId} and action='identity.workspace.created') as audits,
          (select count(*)::int from billing_pilot_grants where issued_by=${actor.userId}) as grants,
          (select count(*)::int from billing_pilot_actor_slots where actor_id=${actor.userId}) as slots
      `;
      expect(facts[0]).toEqual({
        workspaces: 0,
        operations: 0,
        audits: 0,
        grants: 0,
        slots: 0,
      });
    });

    it("rolls back the real grant and workspace when the storage collector fails late", async () => {
      const policyDb = drizzle(db, { schema: schemaExports });
      await policyDb.transaction((tx) => installPilotPolicyInTransaction(tx));
      // Sequence increments survive transaction rollback. Assert that each
      // failure came from its specific trigger, not an earlier route error.
      await db.unsafe(`create sequence "${schema}".opening_fault`);
      await db.unsafe(
        `create function "${schema}".fail_opening_insert() returns trigger language plpgsql as $$ begin perform nextval('opening_fault'); raise exception 'injected collector persistence failure'; end $$`,
      );
      await db.unsafe(
        `create trigger fail_opening_insert before insert on "${schema}".billing_pilot_opening_headers for each row execute function "${schema}".fail_opening_insert()`,
      );
      const name = `collector failure ${randomUUID()}`;
      const response = await request(name);
      expect(response.status).toBe(500);
      expect(await db`select is_called from opening_fault`).toEqual([
        { is_called: true },
      ]);
      const facts = await db<
        {
          workspaces: number;
          operations: number;
          audits: number;
          grants: number;
          slots: number;
          openings: number;
        }[]
      >`
        select
          (select count(*)::int from identity_workspaces where owner_user_id=${actor.userId} and name=${name}) as workspaces,
          (select count(*)::int from identity_operations where actor_user_id=${actor.userId}) as operations,
          (select count(*)::int from identity_audit_events where actor_user_id=${actor.userId} and action in ('identity.workspace.created','billing.pilot.granted')) as audits,
          (select count(*)::int from billing_pilot_grants where issued_by=${actor.userId}) as grants,
          (select count(*)::int from billing_pilot_actor_slots where actor_id=${actor.userId}) as slots,
          (select count(*)::int from billing_pilot_opening_headers where issuer_actor_id=${actor.userId}) as openings
      `;
      expect(facts[0]).toEqual({
        workspaces: 0,
        operations: 0,
        audits: 0,
        grants: 0,
        slots: 0,
        openings: 0,
      });
    });

    it("rolls back defaults and source rows when the real creation audit insert fails", async () => {
      await db.unsafe(
        `drop trigger if exists fail_opening_insert on "${schema}".billing_pilot_opening_headers`,
      );
      await db.unsafe(`create sequence "${schema}".audit_fault`);
      await db.unsafe(
        `create function "${schema}".fail_identity_creation_audit() returns trigger language plpgsql as $$ begin if NEW.action='identity.workspace.created' then perform nextval('audit_fault'); raise exception 'injected identity audit failure'; end if; return NEW; end $$`,
      );
      await db.unsafe(
        `create trigger fail_identity_creation_audit before insert on "${schema}".identity_audit_events for each row execute function "${schema}".fail_identity_creation_audit()`,
      );
      const name = `audit failure ${randomUUID()}`;
      const response = await request(name);
      expect(await db`select is_called from audit_fault`).toEqual([
        { is_called: true },
      ]);
      expect(response.status).toBe(500);
      const facts = await db<
        {
          workspaces: number;
          memberships: number;
          defaults: number;
          operations: number;
          audits: number;
          grants: number;
          slots: number;
        }[]
      >`
        select
          (select count(*)::int from identity_workspaces where owner_user_id=${actor.userId} and name=${name}) as workspaces,
          (select count(*)::int from identity_memberships m join identity_workspaces w on w.id=m.workspace_id where w.owner_user_id=${actor.userId} and w.name=${name}) as memberships,
          (select count(*)::int from identity_workspace_preferences p join identity_workspaces w on w.id=p.workspace_id where w.owner_user_id=${actor.userId} and w.name=${name}) +
          (select count(*)::int from identity_member_preferences p join identity_workspaces w on w.id=p.workspace_id where w.owner_user_id=${actor.userId} and w.name=${name}) as defaults,
          (select count(*)::int from identity_operations where actor_user_id=${actor.userId}) as operations,
          (select count(*)::int from identity_audit_events where actor_user_id=${actor.userId}) as audits,
          (select count(*)::int from billing_pilot_grants where issued_by=${actor.userId}) as grants,
          (select count(*)::int from billing_pilot_actor_slots where actor_id=${actor.userId}) as slots
      `;
      expect(facts[0]).toEqual({
        workspaces: 0,
        memberships: 0,
        defaults: 0,
        operations: 0,
        audits: 0,
        grants: 0,
        slots: 0,
      });
    });
  },
);

void native;
