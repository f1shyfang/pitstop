import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { PILOT_POLICY_VERSION } from "@/modules/billing/domain/pilot-policy";

vi.mock("@/lib/auth/actor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/actor")>();
  return { ...actual, requireActor: vi.fn() };
});

const connectionString = process.env.PILOT_IDENTITY_WORKSPACE_TEST_DATABASE_URL;
const native = describe.skipIf(!connectionString)(
  "atomic workspace creation through the default route and pilot composition",
  () => {
    let admin: ReturnType<typeof postgres>;
    let post: typeof import("@/app/api/identity/workspaces/route").POST;
    let list: typeof import("@/app/api/identity/workspaces/route").GET;
    let pilotSummary: typeof import("@/app/api/billing/workspaces/[workspaceId]/pilot/route").GET;
    let closeDb: typeof import("@/lib/db").closeDb;
    let originalDatabaseUrl: string | undefined;
    let originalDatabaseUrlUnpooled: string | undefined;
    let originalAppOrigin: string | undefined;
    let actor: Actor;
    let actorId: string;

    beforeAll(async () => {
      if (!connectionString)
        throw new Error("Missing explicit pilot workspace test database.");
      const url = new URL(connectionString);
      const databaseName = url.pathname.slice(1);
      const loopback = ["127.0.0.1", "::1", "localhost"].includes(url.hostname);
      if (!loopback || !/^test_[a-z0-9_]+$/i.test(databaseName)) {
        throw new Error(
          "Pilot workspace native tests require an explicitly allocated loopback test_ database.",
        );
      }

      admin = postgres(connectionString, {
        max: 1,
        prepare: false,
        connect_timeout: 10,
        connection: { statement_timeout: 10_000, lock_timeout: 5_000 },
      });
      const [identity] = await admin<
        {
          database: string;
          role: string;
          address: string;
          port: number;
          oid: string;
        }[]
      >`
        select current_database() as database,
               current_user as role,
               host(inet_server_addr()) as address,
               inet_server_port() as port,
               (select oid from pg_database where datname = current_database())::text as oid
      `;
      if (
        identity.database !== databaseName ||
        identity.role !== decodeURIComponent(url.username) ||
        !["127.0.0.1", "::1"].includes(identity.address) ||
        identity.port !== Number(url.port)
      ) {
        throw new Error(
          `Connected native test database identity did not match its explicit loopback allocation: ${JSON.stringify(identity)}.`,
        );
      }
      if (
        databaseName === "test_mvp_workspace_20261105" &&
        (identity.role !== "backend_test" ||
          identity.port !== 55484 ||
          identity.oid !== "121742")
      ) {
        throw new Error(
          "The allocated MVP workspace test database no longer matches its recorded local identity.",
        );
      }
      const [policy] = await admin<{ installed: number }[]>`
        select count(*)::int as installed
          from billing_pilot_policies
         where policy_version = ${PILOT_POLICY_VERSION}
      `;
      if (policy?.installed !== 1)
        throw new Error(
          "The test database must already contain the reviewed pilot policy.",
        );

      actorId = randomUUID();
      const clerkUserId = `user_workspace_create_test_${randomUUID()}`;
      await admin`
        insert into users (id, clerk_user_id, email)
        values (${actorId}, ${clerkUserId}, ${`${clerkUserId}@example.test`})
      `;
      actor = {
        userId: actorId as Actor["userId"],
        clerkUserId,
        sessionId: `session_${randomUUID()}`,
      } as Actor;

      originalDatabaseUrl = process.env.DATABASE_URL;
      originalDatabaseUrlUnpooled = process.env.DATABASE_URL_UNPOOLED;
      originalAppOrigin = process.env.APP_ORIGIN;
      process.env.DATABASE_URL = connectionString;
      delete process.env.DATABASE_URL_UNPOOLED;
      process.env.APP_ORIGIN = "http://localhost:3000";
      const actorModule = await import("@/lib/auth/actor");
      vi.mocked(actorModule.requireActor).mockResolvedValue(actor);
      ({ POST: post, GET: list } = await import(
        "@/app/api/identity/workspaces/route"
      ));
      ({ GET: pilotSummary } = await import(
        "@/app/api/billing/workspaces/[workspaceId]/pilot/route"
      ));
      ({ closeDb } = await import("@/lib/db"));
    }, 30_000);

    afterAll(async () => {
      if (closeDb) await closeDb();
      if (admin) await admin.end({ timeout: 5 });
      if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = originalDatabaseUrl;
      if (originalDatabaseUrlUnpooled === undefined)
        delete process.env.DATABASE_URL_UNPOOLED;
      else process.env.DATABASE_URL_UNPOOLED = originalDatabaseUrlUnpooled;
      if (originalAppOrigin === undefined) delete process.env.APP_ORIGIN;
      else process.env.APP_ORIGIN = originalAppOrigin;
    });

    function createRequest(name: string, operationId: string) {
      return new Request("http://localhost/api/identity/workspaces", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify({ name, operationId }),
      });
    }

    async function create(name: string, operationId: string) {
      return post(createRequest(name, operationId));
    }

    it("persists each new grant atomically, replays at the two-slot cap, and rolls a third create back", async () => {
      const firstOperation = randomUUID();
      const firstName = `workspace pilot first ${randomUUID()}`;
      const concurrent = await Promise.all([
        create(firstName, firstOperation),
        create(firstName, firstOperation),
      ]);
      const concurrentBodies = await Promise.all(
        concurrent.map((response) => response.json()),
      );
      expect(concurrent.map((response) => response.status)).toEqual([200, 200]);
      const firstId = concurrentBodies[0].data.workspace.id as string;
      expect(concurrentBodies.map((body) => body.data.workspace.id)).toEqual([
        firstId,
        firstId,
      ]);

      const secondOperation = randomUUID();
      const second = await create(
        `workspace pilot second ${randomUUID()}`,
        secondOperation,
      );
      expect(second.status).toBe(200);
      const secondBody = await second.json();
      const secondId = secondBody.data.workspace.id as string;

      const replay = await create(firstName, firstOperation);
      expect(replay.status).toBe(200);
      expect((await replay.json()).data.workspace.id).toBe(firstId);
      const changedReplay = await create(
        `${firstName} changed`,
        firstOperation,
      );
      expect(changedReplay.status).toBe(409);

      const thirdOperation = randomUUID();
      const thirdName = `workspace pilot denied ${randomUUID()}`;
      const third = await create(thirdName, thirdOperation);
      expect(third.status).toBe(409);
      expect((await third.json()).error.code).toBe("CONFLICT");

      const expectedWorkspaceIds = [firstId, secondId].sort();
      const workspaces = await admin<{ id: string }[]>`
        select id::text as id from identity_workspaces where owner_user_id = ${actorId} order by id
      `;
      expect(workspaces.map(({ id }) => id)).toEqual(expectedWorkspaceIds);

      const sources = await admin<
        {
          workspace_id: string;
          operation_id: string;
          purpose: string;
          grant_source: string;
          issued_by: string;
          slot_ordinal: number;
        }[]
      >`
        select w.id::text as workspace_id,
               io.operation_id::text as operation_id,
               io.purpose,
               g.source as grant_source,
               g.issued_by::text as issued_by,
               s.slot_ordinal
          from identity_workspaces w
          join identity_operations io on io.result_workspace_id = w.id
          join billing_pilot_grants g on g.workspace_id = w.id
          join billing_pilot_actor_slots s on s.workspace_id = w.id
         where w.owner_user_id = ${actorId}
         order by s.slot_ordinal
      `;
      expect(sources).toHaveLength(2);
      expect(sources.map(({ workspace_id }) => workspace_id).sort()).toEqual(
        expectedWorkspaceIds,
      );
      expect(sources.map(({ operation_id }) => operation_id).sort()).toEqual(
        [firstOperation, secondOperation].sort(),
      );
      expect(sources.map(({ slot_ordinal }) => slot_ordinal)).toEqual([1, 2]);
      expect(
        sources.every(
          (row) =>
            row.purpose === "workspace_create" &&
            row.grant_source === "workspace_create" &&
            row.issued_by === actorId,
        ),
      ).toBe(true);

      const persistedFacts = await admin<
        {
          workspace_preferences: number;
          member_preferences: number;
          creation_audits: number;
          grant_audits: number;
          opening_headers: number;
          opening_audits: number;
          usage_rows: number;
          financial_accounts: number;
        }[]
      >`
        select
          (select count(*)::int from identity_workspace_preferences p
            join identity_workspaces w on w.id=p.workspace_id where w.owner_user_id=${actorId}) as workspace_preferences,
          (select count(*)::int from identity_member_preferences p
            join identity_workspaces w on w.id=p.workspace_id where w.owner_user_id=${actorId}) as member_preferences,
          (select count(*)::int from identity_audit_events a
            join identity_workspaces w on w.id=a.workspace_id
           where w.owner_user_id=${actorId} and a.action='identity.workspace.created') as creation_audits,
          (select count(*)::int from identity_audit_events a
            join identity_workspaces w on w.id=a.workspace_id
           where w.owner_user_id=${actorId} and a.action='billing.pilot.granted') as grant_audits,
          (select count(*)::int from billing_pilot_opening_headers h
            join identity_workspaces w on w.id=h.workspace_id where w.owner_user_id=${actorId}) as opening_headers,
          (select count(*)::int from identity_audit_events a
            join identity_workspaces w on w.id=a.workspace_id
           where w.owner_user_id=${actorId} and a.action='billing.pilot.opening_recorded') as opening_audits,
          (select count(*)::int from billing_pilot_usage u
            join identity_workspaces w on w.id=u.workspace_id where w.owner_user_id=${actorId}) as usage_rows,
          (select count(*)::int from billing_accounts b where b.owner_actor_id=${actorId}) as financial_accounts
      `;
      expect(persistedFacts[0]).toMatchObject({
        workspace_preferences: 2,
        member_preferences: 2,
        creation_audits: 2,
        grant_audits: 2,
        opening_headers: 2,
        opening_audits: 2,
        financial_accounts: 0,
      });
      expect(persistedFacts[0].usage_rows).toBeGreaterThan(0);

      const deniedFacts = await admin<{ count: number }[]>`
        select (
          (select count(*) from identity_workspaces where owner_user_id=${actorId} and name=${thirdName}) +
          (select count(*) from identity_operations where actor_user_id=${actorId} and operation_id=${thirdOperation}) +
          (select count(*) from identity_audit_events where actor_user_id=${actorId} and action='identity.workspace.created' and target_id in (select id::text from identity_workspaces where name=${thirdName})) +
          (select count(*) from billing_pilot_grants where issued_by=${actorId} and source_operation_id=${thirdOperation})
        )::int as count
      `;
      expect(deniedFacts[0].count).toBe(0);

      const listResponse = await list(
        new Request("http://localhost/api/identity/workspaces"),
      );
      expect(listResponse.status).toBe(200);
      const listed = await listResponse.json();
      expect(listed.data.items).toHaveLength(2);
      for (const workspaceId of expectedWorkspaceIds) {
        const summary = await pilotSummary(
          new Request(
            `http://localhost/api/billing/workspaces/${workspaceId}/pilot`,
          ),
          {
            params: Promise.resolve({ workspaceId }),
          },
        );
        expect(summary.status).toBe(200);
        expect(summary.headers.get("cache-control")).toBe("private, no-store");
      }
    }, 60_000);
  },
);

void native;
