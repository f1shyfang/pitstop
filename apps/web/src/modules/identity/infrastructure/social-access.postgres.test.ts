import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/identity/social-permissions/route";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  assertSocialReconciliation,
  requireSocialReconciliationInTransaction,
} from "@/lib/jobs/social-reconciliation";
import { bindDatasetWorkspaceWithDb } from "../application/dataset-bindings";
import {
  authorizeSocialRetirement,
  readSocialPermissionsInTransaction,
  setSocialPermissionsInTransaction,
  socialIdentity,
} from "../application/social-access";
import { userId } from "../domain/ids";

const session = vi.hoisted(() => ({ userId: "", sessionId: "local" }));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => session }));
vi.mock("@/lib/db", () => ({ getDb: () => db }));

const connection = process.env.TEST_DATABASE_URL_UNPOOLED;
const namespace = `social_identity_${randomUUID().replaceAll("-", "")}`;
let admin: ReturnType<typeof postgres>;
let client: ReturnType<typeof postgres>;
let db: AppDb;

async function workspaceFixture() {
  const actor = () =>
    ({
      userId: userId(randomUUID()),
      clerkUserId: `user_${randomUUID()}`,
      sessionId: "session",
    }) as Actor;
  const owner = actor(),
    member = actor();
  const workspaceId = randomUUID(),
    datasetWorkspaceId = randomUUID();
  const membershipId = randomUUID();
  await client.begin(async (tx) => {
    for (const a of [owner, member]) {
      await tx`INSERT INTO users (id, clerk_user_id) VALUES (${a.userId}, ${a.clerkUserId})`;
    }
    await tx`INSERT INTO identity_workspaces (id, name, owner_user_id)
      VALUES (${workspaceId}, 'Social', ${owner.userId})`;
    await tx`INSERT INTO identity_memberships (id, workspace_id, user_id) VALUES
      (gen_random_uuid(), ${workspaceId}, ${owner.userId}),
      (${membershipId}, ${workspaceId}, ${member.userId})`;
    await tx`INSERT INTO dataset_workspaces (id, name) VALUES (${datasetWorkspaceId}, 'Dataset')`;
    await tx`INSERT INTO dataset_memberships (workspace_id, user_id, role) VALUES
      (${datasetWorkspaceId}, ${owner.clerkUserId}, 'administrator'),
      (${datasetWorkspaceId}, ${member.clerkUserId}, 'consumer')`;
  });
  await bindDatasetWorkspaceWithDb(db, owner, workspaceId, {
    datasetWorkspaceId,
    expectedVersion: 0,
    enabled: true,
  });
  return { workspaceId, datasetWorkspaceId, membershipId, owner, member };
}

async function fixture(generate = true) {
  const { workspaceId, datasetWorkspaceId, membershipId, owner, member } =
    await workspaceFixture();
  const id = { workspaceId, actorId: member.userId, operationId: randomUUID() };
  const locator = {
    ...id,
    reservationId: randomUUID(),
    evidenceId: randomUUID(),
  };
  const service = serviceCapabilityForCli("creative.jobs.run");
  const change = (by: Actor, expectedVersion: number, generate: boolean) =>
    db.transaction((tx) =>
      setSocialPermissionsInTransaction(
        tx,
        { workspaceId, actor: by },
        {
          actorId: member.userId,
          expectedVersion,
          read: true,
          write: false,
          generate,
        },
      ),
    );
  await change(owner, 0, generate);

  const inputHash = "a".repeat(64),
    requestHash = "b".repeat(64);
  const request = {
    operationId: id.operationId,
    inputHash,
    contextId: "ctx",
    purpose: "full",
    use: "generation",
    target: null,
  };
  const state = {
    id: id.operationId,
    purpose: "full",
    version: 1,
    phase: "queued",
    deadline: Date.now() + 600000,
  };
  await client`INSERT INTO creative_social_text_operations
    (workspace_id, actor_id, operation_id, request, reservation_id, state)
    VALUES (${workspaceId}, ${member.userId}, ${id.operationId}, ${JSON.stringify(request)}::jsonb,
       ${locator.reservationId}, ${JSON.stringify(state)}::jsonb)`;
  await client`INSERT INTO creative_social_operation_bindings
    (workspace_id, actor_id, operation_id, reservation_id, clerk_user_id, membership_id, dataset_workspace_id,
     binding_version, membership_version, permission_version, input_hash, request_hash, context_id, purpose)
    VALUES (${workspaceId}, ${member.userId}, ${id.operationId}, ${locator.reservationId},
      ${member.clerkUserId}, ${membershipId}, ${datasetWorkspaceId}, 1, 1, 1, ${inputHash}, ${requestHash}, 'ctx', 'full')`;
  const receipt = () => client`INSERT INTO creative_social_delivery_receipts
     (workspace_id, actor_id, operation_id, reservation_id, evidence_id, input_hash, request_hash, purpose, operation_version)
     VALUES (${workspaceId}, ${member.userId}, ${id.operationId}, ${locator.reservationId}, ${locator.evidenceId},
       ${inputHash}, ${requestHash}, 'full', 1)`;
  return {
    workspaceId,
    owner,
    member,
    change,
    service,
    locator,
    id,
    receipt,
    datasetWorkspaceId,
    scope: { actor: member, workspaceId },
    dispatch: () =>
      db.transaction((tx) => socialIdentity.authorizeDispatch(tx, service, id)),
  };
}

describe.skipIf(!connection)(
  "social Identity guards on native PostgreSQL",
  () => {
    beforeAll(async () => {
      if (!connection) throw new Error("Explicit disposable database required");
      const url = new URL(connection);
      if (
        !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
        !/^\/test_[a-z0-9_]+$/i.test(url.pathname)
      )
        throw new Error("Requires a local disposable test database");
      vi.stubEnv("APP_ORIGIN", "https://social.test");
      vi.stubEnv("INTERNAL_JOB_TOKEN", randomUUID());
      vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
      admin = postgres(connection, {
        max: 1,
        prepare: false,
        onnotice: () => {},
      });
      await admin.unsafe(`CREATE SCHEMA "${namespace}"`);
      client = postgres(connection, {
        prepare: false,
        onnotice: () => {},
        max: 4,
        connection: {
          search_path: namespace,
          lock_timeout: 5000,
          statement_timeout: 10000,
        },
      });
      for (const file of [
        "0000_create_users",
        "0001_sudden_salo",
        "0002_wakeful_mongu",
        "0003_identity_foundation",
        "0004_identity_dataset_bridge",
        "0060_creative_social_text_operations",
        "0061_social_generation_foundations",
      ]) {
        const ddl = await readFile(
          new URL(`../../../../drizzle/${file}.sql`, import.meta.url),
          "utf8",
        );
        for (const statement of ddl.split("--> statement-breakpoint")) {
          if (
            file === "0002_wakeful_mongu" &&
            !/^(?:CREATE TABLE|ALTER TABLE) "dataset_(?:memberships|workspaces)"/.test(
              statement.trim(),
            )
          )
            continue;
          if (
            file === "0061_social_generation_foundations" &&
            !/^(?:CREATE TABLE|ALTER TABLE) "creative_social_permissions"/.test(
              statement.trim(),
            )
          )
            continue;
          if (statement.trim())
            await client.unsafe(
              statement.replaceAll('"public".', `"${namespace}".`),
            );
        }
      }
      // Only the out-of-scope operation and receipt columns are projected.
      // The grant table and membership cascade use the deployed migration.
      await client.unsafe(`
      CREATE TABLE creative_social_operation_bindings (
        workspace_id uuid, actor_id uuid, operation_id varchar(200), reservation_id text,
        clerk_user_id text, membership_id uuid, dataset_workspace_id uuid,
        binding_version int, membership_version int, permission_version int, input_hash text, request_hash text,
        context_id text, purpose text, "use" text DEFAULT 'generation', target jsonb, PRIMARY KEY (workspace_id,actor_id,operation_id));
      CREATE TABLE creative_social_delivery_receipts (
        workspace_id uuid, actor_id uuid, operation_id varchar(200), reservation_id text, evidence_id uuid PRIMARY KEY,
        input_hash text, request_hash text, purpose text, operation_version int);
    `);
      db = drizzle(client, { schema });
    });
    afterAll(async () => {
      vi.unstubAllEnvs();
      await client?.end();
      if (admin) {
        await admin.unsafe(`DROP SCHEMA IF EXISTS "${namespace}" CASCADE`);
        await admin.end();
      }
    });

    it("bootstraps and revokes through the owner route with exact target, version and audit guards", async () => {
      const { owner, member, workspaceId, membershipId } =
        await workspaceFixture();
      const other = await workspaceFixture();
      const empty = { read: false, write: false, generate: false };
      const grants = { read: true, write: false, generate: true };
      const change = { actorId: member.userId, expectedVersion: 0, ...grants };
      const url = (workspace = workspaceId) =>
        `https://social.test/api/identity/social-permissions?workspaceId=${workspace}`;
      const get = () => GET(new Request(`${url()}&actorId=${member.userId}`));
      function post(body: object, workspace = workspaceId) {
        return POST(
          new Request(url(workspace), {
            method: "POST",
            headers: {
              origin: "https://social.test",
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          }),
        );
      }
      session.userId = member.clerkUserId;
      expect((await get()).status).toBe(403);
      expect((await post(change)).status).toBe(403);
      expect((await post({ ...change, actor: owner })).status).toBe(400);
      session.userId = owner.clerkUserId;
      expect((await post(change, other.workspaceId)).status).toBe(404);
      expect(
        (await post({ ...change, actorId: other.member.userId })).status,
      ).toBe(404);
      expect((await (await get()).json()).data).toEqual({
        ...empty,
        version: 0,
      });
      const attempts = await Promise.all([post(change), post(change)]);
      expect(attempts.map((r) => r.status).sort()).toEqual([200, 409]);
      expect((await (await get()).json()).data).toEqual({
        ...grants,
        version: 1,
      });
      const scope = { actor: member, workspaceId };
      await expect(
        db.transaction((tx) => socialIdentity.authorize(tx, scope, "generate")),
      ).resolves.toMatchObject({ permission: "generate" });
      await expect(
        db.transaction((tx) => authorizeSocialRetirement(tx, scope)),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      const revoke = { ...change, ...empty, expectedVersion: 1 };
      expect((await (await post(revoke)).json()).data).toEqual({ version: 2 });
      expect((await post(revoke)).status).toBe(409);
      expect((await (await get()).json()).data).toEqual({
        ...empty,
        version: 2,
      });
      for (const permission of ["read", "write", "generate"] as const)
        await expect(
          db.transaction((tx) =>
            socialIdentity.authorize(tx, scope, permission),
          ),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      const audit =
        await client`SELECT actor_user_id, target_id, metadata FROM identity_audit_events
        WHERE workspace_id=${workspaceId} AND action='identity.social_permissions.changed'
        ORDER BY metadata->>'version'`;
      expect([...audit]).toEqual(
        [grants, empty].map((flags, index) => ({
          actor_user_id: owner.userId,
          target_id: membershipId,
          metadata: { ...flags, version: index + 1 },
        })),
      );
      await client`UPDATE identity_dataset_bindings SET enabled=false WHERE workspace_id=${workspaceId}`;
      expect((await get()).status).toBe(404);
      expect((await post({ ...change, expectedVersion: 2 })).status).toBe(404);
    });

    it("allows retirement after unbinding only for a mapped member with write, never ordinary access or dispatch", async () => {
      const { owner, member, workspaceId, scope, dispatch } = await fixture();
      const retire = (actor = member) =>
        db.transaction((tx) =>
          authorizeSocialRetirement(tx, { workspaceId, actor }),
        );
      await expect(retire()).rejects.toMatchObject({ code: "FORBIDDEN" });
      await db.transaction((tx) =>
        setSocialPermissionsInTransaction(
          tx,
          { actor: owner, workspaceId },
          {
            actorId: member.userId,
            expectedVersion: 1,
            read: true,
            write: true,
            generate: true,
          },
        ),
      );
      await client`UPDATE identity_dataset_bindings SET enabled=false WHERE workspace_id=${workspaceId}`;
      await expect(retire()).resolves.toBeUndefined();
      await expect(retire({ ...member, sessionId: "" })).rejects.toMatchObject({
        code: "UNAUTHENTICATED",
      });
      await expect(
        retire({ ...member, clerkUserId: owner.clerkUserId }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(retire(owner)).rejects.toMatchObject({ code: "FORBIDDEN" });
      for (const permission of ["read", "write", "generate"] as const)
        await expect(
          db.transaction((tx) =>
            socialIdentity.authorize(tx, scope, permission),
          ),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(dispatch()).rejects.toMatchObject({ code: "NOT_FOUND" });
      await client`DELETE FROM identity_memberships WHERE workspace_id=${workspaceId} AND user_id=${member.userId}`;
      await expect(retire()).rejects.toMatchObject({ code: "NOT_FOUND" });
      await client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${member.userId})`;
      await expect(retire()).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("separates rights, requires an owner for changes and serializes concurrent grants", async () => {
      const { owner, member, scope, change, dispatch, workspaceId } =
        await fixture(false);
      await expect(
        db.transaction((tx) => socialIdentity.authorize(tx, scope, "read")),
      ).resolves.toMatchObject({ permission: "read" });
      for (const permission of [
        "write",
        "generate",
        "manage_grants",
      ] as const) {
        await expect(
          db.transaction((tx) =>
            socialIdentity.authorize(tx, scope, permission),
          ),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
      await expect(dispatch()).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(change(member, 1, true)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      const results = await Promise.allSettled([
        change(owner, 1, true),
        change(owner, 1, true),
      ]);
      expect(
        results.filter((result) => result.status === "fulfilled"),
      ).toHaveLength(1);
      expect(
        results.find((result) => result.status === "rejected")?.reason,
      ).toMatchObject({ code: "CONFLICT" });
      expect(
        await client`SELECT id FROM identity_audit_events
      WHERE workspace_id = ${workspaceId} AND action = 'identity.social_permissions.changed'`,
      ).toHaveLength(2);
      await expect(
        db.transaction((tx) => socialIdentity.authorize(tx, scope, "generate")),
      ).resolves.toMatchObject({ permission: "generate" });
      // A new grant does not revive the old operation's authorization.
      await expect(dispatch()).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("checks the original operation and current mapping without fabricating a session", async () => {
      const {
        owner,
        member,
        scope,
        id,
        service,
        dispatch,
        datasetWorkspaceId,
      } = await fixture();
      expect(await dispatch()).toEqual({
        ...id,
        permission: "generate",
        bindingVersion: 1,
        membershipVersion: 1,
        datasetWorkspaceId,
      });
      await expect(
        db.transaction((tx) =>
          socialIdentity.authorizeDispatch(tx, service, {
            ...id,
            operationId: randomUUID(),
          }),
        ),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      const replacement = `user_${randomUUID()}`;
      await client`INSERT INTO dataset_memberships (workspace_id,user_id,role) VALUES (${datasetWorkspaceId},${replacement},'consumer')`;
      await client`UPDATE users SET clerk_user_id=${replacement} WHERE id=${member.userId}`;
      await expect(
        db.transaction((tx) => socialIdentity.authorize(tx, scope, "read")),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(
        await db.transaction((tx) =>
          readSocialPermissionsInTransaction(
            tx,
            { actor: owner, workspaceId: scope.workspaceId },
            member.userId,
          ),
        ),
      ).toEqual({
        version: 1,
        read: false,
        write: false,
        generate: false,
      });
      await expect(dispatch()).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("denies queued legacy generate-only jobs even when the grant version matches", async () => {
      const { dispatch, id, scope } = await fixture();
      await expect(dispatch()).resolves.toMatchObject(id);
      // A legacy binding could be created with only can_generate. Keep its
      // original version so the binding fence does not mask the missing read.
      await client`UPDATE creative_social_permissions SET can_read=false
        WHERE workspace_id=${id.workspaceId} AND actor_id=${id.actorId}`;
      await expect(
        db.transaction((tx) => socialIdentity.authorize(tx, scope, "generate")),
      ).resolves.toMatchObject({ permission: "generate" });
      await expect(dispatch()).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("sees binding and membership revocation in the caller transaction and respects rollback", async () => {
      const { scope, id, service, dispatch, datasetWorkspaceId, workspaceId } =
        await fixture();
      await expect(
        db.transaction(async (tx) => {
          await tx.execute(
            sql`UPDATE dataset_memberships SET enabled=false WHERE workspace_id=${datasetWorkspaceId}`,
          );
          await expect(
            socialIdentity.authorize(tx, scope, "read"),
          ).rejects.toMatchObject({ code: "NOT_FOUND" });
          await expect(
            socialIdentity.authorizeDispatch(tx, service, id),
          ).rejects.toMatchObject({ code: "NOT_FOUND" });
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      await expect(dispatch()).resolves.toMatchObject(id);
      await client`UPDATE identity_dataset_bindings SET version=version+1 WHERE workspace_id=${workspaceId}`;
      await expect(dispatch()).rejects.toMatchObject({ code: "NOT_FOUND" });
      await client`UPDATE identity_dataset_bindings SET enabled=false WHERE workspace_id=${workspaceId}`;
      await expect(
        db.transaction((tx) => socialIdentity.authorize(tx, scope, "read")),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("blocks expired jobs, mismatched targets and a removed initiator on a queued operation", async () => {
      const { dispatch, id, service, member, workspaceId } = await fixture();
      await expect(
        db.transaction(async (tx) => {
          await tx.execute(sql`UPDATE creative_social_text_operations SET state=jsonb_set(state,'{deadline}','1')
          WHERE workspace_id=${workspaceId}`);
          await expect(
            socialIdentity.authorizeDispatch(tx, service, id),
          ).rejects.toMatchObject({ code: "NOT_FOUND" });
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      await expect(
        db.transaction(async (tx) => {
          await tx.execute(sql`UPDATE creative_social_text_operations SET request=jsonb_set(request,'{target}','{}')
          WHERE workspace_id=${workspaceId}`);
          await expect(
            socialIdentity.authorizeDispatch(tx, service, id),
          ).rejects.toMatchObject({ code: "NOT_FOUND" });
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      await expect(dispatch()).resolves.toMatchObject(id);
      await client`DELETE FROM identity_memberships WHERE workspace_id=${workspaceId} AND user_id=${member.userId}`;
      await expect(dispatch()).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("allows only exact existing-effect reconciliation after removal, with no read or dispatch", async () => {
      const {
        workspaceId,
        member,
        scope,
        service,
        locator,
        dispatch,
        receipt,
      } = await fixture();
      const reconcile = () =>
        db.transaction((tx) =>
          requireSocialReconciliationInTransaction(tx, service, locator),
        );
      await expect(reconcile()).rejects.toMatchObject({ code: "NOT_FOUND" });
      await client`UPDATE creative_social_text_operations SET state=jsonb_set(state,'{phase}','"cancelled"')
      WHERE workspace_id=${workspaceId}`;
      await expect(dispatch()).rejects.toMatchObject({ code: "NOT_FOUND" });
      await receipt();
      await client`DELETE FROM identity_memberships WHERE workspace_id=${workspaceId} AND user_id=${member.userId}`;
      await expect(dispatch()).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        db.transaction((tx) => socialIdentity.authorize(tx, scope, "read")),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      const context = await db.transaction(async (tx) => {
        const grant = await requireSocialReconciliationInTransaction(
          tx,
          service,
          locator,
        );
        assertSocialReconciliation(tx, grant, locator);
        return grant;
      });
      await expect(
        db.transaction(async (tx) =>
          assertSocialReconciliation(tx, context, locator),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      for (const key of Object.keys(locator)) {
        await expect(
          db.transaction((tx) =>
            requireSocialReconciliationInTransaction(tx, service, {
              ...locator,
              [key]: randomUUID(),
            }),
          ),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      }
      await client`UPDATE creative_social_delivery_receipts SET request_hash=repeat('0',64) WHERE evidence_id=${locator.evidenceId}`;
      await expect(reconcile()).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  },
);
