import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb, AppTx } from "@/lib/db";
import * as dbSchema from "@/lib/db/schema";
import {
  requireServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { identityNativeTarget } from "@/modules/identity/infrastructure/identity-native.test-fixture";
import { userId } from "../domain/ids";
import { requireServiceOwnerProvenanceInTransaction } from "./service-workspace-provenance";
import { removeMemberWithDb, transferOwnershipWithDb } from "./workspaces";

const canonicalTarget = identityNativeTarget();
const databaseUrl =
  canonicalTarget?.raw ??
  process.env.SLOWLANE_TEST_IDENTITY_PROVENANCE_DATABASE_URL_UNPOOLED;
type Settled<T> = Promise<
  { status: "fulfilled"; value: T } | { status: "rejected"; reason: unknown }
>;
const native = describe.skipIf(!databaseUrl)(
  "Identity service owner provenance on guarded PostgreSQL",
  () => {
    const schemaName = `identity_provenance_${randomUUID().replaceAll("-", "")}`;
    const token = "native-identity-owner-provenance-token-0123456789";
    let admin: ReturnType<typeof postgres> | undefined;
    let clientOne: ReturnType<typeof postgres> | undefined;
    let observer: ReturnType<typeof postgres> | undefined;
    let serviceDbOne: AppDb;
    let schemaCreated = false;
    let previousToken: string | undefined;
    let previousScopes: string | undefined;
    let previousAppOrigin: string | undefined;
    let previousFetchDescriptor: PropertyDescriptor | undefined;
    let outboundCalls = 0;

    function guardedUrl(): URL {
      if (canonicalTarget) return canonicalTarget.url;
      if (!databaseUrl) throw new Error("Native target URL is not configured");
      const url = new URL(databaseUrl);
      const allocatedCurrentTarget =
        url.hostname === "127.0.0.1" &&
        url.port === "55484" &&
        url.pathname === "/test_identitycanonical_20261105" &&
        decodeURIComponent(url.username) === "backend_test";
      const previouslyGuardedTarget =
        url.hostname === "127.0.0.1" &&
        url.port === "55432" &&
        url.pathname === "/slowlane_test_identity_provenance_20261026" &&
        decodeURIComponent(url.username) === "slowlane_test";
      if (
        !["postgres:", "postgresql:"].includes(url.protocol) ||
        (!allocatedCurrentTarget && !previouslyGuardedTarget) ||
        url.password ||
        url.search ||
        url.hash ||
        databaseUrl === process.env.DATABASE_URL ||
        databaseUrl === process.env.DATABASE_URL_UNPOOLED ||
        databaseUrl === process.env.TEST_DATABASE_URL ||
        databaseUrl === process.env.TEST_DATABASE_URL_UNPOOLED
      )
        throw new Error("Identity provenance target URL is invalid");
      return url;
    }

    function issueCapability(): ServiceCapability {
      process.env.INTERNAL_JOB_TOKEN = token;
      process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
      return requireServiceCapability(
        new Request("http://127.0.0.1:3200/api/internal/identity", {
          headers: { authorization: `Bearer ${token}` },
        }),
        "identity.jobs.run",
      );
    }

    function requireClientOne() {
      if (!clientOne) throw new Error("Native fixture is not connected");
      return clientOne;
    }

    async function createLegacyWorkspaceFixture(actor: Actor, name: string) {
      const id = randomUUID();
      await requireClientOne().begin(async (tx) => {
        await tx`insert into identity_preferences (user_id)
          values (${actor.userId}) on conflict (user_id) do nothing`;
        await tx`insert into identity_workspaces (id,name,owner_user_id)
          values (${id},${name},${actor.userId})`;
        await tx`insert into identity_memberships (workspace_id,user_id)
          values (${id},${actor.userId})`;
        await tx`insert into identity_workspace_preferences (workspace_id)
          values (${id})`;
        await tx`insert into identity_member_preferences (workspace_id,user_id)
          values (${id},${actor.userId})`;
      });
      return { id };
    }

    async function addMember(workspace: string, member: string) {
      if (!clientOne) throw new Error("Native fixture is not connected");
      await clientOne.begin(async (tx) => {
        await tx`insert into identity_memberships (workspace_id,user_id)
          values (${workspace},${member})`;
        await tx`insert into identity_member_preferences (workspace_id,user_id)
          values (${workspace},${member})`;
      });
    }

    function settled<T>(promise: Promise<T>): Settled<T> {
      return promise.then(
        (value) => ({ status: "fulfilled" as const, value }),
        (reason: unknown) => ({ status: "rejected" as const, reason }),
      );
    }

    async function within<T>(promise: Promise<T>, label: string, ms = 8_000) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          promise,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`Timed out waiting for ${label}`)),
              ms,
            );
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    function makeClient(applicationName: string) {
      return postgres(guardedUrl().toString(), {
        max: 1,
        prepare: false,
        connect_timeout: 10,
        connection: {
          search_path: `"${schemaName}",public`,
          application_name: applicationName,
          statement_timeout: 10_000,
          lock_timeout: 7_000,
        },
      });
    }

    function holdOwnerProvenance(workspace: string, initiator: string) {
      const applicationName = `identity-provenance-producer-${randomUUID().slice(0, 8)}`;
      const client = makeClient(applicationName);
      const database = drizzle(client, {
        schema: dbSchema,
      }) as unknown as AppDb;
      let signal!: () => void;
      let openGate!: () => void;
      const ready = new Promise<void>((resolve) => (signal = resolve));
      const gate = new Promise<void>((resolve) => (openGate = resolve));
      const outcome = settled(
        database.transaction(async (tx) => {
          const snapshot = await requireServiceOwnerProvenanceInTransaction(
            tx,
            issueCapability(),
            { workspaceId: workspace, initiatorUserId: initiator },
          );
          signal();
          await gate;
          return snapshot;
        }),
      );
      return { applicationName, client, ready, release: openGate, outcome };
    }

    async function waitForBlockedAppTx(applicationName: string) {
      if (!observer) throw new Error("Native observer is not connected");
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const [blocked] = await observer`
          select wait_event_type
          from pg_stat_activity
          where application_name=${applicationName}
        `;
        if (blocked?.wait_event_type === "Lock") return;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      throw new Error(`Timed out waiting for ${applicationName} to block`);
    }

    beforeAll(async () => {
      previousFetchDescriptor = Object.getOwnPropertyDescriptor(
        globalThis,
        "fetch",
      );
      globalThis.fetch = async () => {
        outboundCalls += 1;
        throw new Error(
          "Unexpected outbound request blocked by native fixture",
        );
      };
      previousToken = process.env.INTERNAL_JOB_TOKEN;
      previousScopes = process.env.INTERNAL_JOB_SCOPES;
      previousAppOrigin = process.env.APP_ORIGIN;
      process.env.APP_ORIGIN = "http://127.0.0.1:3200";
      const url = guardedUrl();
      const expectedOid =
        process.env.SLOWLANE_TEST_IDENTITY_PROVENANCE_DATABASE_OID;
      const expectedAddress =
        process.env.SLOWLANE_TEST_IDENTITY_PROVENANCE_SERVER_ADDRESS;
      const expectedPort = Number(
        process.env.SLOWLANE_TEST_IDENTITY_PROVENANCE_SERVER_PORT,
      );
      const expectedPostmasterStart =
        process.env.SLOWLANE_TEST_IDENTITY_PROVENANCE_POSTMASTER_START;
      const currentTarget = url.pathname === "/test_identitycanonical_20261105";
      if (
        !canonicalTarget &&
        !currentTarget &&
        (!expectedOid ||
          !expectedAddress ||
          !expectedPort ||
          !expectedPostmasterStart)
      )
        throw new Error(
          "Prior Identity provenance target attestation is incomplete",
        );
      const connectOptions = {
        prepare: false,
        connect_timeout: 10,
        connection: { statement_timeout: 15_000, lock_timeout: 5_000 },
        onnotice: () => {},
      } as const;
      admin = postgres(url.toString(), { ...connectOptions, max: 1 });
      if (canonicalTarget) await canonicalTarget.attest(admin);
      else {
        const [identity] = await admin`
        select current_database() as database_name,
               session_user as session_user,
               current_user as current_user,
               d.oid::text as database_oid,
               pg_get_userbyid(d.datdba) as database_owner,
               current_setting('server_version_num')::int as version_num,
               inet_server_addr()::text as server_address,
               inet_server_port() as server_port,
               pg_postmaster_start_time()::text as postmaster_start
        from pg_database d where d.datname=current_database()
      `;
        if (
          identity?.database_name !== url.pathname.slice(1) ||
          identity.session_user !== decodeURIComponent(url.username) ||
          identity.current_user !== decodeURIComponent(url.username) ||
          identity.database_owner !== decodeURIComponent(url.username) ||
          (currentTarget &&
            (identity.database_oid !== "126576" ||
              identity.version_num !== 170011 ||
              identity.server_address?.split("/")[0] !== "127.0.0.1" ||
              identity.server_port !== 55484)) ||
          (!currentTarget &&
            (identity.database_oid !== expectedOid ||
              identity.version_num !== 180006 ||
              identity.server_address !== expectedAddress ||
              identity.server_port !== expectedPort ||
              identity.postmaster_start !== expectedPostmasterStart))
        )
          throw new Error(
            `Identity provenance target identity changed: ${JSON.stringify(identity)}`,
          );
      }
      await admin.unsafe(`create schema "${schemaName}"`);
      schemaCreated = true;
      const connection = (applicationName: string) =>
        postgres(url.toString(), {
          ...connectOptions,
          max: 1,
          connection: {
            search_path: `"${schemaName}",public`,
            application_name: applicationName,
            statement_timeout: 15_000,
            lock_timeout: 5_000,
          },
        });
      clientOne = connection(`identity-provenance-one-${schemaName.slice(-8)}`);
      observer = connection(
        `identity-provenance-observer-${schemaName.slice(-8)}`,
      );
      serviceDbOne = drizzle(clientOne, {
        schema: dbSchema,
      }) as unknown as AppDb;
      const journal = JSON.parse(
        await readFile(
          fileURLToPath(
            new URL("../../../../drizzle/meta/_journal.json", import.meta.url),
          ),
          "utf8",
        ),
      ) as { entries: Array<{ tag: string }> };
      for (const { tag } of journal.entries) {
        const canonical = await readFile(
          fileURLToPath(
            new URL(`../../../../drizzle/${tag}.sql`, import.meta.url),
          ),
          "utf8",
        );
        await runMigration(
          canonical
            .replaceAll('"public".', `"${schemaName}".`)
            .replaceAll("public.", `"${schemaName}".`),
        );
      }
    }, 60_000);

    async function runMigration(migration: string) {
      if (!clientOne) throw new Error("Native fixture is not connected");
      await clientOne.begin(async (tx) => {
        for (const statement of migration
          .split(/-->\s*statement-breakpoint/g)
          .map((part) => part.trim())
          .filter(Boolean))
          await tx.unsafe(statement);
      });
    }

    afterAll(async () => {
      try {
        expect(outboundCalls).toBe(0);
      } finally {
        try {
          if (previousToken === undefined)
            delete process.env.INTERNAL_JOB_TOKEN;
          else process.env.INTERNAL_JOB_TOKEN = previousToken;
          if (previousScopes === undefined)
            delete process.env.INTERNAL_JOB_SCOPES;
          else process.env.INTERNAL_JOB_SCOPES = previousScopes;
          if (previousAppOrigin === undefined) delete process.env.APP_ORIGIN;
          else process.env.APP_ORIGIN = previousAppOrigin;
          await Promise.allSettled([
            clientOne?.end({ timeout: 5 }),
            observer?.end({ timeout: 5 }),
          ]);
          if (admin && schemaCreated)
            await admin.unsafe(`drop schema if exists "${schemaName}" cascade`);
        } finally {
          try {
            if (admin) await admin.end({ timeout: 5 });
          } finally {
            if (previousFetchDescriptor)
              Object.defineProperty(
                globalThis,
                "fetch",
                previousFetchDescriptor,
              );
            else Reflect.deleteProperty(globalThis, "fetch");
          }
        }
      }
    });

    it("derives persisted owner provenance and denies forged, disabled, and changed owners", async () => {
      const owner = randomUUID();
      const nextOwner = randomUUID();
      await requireClientOne()`insert into users (id,email,clerk_user_id) values
        (${owner},'provenance-owner@example.test','provenance-owner'),
        (${nextOwner},'provenance-next-owner@example.test','provenance-next-owner')`;
      const actor = {
        userId: userId(owner),
        clerkUserId: "provenance-owner",
        sessionId: "identity-provenance-session",
      } as Actor;
      const workspace = await createLegacyWorkspaceFixture(
        actor,
        "Identity owner provenance",
      );
      await addMember(workspace.id, nextOwner);
      const capability = issueCapability();
      const tuple = await serviceDbOne.transaction((tx) =>
        requireServiceOwnerProvenanceInTransaction(tx, capability, {
          workspaceId: workspace.id,
          initiatorUserId: owner,
        }),
      );
      const [persisted] = await requireClientOne()`
        select w.version, w.owner_user_id, m.id as membership_id
        from identity_workspaces w join identity_memberships m
          on m.workspace_id=w.id and m.user_id=${owner}
        where w.id=${workspace.id}
      `;
      expect(tuple).toMatchObject({
        workspaceId: workspace.id,
        workspaceVersion: persisted.version,
        ownerUserId: owner,
        initiatorUserId: owner,
        membershipId: persisted.membership_id,
        purpose: "identity.jobs.run",
      });
      expect(Object.isFrozen(tuple)).toBe(true);
      const [beforeRollback] = await requireClientOne()`
        select (select count(*)::int from identity_workspaces) as workspaces,
               (select count(*)::int from identity_memberships) as memberships,
               (select count(*)::int from identity_audit_events) as audits
      `;
      await expect(
        serviceDbOne.transaction(async (tx) => {
          const reconstructed =
            await requireServiceOwnerProvenanceInTransaction(tx, capability, {
              workspaceId: workspace.id,
              initiatorUserId: owner,
            });
          expect(reconstructed).toEqual(tuple);
          throw new Error("rollback provenance observation");
        }),
      ).rejects.toThrow("rollback provenance observation");
      const [afterRollback] = await requireClientOne()`
        select (select count(*)::int from identity_workspaces) as workspaces,
               (select count(*)::int from identity_memberships) as memberships,
               (select count(*)::int from identity_audit_events) as audits
      `;
      expect(afterRollback).toEqual(beforeRollback);

      const forged = { purpose: "identity.jobs.run" } as ServiceCapability;
      await expect(
        serviceDbOne.transaction((tx) =>
          requireServiceOwnerProvenanceInTransaction(tx, forged, {
            workspaceId: workspace.id,
            initiatorUserId: owner,
          }),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      process.env.INTERNAL_JOB_SCOPES = "";
      await expect(
        serviceDbOne.transaction((tx) =>
          requireServiceOwnerProvenanceInTransaction(tx, capability, {
            workspaceId: workspace.id,
            initiatorUserId: owner,
          }),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";

      await transferOwnershipWithDb(
        serviceDbOne,
        actor,
        workspace.id,
        nextOwner,
        1,
      );
      await expect(
        serviceDbOne.transaction((tx) =>
          requireServiceOwnerProvenanceInTransaction(tx, capability, {
            workspaceId: workspace.id,
            initiatorUserId: owner,
          }),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      const nextTuple = await serviceDbOne.transaction((tx) =>
        requireServiceOwnerProvenanceInTransaction(tx, capability, {
          workspaceId: workspace.id,
          initiatorUserId: nextOwner,
        }),
      );
      expect(nextTuple.ownerUserId).toBe(nextOwner);
      expect(nextTuple.workspaceVersion).toBe(2);

      await removeMemberWithDb(
        serviceDbOne,
        {
          ...actor,
          userId: userId(nextOwner),
          clerkUserId: "provenance-next-owner",
        },
        workspace.id,
        owner,
      );
      await expect(
        serviceDbOne.transaction((tx) =>
          requireServiceOwnerProvenanceInTransaction(tx, capability, {
            workspaceId: workspace.id,
            initiatorUserId: owner,
          }),
        ),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("waits behind actual ownership transfer and rechecks after the lock is released", async () => {
      const owner = randomUUID();
      const successor = randomUUID();
      await requireClientOne()`insert into users (id,email,clerk_user_id) values
        (${owner},'race-owner@example.test','race-owner'),
        (${successor},'race-successor@example.test','race-successor')`;
      const actor = {
        userId: userId(owner),
        clerkUserId: "race-owner",
        sessionId: "identity-provenance-race-session",
      } as Actor;
      const workspace = await createLegacyWorkspaceFixture(
        actor,
        "Identity owner provenance race",
      );
      await addMember(workspace.id, successor);

      let locked!: () => void;
      let release!: () => void;
      const lockReady = new Promise<void>((resolve) => (locked = resolve));
      const gate = new Promise<void>((resolve) => (release = resolve));
      const transferAppName = `identity-provenance-transfer-${schemaName.slice(-8)}`;
      const transferClient = makeClient(transferAppName);
      const transferDb = drizzle(transferClient, {
        schema: dbSchema,
      }) as unknown as AppDb;
      const gatedTransferDb = new Proxy(transferDb, {
        get(target, property) {
          if (property === "transaction")
            return (callback: (tx: AppTx) => Promise<unknown>) =>
              transferDb.transaction(async (tx) => {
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
                        locked();
                        await gate;
                        return result;
                      };
                    return typeof value === "function"
                      ? value.bind(txTarget)
                      : value;
                  },
                });
                return callback(wrapped as AppTx);
              });
          return Reflect.get(target, property);
        },
      }) as AppDb;
      const transfer = transferOwnershipWithDb(
        gatedTransferDb,
        actor,
        workspace.id,
        successor,
        1,
      );
      const transferOutcome = settled(transfer);
      let waitingClient: ReturnType<typeof postgres> | undefined;
      let checkingOutcome: Settled<unknown> | undefined;
      try {
        await within(lockReady, "Identity transfer lock readiness");
        const applicationName = `identity-provenance-wait-${schemaName.slice(-8)}`;
        waitingClient = makeClient(applicationName);
        const waitingDb = drizzle(waitingClient, {
          schema: dbSchema,
        }) as unknown as AppDb;
        checkingOutcome = settled(
          waitingDb.transaction((tx) =>
            requireServiceOwnerProvenanceInTransaction(tx, issueCapability(), {
              workspaceId: workspace.id,
              initiatorUserId: owner,
            }),
          ),
        );
        await waitForBlockedAppTx(applicationName);
        release();
        const result = await within(transferOutcome, "Identity transfer drain");
        expect(result.status).toBe("fulfilled");
        const checked = await within(checkingOutcome, "provenance check drain");
        expect(checked).toMatchObject({
          status: "rejected",
          reason: { code: "FORBIDDEN" },
        });
      } finally {
        release();
        await Promise.all([
          within(transferOutcome, "Identity transfer cleanup").catch(
            () => undefined,
          ),
          checkingOutcome
            ? within(checkingOutcome, "provenance check cleanup").catch(
                () => undefined,
              )
            : Promise.resolve(),
        ]);
        if (waitingClient) await waitingClient.end({ timeout: 5 });
        await transferClient.end({ timeout: 5 });
      }

      const secondWorkspace = await createLegacyWorkspaceFixture(
        actor,
        "Identity scope disable wait",
      );
      let holderLocked!: () => void;
      let releaseHolder!: () => void;
      const holderReady = new Promise<void>(
        (resolve) => (holderLocked = resolve),
      );
      const holderGate = new Promise<void>(
        (resolve) => (releaseHolder = resolve),
      );
      const holderName = `identity-provenance-holder-${schemaName.slice(-8)}`;
      const holderClient = makeClient(holderName);
      const holder = settled(
        holderClient.begin(async (tx) => {
          await tx`select id from identity_workspaces where id=${secondWorkspace.id} for update`;
          holderLocked();
          await holderGate;
        }),
      );
      let scopeClient: ReturnType<typeof postgres> | undefined;
      let pendingOutcome: Settled<unknown> | undefined;
      try {
        await within(holderReady, "scope holder lock readiness");
        const applicationName = `identity-provenance-scope-${schemaName.slice(-8)}`;
        scopeClient = makeClient(applicationName);
        const scopeDb = drizzle(scopeClient, {
          schema: dbSchema,
        }) as unknown as AppDb;
        pendingOutcome = settled(
          scopeDb.transaction((tx) =>
            requireServiceOwnerProvenanceInTransaction(tx, issueCapability(), {
              workspaceId: secondWorkspace.id,
              initiatorUserId: owner,
            }),
          ),
        );
        await waitForBlockedAppTx(applicationName);
        process.env.INTERNAL_JOB_SCOPES = "";
        releaseHolder();
        await within(holder, "scope holder drain");
        expect(
          await within(pendingOutcome, "disabled provenance drain"),
        ).toMatchObject({
          status: "rejected",
          reason: { code: "FORBIDDEN" },
        });
      } finally {
        releaseHolder();
        await Promise.all([
          within(holder, "scope holder cleanup").catch(() => undefined),
          pendingOutcome
            ? within(pendingOutcome, "disabled provenance cleanup").catch(
                () => undefined,
              )
            : Promise.resolve(),
        ]);
        if (scopeClient) await scopeClient.end({ timeout: 5 });
        await holderClient.end({ timeout: 5 });
        process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
      }
    });

    it("lets an owner provenance transaction finish before transfer and member removal", async () => {
      const owner = randomUUID();
      const successor = randomUUID();
      await requireClientOne()`insert into users (id,email,clerk_user_id) values
        (${owner},'producer-owner@example.test','producer-owner'),
        (${successor},'producer-successor@example.test','producer-successor')`;
      const ownerActor = {
        userId: userId(owner),
        clerkUserId: "producer-owner",
        sessionId: "identity-provenance-producer-owner",
      } as Actor;
      const successorActor = {
        userId: userId(successor),
        clerkUserId: "producer-successor",
        sessionId: "identity-provenance-producer-successor",
      } as Actor;
      const workspace = await createLegacyWorkspaceFixture(
        ownerActor,
        "Identity producer lock ordering",
      );
      await addMember(workspace.id, successor);

      const transferHold = holdOwnerProvenance(workspace.id, owner);
      const transferAppName = `identity-provenance-transfer-wait-${schemaName.slice(-8)}`;
      const transferClient = makeClient(transferAppName);
      const transferDb = drizzle(transferClient, {
        schema: dbSchema,
      }) as unknown as AppDb;
      const transferOutcome = settled(
        (async () => {
          await within(transferHold.ready, "producer before transfer");
          return transferOwnershipWithDb(
            transferDb,
            ownerActor,
            workspace.id,
            successor,
            1,
          );
        })(),
      );
      try {
        await within(transferHold.ready, "producer before transfer");
        await waitForBlockedAppTx(transferAppName);
        transferHold.release();
        const result = await within(
          transferOutcome,
          "transfer contender start and drain",
        );
        expect(result).toMatchObject({
          status: "fulfilled",
          value: { ownerUserId: successor, version: 2 },
        });
        expect(
          await within(transferHold.outcome, "producer transfer commit"),
        ).toMatchObject({
          status: "fulfilled",
          value: {
            workspaceId: workspace.id,
            ownerUserId: owner,
            initiatorUserId: owner,
          },
        });
      } finally {
        transferHold.release();
        await Promise.all([
          within(transferOutcome, "transfer contender cleanup").catch(
            () => undefined,
          ),
          within(transferHold.outcome, "producer transfer cleanup").catch(
            () => undefined,
          ),
        ]);
        await transferClient.end({ timeout: 5 });
        await transferHold.client.end({ timeout: 5 });
      }
      await expect(
        serviceDbOne.transaction((tx) =>
          requireServiceOwnerProvenanceInTransaction(tx, issueCapability(), {
            workspaceId: workspace.id,
            initiatorUserId: owner,
          }),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      const successorTuple = await serviceDbOne.transaction((tx) =>
        requireServiceOwnerProvenanceInTransaction(tx, issueCapability(), {
          workspaceId: workspace.id,
          initiatorUserId: successor,
        }),
      );
      expect(successorTuple.ownerUserId).toBe(successor);
      expect(successorTuple.workspaceVersion).toBe(2);

      const removalHold = holdOwnerProvenance(workspace.id, successor);
      const removalAppName = `identity-provenance-removal-wait-${schemaName.slice(-8)}`;
      const removalClient = makeClient(removalAppName);
      const removalDb = drizzle(removalClient, {
        schema: dbSchema,
      }) as unknown as AppDb;
      const removalOutcome = settled(
        (async () => {
          await within(removalHold.ready, "producer before member removal");
          return removeMemberWithDb(
            removalDb,
            successorActor,
            workspace.id,
            owner,
          );
        })(),
      );
      try {
        await within(removalHold.ready, "producer before member removal");
        await waitForBlockedAppTx(removalAppName);
        removalHold.release();
        expect(
          await within(
            removalOutcome,
            "member removal contender start and drain",
          ),
        ).toMatchObject({
          status: "fulfilled",
          value: { removed: true },
        });
        expect(
          await within(removalHold.outcome, "producer removal commit"),
        ).toMatchObject({
          status: "fulfilled",
          value: { workspaceId: workspace.id, ownerUserId: successor },
        });
      } finally {
        removalHold.release();
        await Promise.all([
          within(removalOutcome, "member removal contender cleanup").catch(
            () => undefined,
          ),
          within(removalHold.outcome, "producer removal cleanup").catch(
            () => undefined,
          ),
        ]);
        await removalClient.end({ timeout: 5 });
        await removalHold.client.end({ timeout: 5 });
      }
      await expect(
        serviceDbOne.transaction((tx) =>
          requireServiceOwnerProvenanceInTransaction(tx, issueCapability(), {
            workspaceId: workspace.id,
            initiatorUserId: owner,
          }),
        ),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      const finalTuple = await serviceDbOne.transaction((tx) =>
        requireServiceOwnerProvenanceInTransaction(tx, issueCapability(), {
          workspaceId: workspace.id,
          initiatorUserId: successor,
        }),
      );
      expect(finalTuple.ownerUserId).toBe(successor);
    });
  },
);

void native;
