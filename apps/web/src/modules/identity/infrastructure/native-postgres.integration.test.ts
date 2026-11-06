import { readFile } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import { appendAudit, appendAuditReturningId } from "@/lib/audit";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb, AppTx } from "@/lib/db";
import * as schemaExports from "@/lib/db/schema";
import {
  assertServiceCapability,
  requireServiceCapability,
  requireServiceWorkspaceInTransaction,
  serviceCapabilityForCli,
  tryWithServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import {
  bootstrapWithDb,
  createWorkspaceWithDb,
  listWorkspacesWithDb,
} from "@/modules/identity/application/core";
import {
  acceptInvitationWithDb,
  createInvitation,
  listInvitationsWithDb,
  resendInvitationWithDb,
  revokeInvitationWithDb,
} from "@/modules/identity/application/invitations";
import { updateActorPreferences } from "@/modules/identity/application/preferences";
import { runInvitationDeliveriesWithDb } from "@/modules/identity/application/run-deliveries";
import {
  leaveWorkspaceWithDb,
  listAuditWithDb,
  listMembersWithDb,
  removeMemberWithDb,
  transferOwnershipWithDb,
} from "@/modules/identity/application/workspaces";
import { userId, workspaceId } from "@/modules/identity/domain/ids";
import { createInvitationToken } from "@/modules/identity/infrastructure/invitation-token";

const dbMock = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("@/lib/db", () => ({ getDb: dbMock.getDb }));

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
      let migration = await read("0003_identity_foundation.sql");
      migration = migration.replaceAll('"public".', `"${schema}".`);
      await runMigration(migration);
      await db.unsafe(
        "ALTER TABLE identity_operations ADD COLUMN purpose varchar(32) NOT NULL DEFAULT 'workspace_create'",
      );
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
      dbMock.getDb.mockReturnValue(serviceDbOne);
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

    it("enforces the twenty-per-hour creation bound across independent clients", async () => {
      const actor = {
        userId: userId(owner),
        clerkUserId: "user_owner_test",
        sessionId: "session_test",
      } as Actor;
      const target = await createWorkspaceWithDb(serviceDbOne, actor, {
        name: "Concurrent invitation bound",
        operationId: crypto.randomUUID(),
      });
      await db`
        insert into identity_invitations
          (workspace_id,email,created_by,key_id,nonce,token_hash,status,expires_at,revoked_at)
        select ${target.id},'prior-' || n || '@example.test',${owner},'key1',
          'prior-nonce-' || n,'prior-hash-' || n,'revoked',now()+interval '14 days',now()
        from generate_series(1,19) as n`;

      const previous = {
        signingKeys: process.env.INVITATION_SIGNING_KEYS,
        activeKey: process.env.INVITATION_ACTIVE_KEY_ID,
        calls: 0,
      };
      process.env.INVITATION_SIGNING_KEYS = JSON.stringify({
        key1: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      });
      process.env.INVITATION_ACTIVE_KEY_ID = "key1";
      dbMock.getDb.mockImplementation(() => {
        previous.calls++;
        return previous.calls % 2 === 1 ? serviceDbOne : serviceDbTwo;
      });
      try {
        const create = (email: string) =>
          createInvitation(actor, target.id, email, {
            hasVerifiedMemberEmail: async () => false,
          });
        const results = await Promise.allSettled([
          create("concurrent-a@example.test"),
          create("concurrent-b@example.test"),
        ]);
        expect(
          results.filter((result) => result.status === "fulfilled"),
        ).toHaveLength(1);
        expect(
          results.filter((result) => result.status === "rejected"),
        ).toEqual([
          expect.objectContaining({
            status: "rejected",
            reason: expect.objectContaining({
              code: "RATE_LIMITED",
              status: 429,
            }),
          }),
        ]);
        const [count] = await db`
          select count(*)::int as count from identity_invitations
          where workspace_id=${target.id} and created_by=${owner}
            and created_at > now()-interval '1 hour'`;
        expect(count.count).toBe(20);
      } finally {
        dbMock.getDb.mockReturnValue(serviceDbOne);
        await db`delete from identity_invitation_attempts where workspace_id=${target.id}`;
        await db`delete from identity_invitations where workspace_id=${target.id}`;
        if (previous.signingKeys === undefined)
          delete process.env.INVITATION_SIGNING_KEYS;
        else process.env.INVITATION_SIGNING_KEYS = previous.signingKeys;
        if (previous.activeKey === undefined)
          delete process.env.INVITATION_ACTIVE_KEY_ID;
        else process.env.INVITATION_ACTIVE_KEY_ID = previous.activeKey;
      }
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

    it("serializes production invitation acceptance and revoke across independent clients", async () => {
      const recipient = "10000000-0000-4000-8000-000000000031";
      const recipientClerkId = "user_native_invitee";
      await db`insert into users (id,clerk_user_id,email) values (${recipient},${recipientClerkId},'native-primary@example.test')`;
      const ownerActor = {
        userId: userId(owner),
        clerkUserId: "user_owner_test",
        sessionId: "session_test",
      } as Actor;
      const recipientActor = {
        userId: userId(recipient),
        clerkUserId: recipientClerkId,
        sessionId: "session_native_invitee",
      } as Actor;
      const testWorkspace = await createWorkspaceWithDb(
        serviceDbOne,
        ownerActor,
        {
          name: "Native invitation race",
          operationId: "30000000-0000-4000-8000-000000000031",
        },
      );
      const invitationId = "40000000-0000-4000-8000-000000000031";
      const key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
      const previous = {
        signingKeys: process.env.INVITATION_SIGNING_KEYS,
        activeKey: process.env.INVITATION_ACTIVE_KEY_ID,
      };
      let releaseAccept = () => {};
      process.env.INVITATION_SIGNING_KEYS = JSON.stringify({ native: key });
      process.env.INVITATION_ACTIVE_KEY_ID = "native";
      const token = createInvitationToken(invitationId);
      await db`insert into identity_invitations
        (id,workspace_id,email,created_by,key_id,nonce,token_hash,status,created_at,expires_at,attempt_sequence,delivery_status)
        values (${invitationId},${testWorkspace.id},'secondary@example.test',${owner},${token.keyId},${token.nonce},${token.tokenHash},'pending',now(),now()+interval '14 days',0,'unavailable')`;

      const verifiedSecondary = {
        id: recipientClerkId,
        emailAddresses: [
          {
            emailAddress: "native-primary@example.test",
            verification: { status: "unverified" },
          },
          {
            emailAddress: "secondary@example.test",
            verification: { status: "verified" },
          },
        ],
      } as const;
      try {
        await expect(
          acceptInvitationWithDb(
            serviceDbTwo,
            recipientActor,
            {
              ...verifiedSecondary,
              emailAddresses: [
                {
                  emailAddress: "someone-else@example.test",
                  verification: { status: "verified" },
                },
              ],
            },
            token.token,
          ),
        ).rejects.toMatchObject({ code: "INVITATION_INVALID" });

        let notifyLocked!: () => void;
        const lockReached = new Promise<void>((resolve) => {
          notifyLocked = resolve;
        });
        const resume = new Promise<void>((resolve) => {
          releaseAccept = resolve;
        });
        let gateOnce = true;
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
                          if (gateOnce) {
                            gateOnce = false;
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
        const accepting = acceptInvitationWithDb(
          gatedDb,
          recipientActor,
          verifiedSecondary,
          token.token,
        );
        await lockReached;
        let notifyRevokeLock!: () => void;
        const revokeLockStarted = new Promise<void>((resolve) => {
          notifyRevokeLock = resolve;
        });
        const observedRevokeDb = new Proxy(serviceDbTwo, {
          get(target, property) {
            if (property === "transaction")
              return (callback: (tx: AppTx) => Promise<unknown>) =>
                serviceDbTwo.transaction(async (tx) => {
                  const wrapped = new Proxy(tx, {
                    get(txTarget, txProperty) {
                      const value = Reflect.get(txTarget, txProperty, txTarget);
                      if (txProperty === "execute")
                        return (...args: unknown[]) => {
                          notifyRevokeLock();
                          return Reflect.apply(
                            value as (...values: unknown[]) => unknown,
                            txTarget,
                            args,
                          );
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
        const revoking = revokeInvitationWithDb(
          observedRevokeDb,
          ownerActor,
          testWorkspace.id,
          invitationId,
        );
        await revokeLockStarted;
        releaseAccept();
        const [accepted, revoked] = await Promise.allSettled([
          accepting,
          revoking,
        ]);
        expect(accepted.status).toBe("fulfilled");
        expect(accepted).toMatchObject({
          status: "fulfilled",
          value: { outcome: "joined", membershipActive: true },
        });
        expect(revoked).toMatchObject({
          status: "rejected",
          reason: { code: "CONFLICT" },
        });
        const [saved] =
          await db`select status,accepted_by,accepted_at,revoked_at
          from identity_invitations where id=${invitationId}`;
        expect(saved).toMatchObject({
          status: "accepted",
          accepted_by: recipient,
          revoked_at: null,
        });
        expect(saved.accepted_at).toBeTruthy();
        const removal = await removeMemberWithDb(
          serviceDbTwo,
          ownerActor,
          testWorkspace.id,
          recipient,
        );
        expect(removal.removed).toBe(true);
        await expect(
          acceptInvitationWithDb(
            serviceDbOne,
            recipientActor,
            verifiedSecondary,
            token.token,
          ),
        ).rejects.toMatchObject({ code: "INVITATION_INVALID", status: 422 });
      } finally {
        releaseAccept();
        if (previous.signingKeys === undefined)
          delete process.env.INVITATION_SIGNING_KEYS;
        else process.env.INVITATION_SIGNING_KEYS = previous.signingKeys;
        if (previous.activeKey === undefined)
          delete process.env.INVITATION_ACTIVE_KEY_ID;
        else process.env.INVITATION_ACTIVE_KEY_ID = previous.activeKey;
      }
    });

    it("serializes owner transfer against stale removal, supports member leave, and scopes foreign reads", async () => {
      const memberId = "10000000-0000-4000-8000-000000000061";
      const foreignOwnerId = "10000000-0000-4000-8000-000000000062";
      await db`insert into users (id,clerk_user_id,email) values
        (${memberId},'user_transfer_target','transfer-target@example.test'),
        (${foreignOwnerId},'user_foreign_owner','foreign-owner@example.test')`;
      const ownerActor = {
        userId: userId(owner),
        clerkUserId: "user_owner_test",
        sessionId: "session_owner",
      } as Actor;
      const memberActor = {
        userId: userId(memberId),
        clerkUserId: "user_transfer_target",
        sessionId: "session_target",
      } as Actor;
      const foreignActor = {
        userId: userId(foreignOwnerId),
        clerkUserId: "user_foreign_owner",
        sessionId: "session_foreign_owner",
      } as Actor;
      const targetWorkspace = await createWorkspaceWithDb(
        serviceDbOne,
        ownerActor,
        {
          name: "Transfer removal race",
          operationId: "30000000-0000-4000-8000-000000000061",
        },
      );
      await serviceDbOne
        .insert(schemaExports.identityMemberships)
        .values({ workspaceId: targetWorkspace.id, userId: memberId });

      let signalTransferLocked!: () => void;
      const transferLocked = new Promise<void>((resolve) => {
        signalTransferLocked = resolve;
      });
      let releaseTransfer!: () => void;
      const transferGate = new Promise<void>((resolve) => {
        releaseTransfer = resolve;
      });
      let gateTransferOnce = true;
      const gatedTransferDb = new Proxy(serviceDbOne, {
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
                        if (gateTransferOnce) {
                          gateTransferOnce = false;
                          signalTransferLocked();
                          await transferGate;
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
      const transferring = transferOwnershipWithDb(
        gatedTransferDb,
        ownerActor,
        targetWorkspace.id,
        memberId,
        1,
      );
      try {
        await transferLocked;
        let notifyRemoveLock!: () => void;
        const removeLockStarted = new Promise<void>((resolve) => {
          notifyRemoveLock = resolve;
        });
        const observedRemoveDb = new Proxy(serviceDbTwo, {
          get(target, property) {
            if (property === "transaction")
              return (callback: (tx: AppTx) => Promise<unknown>) =>
                serviceDbTwo.transaction(async (tx) => {
                  const wrapped = new Proxy(tx, {
                    get(txTarget, txProperty) {
                      const value = Reflect.get(txTarget, txProperty, txTarget);
                      if (txProperty === "execute")
                        return (...args: unknown[]) => {
                          notifyRemoveLock();
                          return Reflect.apply(
                            value as (...values: unknown[]) => unknown,
                            txTarget,
                            args,
                          );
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
        const removing = removeMemberWithDb(
          observedRemoveDb,
          ownerActor,
          targetWorkspace.id,
          memberId,
        );
        await removeLockStarted;
        releaseTransfer();
        const [transferResult, removeResult] = await Promise.allSettled([
          transferring,
          removing,
        ]);
        expect(transferResult).toMatchObject({
          status: "fulfilled",
          value: { ownerUserId: memberId, version: 2 },
        });
        expect(removeResult).toMatchObject({
          status: "rejected",
          reason: { code: "FORBIDDEN" },
        });
      } finally {
        releaseTransfer();
      }

      const left = await leaveWorkspaceWithDb(
        serviceDbTwo,
        ownerActor,
        targetWorkspace.id,
      );
      expect(left.left).toBe(true);
      const foreignWorkspace = await createWorkspaceWithDb(
        serviceDbOne,
        foreignActor,
        {
          name: "Foreign workspace",
          operationId: "30000000-0000-4000-8000-000000000062",
        },
      );
      await expect(
        listMembersWithDb(serviceDbTwo, memberActor, foreignWorkspace.id),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      const [state] =
        await db`select owner_user_id from identity_workspaces where id=${targetWorkspace.id}`;
      expect(state.owner_user_id).toBe(memberId);
    });

    it("paginates native workspace, member, invitation, and audit services on tied timestamps", async () => {
      const pageOwner = "10000000-0000-4000-8000-000000000071";
      const memberOne = "10000000-0000-4000-8000-000000000072";
      const memberTwo = "10000000-0000-4000-8000-000000000073";
      await db`insert into users (id,clerk_user_id,email) values
        (${pageOwner},'user_page_owner','page-owner@example.test'),
        (${memberOne},'user_page_member_one','page-one@example.test'),
        (${memberTwo},'user_page_member_two','page-two@example.test')`;
      const actor = {
        userId: userId(pageOwner),
        clerkUserId: "user_page_owner",
        sessionId: "session_page_owner",
      } as Actor;
      const pageActorWorkspace = await createWorkspaceWithDb(
        serviceDbOne,
        actor,
        {
          name: "Page workspace one",
          operationId: "30000000-0000-4000-8000-000000000071",
        },
      );
      const secondWorkspace = await createWorkspaceWithDb(serviceDbOne, actor, {
        name: "Page workspace two",
        operationId: "30000000-0000-4000-8000-000000000072",
      });
      const thirdWorkspace = await createWorkspaceWithDb(serviceDbTwo, actor, {
        name: "Page workspace three",
        operationId: "30000000-0000-4000-8000-000000000073",
      });
      // PostgreSQL stores timestamptz at microsecond precision. JS Date alone
      // would erase the final three digits and make the next tuple page repeat
      // or skip rows sharing this timestamp.
      const sharedTime = "2026-01-01T00:00:00.123456Z";
      const workspaceIds = [
        pageActorWorkspace.id,
        secondWorkspace.id,
        thirdWorkspace.id,
      ];
      await db`update identity_memberships set joined_at=${sharedTime}
        where user_id=${pageOwner} and workspace_id in (${pageActorWorkspace.id},${secondWorkspace.id},${thirdWorkspace.id})`;
      await db`insert into identity_memberships (workspace_id,user_id,joined_at) values
        (${pageActorWorkspace.id},${memberOne},${sharedTime}),
        (${pageActorWorkspace.id},${memberTwo},${sharedTime})`;

      const allWorkspaces = [];
      let workspacePage = await listWorkspacesWithDb(
        serviceDbOne,
        actor,
        undefined,
        1,
      );
      allWorkspaces.push(...workspacePage.items);
      while (workspacePage.nextCursor) {
        workspacePage = await listWorkspacesWithDb(
          serviceDbTwo,
          actor,
          workspacePage.nextCursor,
          1,
        );
        allWorkspaces.push(...workspacePage.items);
      }
      expect(allWorkspaces.map((item) => item.id).sort()).toEqual(
        workspaceIds.sort(),
      );

      const allMembers = [];
      let memberPage = await listMembersWithDb(
        serviceDbOne,
        actor,
        pageActorWorkspace.id,
        undefined,
        1,
      );
      allMembers.push(...memberPage.items);
      while (memberPage.nextCursor) {
        memberPage = await listMembersWithDb(
          serviceDbTwo,
          actor,
          pageActorWorkspace.id,
          memberPage.nextCursor,
          1,
        );
        allMembers.push(...memberPage.items);
      }
      expect(allMembers).toHaveLength(3);
      expect(new Set(allMembers.map((item) => item.userId)).size).toBe(3);

      const previous = {
        signingKeys: process.env.INVITATION_SIGNING_KEYS,
        activeKey: process.env.INVITATION_ACTIVE_KEY_ID,
      };
      process.env.INVITATION_SIGNING_KEYS = JSON.stringify({
        native: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      });
      process.env.INVITATION_ACTIVE_KEY_ID = "native";
      try {
        const inviteIds = [
          "40000000-0000-4000-8000-000000000071",
          "40000000-0000-4000-8000-000000000072",
          "40000000-0000-4000-8000-000000000073",
        ];
        for (const [index, id] of inviteIds.entries()) {
          const token = createInvitationToken(id);
          await db`insert into identity_invitations
            (id,workspace_id,email,created_by,key_id,nonce,token_hash,status,created_at,expires_at,attempt_sequence,delivery_status)
            values (${id},${pageActorWorkspace.id},${`page-${index}@example.test`},${pageOwner},${token.keyId},${token.nonce},${token.tokenHash},'pending',${sharedTime},${"2026-01-15T00:00:00.123456Z"},0,'unavailable')`;
        }
        const allInvitations = [];
        let invitationPage = await listInvitationsWithDb(
          serviceDbOne,
          actor,
          pageActorWorkspace.id,
          undefined,
          1,
        );
        allInvitations.push(...invitationPage.items);
        while (invitationPage.nextCursor) {
          invitationPage = await listInvitationsWithDb(
            serviceDbTwo,
            actor,
            pageActorWorkspace.id,
            invitationPage.nextCursor,
            1,
          );
          allInvitations.push(...invitationPage.items);
        }
        expect(allInvitations.map((item) => item.id).sort()).toEqual(
          inviteIds.sort(),
        );
      } finally {
        if (previous.signingKeys === undefined)
          delete process.env.INVITATION_SIGNING_KEYS;
        else process.env.INVITATION_SIGNING_KEYS = previous.signingKeys;
        if (previous.activeKey === undefined)
          delete process.env.INVITATION_ACTIVE_KEY_ID;
        else process.env.INVITATION_ACTIVE_KEY_ID = previous.activeKey;
      }

      await serviceDbOne.transaction(async (tx) => {
        for (const targetId of ["audit-1", "audit-2", "audit-3"])
          await appendAudit(tx, {
            workspaceId: workspaceId(pageActorWorkspace.id),
            actorUserId: userId(pageOwner),
            actorKind: "user",
            action: "identity.workspace.renamed",
            targetType: "workspace",
            targetId,
            metadata: { fields: ["name"] },
          });
      });
      await db`update identity_audit_events set created_at=${sharedTime}
        where workspace_id=${pageActorWorkspace.id}
          and target_id in ('audit-1','audit-2','audit-3')`;
      const allAudit = [];
      let auditPage = await listAuditWithDb(
        serviceDbOne,
        actor,
        pageActorWorkspace.id,
        undefined,
        1,
      );
      allAudit.push(...auditPage.items);
      while (auditPage.nextCursor) {
        auditPage = await listAuditWithDb(
          serviceDbTwo,
          actor,
          pageActorWorkspace.id,
          auditPage.nextCursor,
          1,
        );
        allAudit.push(...auditPage.items);
      }
      expect(allAudit.length).toBeGreaterThanOrEqual(3);
      expect(new Set(allAudit.map((item) => item.id)).size).toBe(
        allAudit.length,
      );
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
        const events: unknown[] = [];
        const result = await runInvitationDeliveriesWithDb(
          serviceDbTwo,
          serviceCapabilityForCli("identity.jobs.run"),
          { limit: 1 },
          { configured: false, send: async () => ({ invitationId: "unused" }) },
          { emit: (event) => events.push(event) },
        );
        expect(result.remaining).toBe(true);
        expect(events).toContainEqual({
          action: "delivery_outcome",
          outcome: "unavailable",
          code: "provider_unconfigured",
          count: 1,
        });
        expect(events).toContainEqual({
          action: "delivery_queue",
          count: 2,
          ageSeconds: expect.any(Number),
        });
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
        expect(followup.remaining).toBe(true);
        const finalState = await db`
          select delivery_status from identity_invitations where id=${busyInvite}`;
        expect(finalState[0].delivery_status).toBe("unavailable");
      } finally {
        releaseLock();
        await lockHolder;
        await db`update identity_invitation_attempts
          set status='cancelled',outcome_code='native_test_cleanup',updated_at=now()
          where invitation_id in (${busyInvite},${freeInvite}) and status='queued'`;
        if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
        else process.env.INTERNAL_JOB_TOKEN = previousToken;
        if (previousScopes === undefined)
          delete process.env.INTERNAL_JOB_SCOPES;
        else process.env.INTERNAL_JOB_SCOPES = previousScopes;
      }
    });

    it("fences concurrent workers and keeps late evidence off a newer delivery", async () => {
      const actor = {
        userId: userId(owner),
        clerkUserId: "user_owner_test",
        sessionId: "session_test",
      } as Actor;
      const deliveryWorkspace = await createWorkspaceWithDb(
        serviceDbOne,
        actor,
        {
          name: "Concurrent worker fence",
          operationId: "30000000-0000-4000-8000-000000000041",
        },
      );
      const invitationId = "40000000-0000-4000-8000-000000000041";
      const key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
      const previous = {
        token: process.env.INTERNAL_JOB_TOKEN,
        scopes: process.env.INTERNAL_JOB_SCOPES,
        origin: process.env.APP_ORIGIN,
        signingKeys: process.env.INVITATION_SIGNING_KEYS,
        activeKey: process.env.INVITATION_ACTIVE_KEY_ID,
        delivery: process.env.INVITATION_DELIVERY,
        verifiedGate: process.env.CLERK_WORKSPACE_INVITES_VERIFIED,
      };
      process.env.INTERNAL_JOB_TOKEN = "native-runner-race-token-0123456789";
      process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
      process.env.APP_ORIGIN = "https://app.example.test";
      process.env.INVITATION_SIGNING_KEYS = JSON.stringify({ native: key });
      process.env.INVITATION_ACTIVE_KEY_ID = "native";
      process.env.INVITATION_DELIVERY = "disabled";
      process.env.CLERK_WORKSPACE_INVITES_VERIFIED = "false";
      const token = createInvitationToken(invitationId);
      await db`insert into identity_invitations
        (id,workspace_id,email,created_by,key_id,nonce,token_hash,status,created_at,expires_at,attempt_sequence,delivery_status)
        values (${invitationId},${deliveryWorkspace.id},'worker-race@example.test',${owner},${token.keyId},${token.nonce},${token.tokenHash},'pending',now(),now()+interval '14 days',1,'queued')`;
      await db`insert into identity_invitation_attempts
        (workspace_id,invitation_id,sequence,status,requested_by)
        values (${deliveryWorkspace.id},${invitationId},1,'queued',${owner})`;
      let signalFirstSend!: () => void;
      const firstSendStarted = new Promise<void>((resolve) => {
        signalFirstSend = resolve;
      });
      let resolveFirstSend!: (result: { invitationId: string }) => void;
      const firstProviderResult = new Promise<{ invitationId: string }>(
        (resolve) => {
          resolveFirstSend = resolve;
        },
      );
      let sends = 0;
      const firstEvents: unknown[] = [];
      let firstWorker: ReturnType<typeof runInvitationDeliveriesWithDb> | null =
        null;
      try {
        firstWorker = runInvitationDeliveriesWithDb(
          serviceDbOne,
          serviceCapabilityForCli("identity.jobs.run"),
          { limit: 1 },
          {
            configured: true,
            async send() {
              sends++;
              signalFirstSend();
              return firstProviderResult;
            },
          },
          { emit: (event) => firstEvents.push(event) },
        );
        const enteredProvider = await Promise.race([
          firstSendStarted.then(() => ({ started: true as const })),
          firstWorker.then(
            () => ({ started: false as const }),
            (error: unknown) => ({ started: false as const, error }),
          ),
        ]);
        if (!enteredProvider.started)
          throw (
            ("error" in enteredProvider && enteredProvider.error) ||
            new Error("Worker finished before the provider barrier.")
          );
        const competingEvents: unknown[] = [];
        const competingWorker = await runInvitationDeliveriesWithDb(
          serviceDbTwo,
          serviceCapabilityForCli("identity.jobs.run"),
          { limit: 1 },
          {
            configured: true,
            async send() {
              sends++;
              return { invitationId: "duplicate_must_not_send" };
            },
          },
          { emit: (event) => competingEvents.push(event) },
        );
        expect(competingWorker.claimed).toBe(0);
        expect(competingEvents).not.toContainEqual(
          expect.objectContaining({ action: "delivery_claim" }),
        );
        expect(sends).toBe(1);
        await db`update identity_invitation_attempts
          set lease_expires_at=now()-interval '1 second'
          where invitation_id=${invitationId} and sequence=1`;
        const expiredEvents: unknown[] = [];
        const expired = await runInvitationDeliveriesWithDb(
          serviceDbTwo,
          serviceCapabilityForCli("identity.jobs.run"),
          { limit: 1 },
          { configured: false, send: async () => ({ invitationId: "unused" }) },
          { emit: (event) => expiredEvents.push(event) },
        );
        expect(expired.unknown).toBe(1);
        expect(expiredEvents).toContainEqual({
          action: "delivery_outcome",
          outcome: "unknown",
          code: "lease_expired",
          count: 1,
        });
        await db`update identity_invitation_attempts
          set created_at=now()-interval '2 minutes'
          where invitation_id=${invitationId} and sequence=1`;
        const resent = await resendInvitationWithDb(
          serviceDbTwo,
          actor,
          deliveryWorkspace.id,
          invitationId,
        );
        expect(resent).toMatchObject({
          invitation: { status: "pending" },
          possibleDuplicate: true,
        });
        const latestEvents: unknown[] = [];
        const latest = await runInvitationDeliveriesWithDb(
          serviceDbTwo,
          serviceCapabilityForCli("identity.jobs.run"),
          { limit: 1 },
          {
            configured: true,
            async send() {
              sends++;
              return { invitationId: "provider_newer" };
            },
          },
          { emit: (event) => latestEvents.push(event) },
        );
        expect(latest.accepted).toBe(1);
        expect(
          latestEvents.filter(
            (event) =>
              (event as { action?: string }).action === "delivery_claim",
          ),
        ).toHaveLength(1);
        expect(latestEvents).toContainEqual({
          action: "delivery_outcome",
          outcome: "accepted",
          code: "provider_accepted",
          count: 1,
        });
        const replacementOwner = "10000000-0000-4000-8000-000000000051";
        await db`insert into users (id,clerk_user_id,email)
          values (${replacementOwner},'user_worker_new_owner','worker-owner@example.test')`;
        await serviceDbTwo.insert(schemaExports.identityMemberships).values({
          workspaceId: deliveryWorkspace.id,
          userId: replacementOwner,
        });
        const transfer = await transferOwnershipWithDb(
          serviceDbTwo,
          actor,
          deliveryWorkspace.id,
          replacementOwner,
          1,
        );
        expect(transfer.ownerUserId).toBe(replacementOwner);
        const leave = await leaveWorkspaceWithDb(
          serviceDbTwo,
          actor,
          deliveryWorkspace.id,
        );
        expect(leave.left).toBe(true);
        resolveFirstSend({ invitationId: "provider_late" });
        const oldResult = await firstWorker;
        expect(oldResult.accepted).toBe(1);
        expect(firstEvents).toContainEqual({
          action: "delivery_outcome",
          outcome: "accepted",
          code: "provider_accepted",
          count: 1,
        });
        expect(sends).toBe(2);
        const [savedInvite] = await db`select attempt_sequence,delivery_status
          from identity_invitations where id=${invitationId}`;
        expect(savedInvite).toEqual({
          attempt_sequence: 2,
          delivery_status: "accepted",
        });
        const savedAttempts =
          await db`select sequence,status,provider_invitation_id
          from identity_invitation_attempts where invitation_id=${invitationId}
          order by sequence`;
        expect(savedAttempts).toEqual([
          {
            sequence: 1,
            status: "accepted",
            provider_invitation_id: "provider_late",
          },
          {
            sequence: 2,
            status: "accepted",
            provider_invitation_id: "provider_newer",
          },
        ]);
      } finally {
        resolveFirstSend({ invitationId: "provider_late" });
        await firstWorker?.catch(() => undefined);
        if (previous.token === undefined) delete process.env.INTERNAL_JOB_TOKEN;
        else process.env.INTERNAL_JOB_TOKEN = previous.token;
        if (previous.scopes === undefined)
          delete process.env.INTERNAL_JOB_SCOPES;
        else process.env.INTERNAL_JOB_SCOPES = previous.scopes;
        if (previous.origin === undefined) delete process.env.APP_ORIGIN;
        else process.env.APP_ORIGIN = previous.origin;
        if (previous.signingKeys === undefined)
          delete process.env.INVITATION_SIGNING_KEYS;
        else process.env.INVITATION_SIGNING_KEYS = previous.signingKeys;
        if (previous.activeKey === undefined)
          delete process.env.INVITATION_ACTIVE_KEY_ID;
        else process.env.INVITATION_ACTIVE_KEY_ID = previous.activeKey;
        if (previous.delivery === undefined)
          delete process.env.INVITATION_DELIVERY;
        else process.env.INVITATION_DELIVERY = previous.delivery;
        if (previous.verifiedGate === undefined)
          delete process.env.CLERK_WORKSPACE_INVITES_VERIFIED;
        else
          process.env.CLERK_WORKSPACE_INVITES_VERIFIED = previous.verifiedGate;
      }
    });
    it("reauthorizes a genuine service capability in the supplied transaction", async () => {
      const previousToken = process.env.INTERNAL_JOB_TOKEN;
      const previousScopes = process.env.INTERNAL_JOB_SCOPES;
      const token = "native-same-tx-service-token-0123456789";
      process.env.INTERNAL_JOB_TOKEN = token;
      process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
      try {
        const capability = requireServiceCapability(
          new Request("https://app.test/api/internal", {
            headers: { authorization: `Bearer ${token}` },
          }),
          "identity.jobs.run",
        );
        const actor = {
          userId: userId(owner),
          clerkUserId: "user_owner_test",
          sessionId: "session_test",
        } as Actor;
        const workspace = await createWorkspaceWithDb(serviceDbOne, actor, {
          name: "Same transaction service workspace",
          operationId: "30000000-0000-4000-8000-000000000081",
        });
        const job = { workspaceId: workspace.id, initiatorUserId: owner };
        const context = await serviceDbOne.transaction((tx) =>
          requireServiceWorkspaceInTransaction(tx, capability, job, "owner"),
        );
        expect(context.role).toBe("owner");
        expect(context.service).toBe(capability);

        await expect(
          serviceDbOne.transaction(async (tx) => {
            const checked = await requireServiceWorkspaceInTransaction(
              tx,
              capability,
              job,
              "owner",
            );
            expect(checked.role).toBe("owner");
            await tx
              .update(schemaExports.identityWorkspaces)
              .set({ name: "rolled back" })
              .where(eq(schemaExports.identityWorkspaces.id, workspace.id));
            throw new Error("rollback same transaction");
          }),
        ).rejects.toThrow("rollback same transaction");
        const [persisted] =
          await db`select name from identity_workspaces where id=${workspace.id}`;
        expect(persisted.name).toBe("Same transaction service workspace");

        const replacementOwner = "10000000-0000-4000-8000-000000000081";
        await db`insert into users (id,clerk_user_id,email)
          values (${replacementOwner},'user_service_new_owner','service-new-owner@example.test')`;
        await db`insert into identity_memberships (workspace_id,user_id)
          values (${workspace.id},${replacementOwner})`;
        await db`update identity_workspaces set owner_user_id=${replacementOwner}
          where id=${workspace.id}`;
        const demoted = await serviceDbOne.transaction((tx) =>
          requireServiceWorkspaceInTransaction(tx, capability, job, "member"),
        );
        expect(demoted.role).toBe("member");
        await expect(
          serviceDbOne.transaction((tx) =>
            requireServiceWorkspaceInTransaction(tx, capability, job, "owner"),
          ),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(
          serviceDbOne.transaction((tx) =>
            requireServiceWorkspaceInTransaction(
              tx,
              capability,
              {
                workspaceId: workspace.id,
                initiatorUserId: firstLegacy,
              },
              "member",
            ),
          ),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
        await db`delete from identity_memberships
          where workspace_id=${workspace.id} and user_id=${owner}`;
        await expect(
          serviceDbOne.transaction((tx) =>
            requireServiceWorkspaceInTransaction(tx, capability, job, "member"),
          ),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });

        const forged = { purpose: "identity.jobs.run" } as Parameters<
          typeof requireServiceWorkspaceInTransaction
        >[1];
        await expect(
          serviceDbOne.transaction((tx) =>
            requireServiceWorkspaceInTransaction(tx, forged, job, "member"),
          ),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run,billing.jobs.run";
        expect(() =>
          assertServiceCapability(capability, "billing.jobs.run"),
        ).toThrowError(IdentityError);
        process.env.INTERNAL_JOB_SCOPES = "billing.jobs.run";
        await expect(
          serviceDbOne.transaction((tx) =>
            requireServiceWorkspaceInTransaction(tx, capability, job, "member"),
          ),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      } finally {
        if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
        else process.env.INTERNAL_JOB_TOKEN = previousToken;
        if (previousScopes === undefined)
          delete process.env.INTERNAL_JOB_SCOPES;
        else process.env.INTERNAL_JOB_SCOPES = previousScopes;
      }
    });

    it("skips a busy workspace before release and reauthorizes after unlock", async () => {
      const previousToken = process.env.INTERNAL_JOB_TOKEN;
      const previousScopes = process.env.INTERNAL_JOB_SCOPES;
      const token = "native-skip-locked-service-token-0123456789";
      process.env.INTERNAL_JOB_TOKEN = token;
      process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
      const capability = requireServiceCapability(
        new Request("https://app.test/api/internal", {
          headers: { authorization: `Bearer ${token}` },
        }),
        "identity.jobs.run",
      );
      const actor = {
        userId: userId(owner),
        clerkUserId: "user_owner_test",
        sessionId: "session_test",
      } as Actor;
      const workspace = await createWorkspaceWithDb(serviceDbOne, actor, {
        name: "Service skip locked workspace",
        operationId: "30000000-0000-4000-8000-000000000101",
      });
      let releaseHolder!: () => void;
      let signalHeld!: () => void;
      const held = new Promise<void>((resolve) => {
        signalHeld = resolve;
      });
      const release = new Promise<void>((resolve) => {
        releaseHolder = resolve;
      });
      let holderReleased = false;
      const holder = (async () => {
        await serviceClientOne.begin(async (tx) => {
          await tx`select id from identity_workspaces where id=${workspace.id} for update`;
          signalHeld();
          await release;
        });
        holderReleased = true;
      })();
      try {
        await held;
        const callback = vi.fn(
          async (_tx: AppTx, ctx: { role: string }) => ctx.role,
        );
        const skipped = await tryWithServiceWorkspaceMutation(
          serviceDbTwo,
          capability,
          { workspaceId: workspace.id, initiatorUserId: owner },
          "owner",
          callback,
        );
        expect(skipped).toBeUndefined();
        expect(holderReleased).toBe(false);
        expect(callback).not.toHaveBeenCalled();

        releaseHolder();
        await holder;
        const afterUnlock = await tryWithServiceWorkspaceMutation(
          serviceDbTwo,
          capability,
          { workspaceId: workspace.id, initiatorUserId: owner },
          "owner",
          async (_tx, context) => context.role,
        );
        expect(afterUnlock).toBe("owner");
        expect(holderReleased).toBe(true);
      } finally {
        releaseHolder();
        await holder;
        if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
        else process.env.INTERNAL_JOB_TOKEN = previousToken;
        if (previousScopes === undefined)
          delete process.env.INTERNAL_JOB_SCOPES;
        else process.env.INTERNAL_JOB_SCOPES = previousScopes;
      }
    });

    it("returns the inserted audit UUID and preserves transaction validation and rollback", async () => {
      const actor = {
        userId: userId(owner),
        clerkUserId: "user_owner_test",
        sessionId: "session_test",
      } as Actor;
      const workspace = await createWorkspaceWithDb(serviceDbOne, actor, {
        name: "Audit receipt workspace",
        operationId: "30000000-0000-4000-8000-000000000091",
      });
      const event = {
        workspaceId: workspaceId(workspace.id),
        actorUserId: userId(owner),
        actorKind: "user" as const,
        action: "identity.workspace.renamed",
        targetType: "workspace",
        targetId: "audit-receipt-target",
        metadata: { fields: ["name"] },
      };
      const returnedId = await serviceDbOne.transaction((tx) =>
        appendAuditReturningId(tx, event),
      );
      expect(returnedId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      const [inserted] =
        await db`select id from identity_audit_events where id=${returnedId}`;
      expect(inserted.id).toBe(returnedId);

      let rolledBackId: string | undefined;
      await expect(
        serviceDbOne.transaction(async (tx) => {
          rolledBackId = await appendAuditReturningId(tx, {
            ...event,
            targetId: "audit-rollback-target",
          });
          throw new Error("rollback audit receipt");
        }),
      ).rejects.toThrow("rollback audit receipt");
      expect(rolledBackId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      if (!rolledBackId)
        throw new Error("Expected audit receipt before rollback");
      const rolledBack =
        await db`select id from identity_audit_events where id=${rolledBackId}`;
      expect(rolledBack).toHaveLength(0);

      await expect(
        serviceDbOne.transaction((tx) =>
          appendAuditReturningId(tx, {
            ...event,
            action: "identity.workspace.unregistered",
            targetId: "audit-invalid-action",
          }),
        ),
      ).rejects.toThrow("Invalid audit event");
      await expect(
        serviceDbOne.transaction((tx) =>
          appendAudit(tx, {
            ...event,
            action: "identity.workspace.unregistered",
            targetId: "audit-invalid-backcompat",
          }),
        ),
      ).rejects.toThrow("Invalid audit event");
    });
  },
);
void native;
