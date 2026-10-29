import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const clerkBoundary = vi.hoisted(() => ({ subject: "" }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({
    userId: clerkBoundary.subject,
    sessionId: "pilot-native-session",
  })),
  currentUser: vi.fn(),
}));

const authorityEnabled = Boolean(process.env.MVP_PILOT_TEST_GRANT_FILE);
let fixtureUrl = "";
let ownsDatabaseUrl = false;

describe.skipIf(!authorityEnabled)(
  "free pilot producer on the prepared native fixture",
  () => {
    let closeDb: typeof import("@/lib/db").closeDb | undefined;
    let db!: ReturnType<typeof import("@/lib/db").getDb>;
    let actor!: Awaited<
      ReturnType<typeof import("@/lib/auth/actor").requireActor>
    >;
    let firstWorkspaceId = "";
    let sourceOperationId = "";
    let subject = "";

    beforeAll(async () => {
      if (process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED)
        throw new Error("Native pilot test refuses inherited database URLs.");
      const {
        loadNativeAuthority,
        fixtureDatabaseUrl,
        assertFixtureDatabaseUrl,
      } = await import("../../../../scripts/recovery/mvp-pilot-test-authority");
      const grant = await loadNativeAuthority("mvp-pilot-native-b1");
      const databaseUrl = fixtureDatabaseUrl(grant, process.env.PGPASSWORD);
      assertFixtureDatabaseUrl(databaseUrl, grant, process.env.PGPASSWORD);
      fixtureUrl = databaseUrl;
      process.env.DATABASE_URL = databaseUrl;
      ownsDatabaseUrl = true;

      const appDb = await import("@/lib/db");
      closeDb = appDb.closeDb;
      db = appDb.getDb();
      const [identity] = (await db.execute(sql`
      SELECT current_database() AS database_name,
             current_user AS role_name,
             inet_server_addr()::text AS server_address,
             inet_server_port() AS server_port,
             (SELECT oid::text FROM pg_database WHERE datname = current_database()) AS database_oid,
             (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()) AS owner_name,
             current_setting('server_version_num') AS server_version_num,
             pg_postmaster_start_time()::text AS postmaster_start,
             (SELECT extversion FROM pg_extension WHERE extname = 'pgcrypto') AS pgcrypto_version,
             (SELECT extversion FROM pg_extension WHERE extname = 'plpgsql') AS plpgsql_version
    `)) as unknown as Array<Record<string, unknown>>;
      expect(identity).toMatchObject({
        database_name: grant.target.database,
        role_name: grant.target.role,
        server_address: grant.target.observedServerAddress,
        server_port: grant.target.observedServerPort,
        database_oid: String(grant.target.expectedOid),
        owner_name: grant.target.owner,
        server_version_num: String(grant.target.serverVersionNum),
        pgcrypto_version: grant.target.pgcryptoVersion,
        plpgsql_version: grant.target.plpgsqlVersion,
      });
      expect(Date.parse(String(identity.postmaster_start))).toBe(
        Date.parse(grant.target.postmasterStart),
      );

      subject = `mvp-pilot-b1-${randomUUID()}`;
      clerkBoundary.subject = subject;
      const { users } = await import("@/modules/users/infrastructure/schema");
      const { identityMemberships, identityOperations, identityWorkspaces } =
        await import("@/modules/identity/infrastructure/schema");
      const [user] = await db
        .insert(users)
        .values({ clerkUserId: subject })
        .returning({ id: users.id });
      firstWorkspaceId = randomUUID();
      sourceOperationId = randomUUID();
      await db.insert(identityWorkspaces).values({
        id: firstWorkspaceId,
        name: "Pilot native fixture",
        ownerUserId: user.id,
      });
      await db.insert(identityMemberships).values({
        workspaceId: firstWorkspaceId,
        userId: user.id,
      });
      await db.insert(identityOperations).values({
        actorUserId: user.id,
        operationId: sourceOperationId,
        payloadHash: createHash("sha256")
          .update("pilot-native-fixture")
          .digest("hex"),
        resultWorkspaceId: firstWorkspaceId,
      });
      const actorModule = await import("@/lib/auth/actor");
      actor = await actorModule.requireActor();

      const { installPilotPolicyInTransaction } = await import(
        "../application/pilot-service"
      );
      await db.transaction((tx) => installPilotPolicyInTransaction(tx));
    }, 30_000);

    afterAll(async () => {
      if (closeDb) await closeDb();
      if (ownsDatabaseUrl) delete process.env.DATABASE_URL;
    });

    it("persists explicit grant, Actor-first slots, held usage, replay, and default GET summary", async () => {
      const route = await import(
        "@/app/api/billing/workspaces/[workspaceId]/pilot/route"
      );
      const before = await route.GET(new Request("http://localhost"), {
        params: Promise.resolve({ workspaceId: firstWorkspaceId }),
      });
      expect(before.status).toBe(200);
      expect(await before.json()).toMatchObject({
        summary: { state: "unconfigured", meters: null },
      });

      const {
        beginPilotEnrollmentInTransaction,
        grantPilotWorkspaceInTransaction,
      } = await import("../application/pilot-service");
      const { requireWorkspaceInTransaction } = await import(
        "@/lib/auth/workspace"
      );
      await db.transaction(async (tx) => {
        const actorLock = await beginPilotEnrollmentInTransaction(tx, actor);
        const owner = await requireWorkspaceInTransaction(
          tx,
          actor,
          firstWorkspaceId,
          "owner",
        );
        await grantPilotWorkspaceInTransaction(
          tx,
          owner,
          { operationId: sourceOperationId, source: "workspace_create" },
          actorLock,
        );
      });

      const after = await route.GET(new Request("http://localhost"), {
        params: Promise.resolve({ workspaceId: firstWorkspaceId }),
      });
      expect(after.status).toBe(200);
      const body = await after.json();
      expect(body.summary).toMatchObject({
        state: "active",
        meters: { "creative.static": { limit: "50", used: "0", held: "0" } },
        provisioning: {
          supplierPurchase: {
            state: "deferred",
            reason: "supplier_purchasing_deferred",
          },
          existingAccountSetupMeter: "publishing.connections",
        },
      });

      const { requireWorkspaceInTransaction: requireWorkspace } = await import(
        "@/lib/auth/workspace"
      );
      const { reservePilotActionInTransaction } = await import(
        "../application/pilot-service"
      );
      const command = {
        operationId: randomUUID(),
        producer: "creative" as const,
        jobOrResourceId: "fixture-output-1",
        idempotencyKey: `pilot:${randomUUID()}`,
        canonicalIntent: '{"resource":"fixture-output-1","scope":"workspace"}',
        lines: [{ meter: "creative.static" as const, units: "1" }],
      };
      const first = await db.transaction(async (tx) => {
        const context = await requireWorkspace(
          tx,
          actor,
          firstWorkspaceId,
          "member",
        );
        return reservePilotActionInTransaction(tx, context, command);
      });
      const replay = await db.transaction(async (tx) => {
        const context = await requireWorkspace(
          tx,
          actor,
          firstWorkspaceId,
          "member",
        );
        return reservePilotActionInTransaction(tx, context, command);
      });
      expect(replay).toEqual(first);
      const heldSummary = await route.GET(new Request("http://localhost"), {
        params: Promise.resolve({ workspaceId: firstWorkspaceId }),
      });
      expect(
        (await heldSummary.json()).summary.meters["creative.static"],
      ).toEqual({
        limit: "50",
        used: "0",
        held: "1",
      });
      await expect(
        db.transaction(async (tx) => {
          const context = await requireWorkspace(
            tx,
            actor,
            firstWorkspaceId,
            "member",
          );
          return reservePilotActionInTransaction(tx, context, {
            ...command,
            idempotencyKey: `${command.idempotencyKey}:changed`,
          });
        }),
      ).rejects.toThrow(/already reserved with another idempotency key/);

      await expect(
        db.transaction(async (tx) => {
          const { settlePilotActionInTransaction } = await import(
            "../application/pilot-service"
          );
          return settlePilotActionInTransaction(
            tx,
            null as never,
            null as never,
          );
        }),
      ).rejects.toThrow(
        /No persisted producer settlement verifier is registered/,
      );

      const rolledBackCommand = {
        ...command,
        operationId: randomUUID(),
        idempotencyKey: `pilot:${randomUUID()}`,
      };
      await expect(
        db.transaction(async (tx) => {
          const context = await requireWorkspace(
            tx,
            actor,
            firstWorkspaceId,
            "member",
          );
          await reservePilotActionInTransaction(tx, context, rolledBackCommand);
          throw new Error("force complete pilot reservation rollback");
        }),
      ).rejects.toThrow("force complete pilot reservation rollback");
      const [afterRollback] = (await db.execute(sql`
      SELECT count(*)::int AS reservation_count,
             (SELECT count(*)::int FROM billing_pilot_reservation_lines l
              JOIN billing_pilot_reservations r ON r.id = l.reservation_id
              WHERE r.operation_id = ${rolledBackCommand.operationId}) AS line_count
      FROM billing_pilot_reservations WHERE operation_id = ${rolledBackCommand.operationId}
    `)) as unknown as Array<{ reservation_count: number; line_count: number }>;
      expect(afterRollback).toEqual({ reservation_count: 0, line_count: 0 });

      const { identityMemberships, identityOperations, identityWorkspaces } =
        await import("@/modules/identity/infrastructure/schema");
      const { users } = await import("@/modules/users/infrastructure/schema");
      const createOwnedWorkspace = async (name: string) => {
        const id = randomUUID();
        const operationId = randomUUID();
        await db
          .insert(identityWorkspaces)
          .values({ id, name, ownerUserId: actor.userId });
        await db
          .insert(identityMemberships)
          .values({ workspaceId: id, userId: actor.userId });
        await db.insert(identityOperations).values({
          actorUserId: actor.userId,
          operationId,
          payloadHash: createHash("sha256").update(name).digest("hex"),
          resultWorkspaceId: id,
        });
        return { id, operationId };
      };
      const grantOwnedWorkspace = async (workspace: {
        id: string;
        operationId: string;
      }) =>
        db.transaction(async (tx) => {
          const actorLock = await beginPilotEnrollmentInTransaction(tx, actor);
          const owner = await requireWorkspace(
            tx,
            actor,
            workspace.id,
            "owner",
          );
          await grantPilotWorkspaceInTransaction(
            tx,
            owner,
            { operationId: workspace.operationId, source: "owner_enrollment" },
            actorLock,
          );
        });
      const second = await createOwnedWorkspace("Pilot second slot fixture");
      await grantOwnedWorkspace(second);
      const third = await createOwnedWorkspace("Pilot exhausted slot fixture");
      await expect(grantOwnedWorkspace(third)).rejects.toThrow(
        /used both free pilot workspace slots/,
      );
      const [thirdGrantCount] = (await db.execute(sql`
      SELECT count(*)::int AS count FROM billing_pilot_grants WHERE workspace_id = ${third.id}
    `)) as unknown as Array<{ count: number }>;
      expect(thirdGrantCount.count).toBe(0);

      const memberSubject = `mvp-pilot-member-${randomUUID()}`;
      const [member] = await db
        .insert(users)
        .values({ clerkUserId: memberSubject })
        .returning({ id: users.id });
      await db
        .insert(identityMemberships)
        .values({ workspaceId: firstWorkspaceId, userId: member.id });
      clerkBoundary.subject = memberSubject;
      const memberRead = await route.GET(new Request("http://localhost"), {
        params: Promise.resolve({ workspaceId: firstWorkspaceId }),
      });
      expect(memberRead.status).toBe(200);
      const memberActor = await (
        await import("@/lib/auth/actor")
      ).requireActor();
      await expect(
        db.transaction(async (tx) => {
          const memberLock = await beginPilotEnrollmentInTransaction(
            tx,
            memberActor,
          );
          await requireWorkspace(tx, memberActor, firstWorkspaceId, "owner");
          return memberLock;
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });

      const outsiderSubject = `mvp-pilot-outsider-${randomUUID()}`;
      await db.insert(users).values({ clerkUserId: outsiderSubject });
      clerkBoundary.subject = outsiderSubject;
      const outsiderRead = await route.GET(new Request("http://localhost"), {
        params: Promise.resolve({ workspaceId: firstWorkspaceId }),
      });
      expect(outsiderRead.status).toBe(404);

      let releaseHolders = () => {};
      let signalReady = () => {};
      let readyCount = 0;
      const activePids: number[] = [];
      const ready = new Promise<void>((resolve) => {
        signalReady = resolve;
      });
      const hold = new Promise<void>((resolve) => {
        releaseHolders = resolve;
      });
      let sixthAcquired = false;
      let observer: ReturnType<typeof postgres> | undefined;
      const holders = Array.from({ length: 5 }, () =>
        db.transaction(async (tx) => {
          const [row] = (await tx.execute(
            sql`SELECT pg_backend_pid() AS pid`,
          )) as unknown as Array<{ pid: number }>;
          activePids.push(row.pid);
          readyCount++;
          if (readyCount === 5) signalReady();
          await hold;
          return row.pid;
        }),
      );
      let sixth: Promise<number> | undefined;
      try {
        await ready;
        sixth = db.transaction(async (tx) => {
          sixthAcquired = true;
          const [row] = (await tx.execute(
            sql`SELECT pg_backend_pid() AS pid`,
          )) as unknown as Array<{ pid: number }>;
          return row.pid;
        });
        observer = postgres(fixtureUrl, {
          max: 1,
          prepare: false,
          connect_timeout: 10,
          connection: {
            application_name: `pilot-b1-observer-${randomUUID().slice(0, 8)}`,
            lock_timeout: 5_000,
            statement_timeout: 10_000,
          },
          onnotice: () => {},
        });
        await observer`SELECT pg_backend_pid() AS pid`;
        expect(readyCount).toBe(5);
        expect(activePids).toHaveLength(5);
        expect(sixthAcquired).toBe(false);
        const [counts] = await observer`
        SELECT count(*)::int AS sessions
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND usename = current_user
          AND application_name LIKE 'pilot-b1-observer-%'
      `;
        expect(counts.sessions).toBe(1);
        const [{ active }] = await observer`
        SELECT count(*)::int AS active
        FROM pg_stat_activity
        WHERE datname = current_database() AND usename = current_user
          AND pid = ANY(${activePids}::int[])
      `;
        expect(active).toBe(5);
      } finally {
        releaseHolders();
        await Promise.allSettled(holders);
        if (sixth) await Promise.allSettled([sixth]);
        if (observer) await observer.end({ timeout: 5 });
      }
      expect(sixthAcquired).toBe(true);
    }, 45_000);
  },
);
