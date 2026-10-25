import { readFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb, AppTx } from "@/lib/db";
import * as schemaExports from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  bootstrapWithDb,
  createWorkspaceWithDb,
} from "@/modules/identity/application/core";
import { updateActorPreferences } from "@/modules/identity/application/preferences";
import { runInvitationDeliveriesWithDb } from "@/modules/identity/application/run-deliveries";
import { userId } from "@/modules/identity/domain/ids";

const connectionString = process.env.TEST_DATABASE_URL_UNPOOLED;
const native = describe.skipIf(!connectionString)(
  "identity foundation on isolated native PostgreSQL",
  () => {
    let admin: ReturnType<typeof postgres>;
    let db: ReturnType<typeof postgres>;
    let serviceClientOne: ReturnType<typeof postgres>;
    let serviceClientTwo: ReturnType<typeof postgres>;
    let serviceDbOne: AppDb;
    let serviceDbTwo: AppDb;
    const schema = `identity_test_${crypto.randomUUID().replaceAll("-", "")}`;
    const owner = "10000000-0000-4000-8000-000000000001";
    const firstLegacy = "10000000-0000-4000-8000-000000000011";
    const secondLegacy = "10000000-0000-4000-8000-000000000012";
    const linked = "10000000-0000-4000-8000-000000000013";
    beforeAll(async () => {
      if (!connectionString)
        throw new Error(
          "Native identity tests require TEST_DATABASE_URL_UNPOOLED.",
        );
      const url = new URL(connectionString);
      if (
        /neon\.tech$/i.test(url.hostname) ||
        /production|prod/i.test(url.pathname)
      )
        throw new Error(
          "Native identity tests require the isolated TEST_DATABASE_URL_UNPOOLED database.",
        );
      admin = postgres(connectionString, {
        max: 1,
        prepare: false,
        connect_timeout: 10,
      });
      await admin.unsafe(`create schema "${schema}"`);
      db = postgres(connectionString, {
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
      await db`insert into users (id,email) values (${firstLegacy},'legacy@example.test')`;
      let migration = await read("0002_identity_foundation.sql");
      migration = migration.replaceAll('"public".', `"${schema}".`);
      await runMigration(migration);
      await db`insert into users (id,email) values (${secondLegacy},'legacy@example.test')`;
      await db`insert into users (id,clerk_user_id,email) values (${owner},'user_owner_test','owner@example.test')`;
      const options = {
        max: 1,
        prepare: false,
        connect_timeout: 10,
        connection: {
          search_path: schema,
          statement_timeout: 10_000,
          lock_timeout: 5_000,
        },
      } as const;
      serviceClientOne = postgres(connectionString, options);
      serviceClientTwo = postgres(connectionString, options);
      serviceDbOne = drizzle(serviceClientOne, { schema: schemaExports });
      serviceDbTwo = drizzle(serviceClientTwo, { schema: schemaExports });
    }, 30_000);
    async function runMigration(sqlText: string) {
      for (const statement of sqlText
        .split(/-->\s*statement-breakpoint/g)
        .map((part) => part.trim())
        .filter(Boolean))
        await db.unsafe(statement);
    }
    afterAll(async () => {
      if (serviceClientOne) await serviceClientOne.end({ timeout: 5 });
      if (serviceClientTwo) await serviceClientTwo.end({ timeout: 5 });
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
      expect(legacy.flat().map((r) => r.id)).toContain(firstLegacy);
      expect(legacy.flat().map((r) => r.clerk_user_id)).toEqual([null, null]);
      const inserted =
        await db`insert into users (id,clerk_user_id,email) values (${linked},'user_legacy_collision','legacy@example.test') returning id`;
      expect(inserted[0].id).toBe(linked);
      const replay =
        await db`insert into users (clerk_user_id,email) values ('user_legacy_collision','new@example.test') on conflict (clerk_user_id) do update set email=excluded.email returning id`;
      expect(replay[0].id).toBe(linked);
      expect(
        await db`select id from users where email='legacy@example.test'`,
      ).toHaveLength(2);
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

    it("serializes actual workspace creation and authorizes operation replay across connections", async () => {
      const operation = "30000000-0000-4000-8000-000000000001";
      const actor = {
        userId: userId(owner),
        clerkUserId: "user_owner_test",
        sessionId: "session_test",
      } as Actor;
      const input = {
        name: "Concurrent key workspace",
        operationId: operation,
      };
      let ready = 0;
      let bothReady!: () => void;
      const barrier = new Promise<void>((resolve) => {
        bothReady = resolve;
      });
      const createAtBarrier = (client: AppDb) => {
        ready++;
        if (ready === 2) bothReady();
        return barrier.then(() => createWorkspaceWithDb(client, actor, input));
      };
      const left = createAtBarrier(serviceDbOne);
      const right = createAtBarrier(serviceDbTwo);
      await barrier;
      const results = await Promise.all([left, right]);
      expect(results[0].id).toBe(results[1].id);
      expect(
        await db`select id from identity_workspaces where name='Concurrent key workspace'`,
      ).toHaveLength(1);
      expect(
        await db`select id from identity_operations where actor_user_id=${owner} and operation_id=${operation}`,
      ).toHaveLength(1);

      const createdId = results[0].id;
      const newOwner = "10000000-0000-4000-8000-000000000014";
      await db`insert into users (id,clerk_user_id,email) values (${newOwner},'user_new_owner','new-owner@example.test')`;
      await db.begin(async (tx) => {
        await tx`insert into identity_memberships (workspace_id,user_id) values (${createdId},${newOwner})`;
        await tx`update identity_workspaces set owner_user_id=${newOwner} where id=${createdId}`;
      });
      const replayAsMember = await createWorkspaceWithDb(
        serviceDbOne,
        actor,
        input,
      );
      expect(replayAsMember.role).toBe("member");
      await db`delete from identity_memberships where workspace_id=${createdId} and user_id=${owner}`;
      await expect(
        createWorkspaceWithDb(serviceDbTwo, actor, input),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    });

    it("serializes bootstrap repair against a concurrent preferences selection", async () => {
      const isolatedOwner = "10000000-0000-4000-8000-000000000021";
      await db`insert into users (id,clerk_user_id,email) values (${isolatedOwner},'user_bootstrap_owner','bootstrap-owner@example.test')`;
      const actor = {
        userId: userId(isolatedOwner),
        clerkUserId: "user_bootstrap_owner",
        sessionId: "session_test",
      } as Actor;
      const first = await createWorkspaceWithDb(serviceDbOne, actor, {
        name: "Bootstrap fallback",
        operationId: "30000000-0000-4000-8000-000000000011",
      });
      const selectedByPatch = await createWorkspaceWithDb(serviceDbOne, actor, {
        name: "Concurrent selected",
        operationId: "30000000-0000-4000-8000-000000000012",
      });
      await db`update identity_preferences set selected_workspace_id=null,version=1 where user_id=${isolatedOwner}`;

      let notifyLocked!: () => void;
      const lockReached = new Promise<void>((resolve) => {
        notifyLocked = resolve;
      });
      let releaseBootstrap!: () => void;
      const resume = new Promise<void>((resolve) => {
        releaseBootstrap = resolve;
      });
      let interceptNextExecute = true;
      const gatedDb = new Proxy(serviceDbOne, {
        get(target, property) {
          if (property === "transaction")
            return (callback: (tx: AppTx) => Promise<unknown>) =>
              serviceDbOne.transaction(async (tx) => {
                const wrapped = new Proxy(tx, {
                  get(txTarget, txProperty) {
                    const value = Reflect.get(txTarget, txProperty, txTarget);
                    if (txProperty === "execute")
                      return async (...args: unknown[]) => {
                        const result = await Reflect.apply(
                          value as (...values: unknown[]) => unknown,
                          txTarget,
                          args,
                        );
                        if (interceptNextExecute) {
                          interceptNextExecute = false;
                          notifyLocked();
                          await resume;
                        }
                        return result;
                      };
                    return typeof value === "function"
                      ? value.bind(txTarget)
                      : value;
                  },
                });
                return callback(wrapped as AppTx);
              });
          return Reflect.get(target, property, target);
        },
      }) as AppDb;
      const bootstrapRequest = bootstrapWithDb(gatedDb, actor);
      await lockReached;
      const patchRequest = updateActorPreferences(serviceDbTwo, actor, {
        selectedWorkspaceId: selectedByPatch.id,
        version: 1,
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      releaseBootstrap();
      const [bootstrapResult, patchResult] = await Promise.allSettled([
        bootstrapRequest,
        patchRequest,
      ]);
      expect(bootstrapResult.status).toBe("fulfilled");
      expect(patchResult).toMatchObject({
        status: "rejected",
        reason: { code: "CONFLICT" },
      });
      const [prefs] =
        await db`select selected_workspace_id,version from identity_preferences where user_id=${isolatedOwner}`;
      expect(prefs.selected_workspace_id).toBe(first.id);
      expect(prefs.version).toBe(2);
    });

    it("skips a busy workspace and makes progress on another queued delivery", async () => {
      const actor = {
        userId: userId(owner),
        clerkUserId: "user_owner_test",
        sessionId: "session_test",
      } as Actor;
      const busy = await createWorkspaceWithDb(serviceDbOne, actor, {
        name: "Busy runner workspace",
        operationId: "30000000-0000-4000-8000-000000000021",
      });
      const free = await createWorkspaceWithDb(serviceDbTwo, actor, {
        name: "Free runner workspace",
        operationId: "30000000-0000-4000-8000-000000000022",
      });
      const busyInvite = "40000000-0000-4000-8000-000000000021";
      const freeInvite = "40000000-0000-4000-8000-000000000022";
      await db`insert into identity_invitations
        (id,workspace_id,email,created_by,key_id,nonce,token_hash,status,expires_at,attempt_sequence,delivery_status)
        values
        (${busyInvite},${busy.id},'busy@example.test',${owner},'key1','busy-nonce','busy-hash','pending',now()+interval '14 days',1,'queued'),
        (${freeInvite},${free.id},'free@example.test',${owner},'key1','free-nonce','free-hash','pending',now()+interval '14 days',1,'queued')`;
      await db`insert into identity_invitation_attempts
        (workspace_id,invitation_id,sequence,status,requested_by,created_at)
        values
        (${busy.id},${busyInvite},1,'queued',${owner},now()-interval '2 minutes'),
        (${free.id},${freeInvite},1,'queued',${owner},now()-interval '1 minute')`;

      const previousToken = process.env.INTERNAL_JOB_TOKEN;
      const previousScopes = process.env.INTERNAL_JOB_SCOPES;
      process.env.INTERNAL_JOB_TOKEN = "native-runner-test-token-0123456789";
      process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
      let signalLocked!: () => void;
      const locked = new Promise<void>((resolve) => {
        signalLocked = resolve;
      });
      let releaseLock!: () => void;
      const lockGate = new Promise<void>((resolve) => {
        releaseLock = resolve;
      });
      const lockHolder = serviceClientOne.begin(async (tx) => {
        await tx`select id from identity_workspaces where id=${busy.id} for update`;
        signalLocked();
        await lockGate;
      });
      try {
        await locked;
        const result = await runInvitationDeliveriesWithDb(
          serviceDbTwo,
          serviceCapabilityForCli("identity.jobs.run"),
          { limit: 1 },
          { configured: false, send: async () => ({ invitationId: "unused" }) },
        );
        expect(result.remaining).toBe(true);
        const states = await db`
          select id,delivery_status from identity_invitations
          where id in (${busyInvite},${freeInvite}) order by id`;
        expect(states).toEqual([
          { id: busyInvite, delivery_status: "queued" },
          { id: freeInvite, delivery_status: "unavailable" },
        ]);
        releaseLock();
        await lockHolder;
        const followup = await runInvitationDeliveriesWithDb(
          serviceDbTwo,
          serviceCapabilityForCli("identity.jobs.run"),
          { limit: 1 },
          { configured: false, send: async () => ({ invitationId: "unused" }) },
        );
        expect(followup.remaining).toBe(false);
        const finalState = await db`
          select delivery_status from identity_invitations where id=${busyInvite}`;
        expect(finalState[0].delivery_status).toBe("unavailable");
      } finally {
        releaseLock();
        await lockHolder;
        if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
        else process.env.INTERNAL_JOB_TOKEN = previousToken;
        if (previousScopes === undefined)
          delete process.env.INTERNAL_JOB_SCOPES;
        else process.env.INTERNAL_JOB_SCOPES = previousScopes;
      }
    });
  },
);
void native;
