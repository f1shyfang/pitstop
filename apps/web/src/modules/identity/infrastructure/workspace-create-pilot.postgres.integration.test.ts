import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  PILOT_POLICY,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "@/modules/billing/domain/pilot-policy";
import {
  identityNativeTarget,
  migrateIdentitySchema,
} from "./identity-native.test-fixture";

vi.mock("@/lib/auth/actor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/actor")>();
  return { ...actual, requireActor: vi.fn(), provisionActor: vi.fn() };
});

const canonical = identityNativeTarget();
const connectionString =
  canonical?.raw ?? process.env.PILOT_IDENTITY_WORKSPACE_TEST_DATABASE_URL;
const native = describe.skipIf(!connectionString)(
  "atomic workspace creation through the default route and pilot composition",
  () => {
    const schema = `pilot_workspace_${randomUUID().replaceAll("-", "")}`;
    function targetConnectionString() {
      if (!connectionString)
        throw new Error("Missing explicit pilot workspace test database.");
      if (!canonical) return connectionString;
      const url = new URL(connectionString);
      url.searchParams.set("options", `-c search_path=${schema},public`);
      url.searchParams.set("application_name", schema);
      return url.toString();
    }
    let admin: ReturnType<typeof postgres>;
    let schemaCreated = false;
    let post: typeof import("@/app/api/identity/workspaces/route").POST;
    let bootstrapPost: typeof import("@/app/api/identity/bootstrap/route").POST;
    let list: typeof import("@/app/api/identity/workspaces/route").GET;
    let pilotSummary: typeof import("@/app/api/billing/workspaces/[workspaceId]/pilot/route").GET;
    let closeDb: typeof import("@/lib/db").closeDb;
    let getDb: typeof import("@/lib/db").getDb;
    let actorModule: typeof import("@/lib/auth/actor");
    let enroll: typeof import("@/app/api/billing/workspaces/[workspaceId]/pilot/route").POST;
    let transferOwnership: typeof import("@/modules/identity/application/workspaces").transferOwnershipWithDb;
    let removeMember: typeof import("@/modules/identity/application/workspaces").removeMemberWithDb;
    let originalDatabaseUrl: string | undefined;
    let originalDatabaseUrlUnpooled: string | undefined;
    let originalAppOrigin: string | undefined;
    let actor: Actor;
    let actorId: string;

    beforeAll(async () => {
      originalDatabaseUrl = process.env.DATABASE_URL;
      originalDatabaseUrlUnpooled = process.env.DATABASE_URL_UNPOOLED;
      originalAppOrigin = process.env.APP_ORIGIN;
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

      if (canonical) {
        admin = postgres(connectionString, {
          max: 1,
          prepare: false,
          connect_timeout: 10,
          onnotice: () => {},
          connection: {
            search_path: schema,
            statement_timeout: 10_000,
            lock_timeout: 5_000,
          },
        });
        await canonical.attest(admin);
        await admin.unsafe(`create schema "${schema}"`);
        schemaCreated = true;
        await migrateIdentitySchema(admin, schema);
      } else {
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

      process.env.DATABASE_URL = targetConnectionString();
      delete process.env.DATABASE_URL_UNPOOLED;
      process.env.APP_ORIGIN = "http://localhost:3000";
      actorModule = await import("@/lib/auth/actor");
      vi.mocked(actorModule.requireActor).mockResolvedValue(actor);
      vi.mocked(actorModule.provisionActor).mockResolvedValue(actor);
      ({ POST: post, GET: list } = await import(
        "@/app/api/identity/workspaces/route"
      ));
      ({ GET: pilotSummary } = await import(
        "@/app/api/billing/workspaces/[workspaceId]/pilot/route"
      ));
      ({ POST: enroll } = await import(
        "@/app/api/billing/workspaces/[workspaceId]/pilot/route"
      ));
      ({ POST: bootstrapPost } = await import(
        "@/app/api/identity/bootstrap/route"
      ));
      ({ closeDb, getDb } = await import("@/lib/db"));
      if (canonical) {
        const [session] = await getDb().execute(
          sql`select current_schema() as namespace, current_setting('application_name') as app`,
        );
        expect(session).toMatchObject({ namespace: schema, app: schema });
      }
      ({
        transferOwnershipWithDb: transferOwnership,
        removeMemberWithDb: removeMember,
      } = await import("@/modules/identity/application/workspaces"));
    }, 30_000);

    afterAll(async () => {
      if (closeDb) await closeDb();
      if (admin) {
        try {
          if (schemaCreated)
            await admin.unsafe(`drop schema "${schema}" cascade`);
        } finally {
          await admin.end({ timeout: 5 });
        }
      }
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

    async function registerActor(): Promise<Actor> {
      const id = randomUUID();
      const clerkUserId = `user_workspace_create_test_${randomUUID()}`;
      await admin`
        insert into users (id, clerk_user_id, email)
        values (${id}, ${clerkUserId}, ${`${clerkUserId}@example.test`})
      `;
      return {
        userId: id as Actor["userId"],
        clerkUserId,
        sessionId: `session_${randomUUID()}`,
      } as Actor;
    }

    function authenticateAs(nextActor: Actor) {
      vi.mocked(actorModule.requireActor).mockResolvedValue(nextActor);
    }

    async function createLegacyWorkspace(nextActor: Actor, name: string) {
      const id = randomUUID();
      await admin.begin(async (tx) => {
        await tx`insert into identity_preferences (user_id)
          values (${nextActor.userId}) on conflict (user_id) do nothing`;
        await tx`insert into identity_workspaces (id,name,owner_user_id)
          values (${id},${name},${nextActor.userId})`;
        await tx`insert into identity_memberships (workspace_id,user_id)
          values (${id},${nextActor.userId})`;
        await tx`insert into identity_workspace_preferences (workspace_id)
          values (${id})`;
        await tx`insert into identity_member_preferences (workspace_id,user_id)
          values (${id},${nextActor.userId})`;
      });
      return id;
    }

    function enrollRequest(workspaceId: string, operationId: string) {
      return new Request(
        `http://localhost/api/billing/workspaces/${workspaceId}/pilot`,
        {
          method: "POST",
          headers: {
            origin: "http://localhost:3000",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify({ operationId }),
        },
      );
    }

    async function waitForActorLockWaiters(
      blockerPid: number,
      expected: number,
    ) {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const [row] = await admin<{ waiters: number }[]>`
          with recursive owned(pid) as (
            select ${blockerPid}::int
            union
            select a.pid from pg_stat_activity a join owned o on o.pid=any(pg_blocking_pids(a.pid))
             where a.datname=current_database() and a.usename=current_user
               and (${!canonical}::boolean or a.application_name=${schema})
               and a.wait_event_type='Lock' and a.query ilike '%identity_preferences%'
          )
          select count(*)::int as waiters from owned where pid<>${blockerPid}
        `;
        if (row.waiters === expected) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`Expected ${expected} observed actor-lock waiters.`);
    }

    async function enrollOwner(
      workspaceId: string,
      operationId: string = randomUUID(),
    ) {
      return enroll(enrollRequest(workspaceId, operationId), {
        params: Promise.resolve({ workspaceId }),
      });
    }

    async function pilotSummaryFor(workspaceId: string) {
      const response = await pilotSummary(
        new Request(
          `http://localhost/api/billing/workspaces/${workspaceId}/pilot`,
        ),
        { params: Promise.resolve({ workspaceId }) },
      );
      return { status: response.status, body: await response.json() };
    }

    async function pilotFacts(workspaceActor: Actor, workspaceId: string) {
      const [facts] = await admin<
        {
          grants: number;
          slots: number;
          intents: number;
          creation_audits: number;
          enrollment_audits: number;
          grant_audits: number;
          opening_audits: number;
          opening_headers: number;
          usage_rows: number;
        }[]
      >`
        select
          (select count(*)::int from billing_pilot_grants g
            where g.workspace_id=${workspaceId}) as grants,
          (select count(*)::int from billing_pilot_actor_slots s
            where s.workspace_id=${workspaceId}) as slots,
          (select count(*)::int from identity_operations o
            where o.actor_user_id=${workspaceActor.userId} and o.result_workspace_id=${workspaceId}) as intents,
          (select count(*)::int from identity_audit_events a
            where a.workspace_id=${workspaceId} and a.action='identity.workspace.created') as creation_audits,
          (select count(*)::int from identity_audit_events a
            where a.workspace_id=${workspaceId} and a.action='identity.workspace.pilot_enrolled') as enrollment_audits,
          (select count(*)::int from identity_audit_events a
            where a.workspace_id=${workspaceId} and a.action='billing.pilot.granted') as grant_audits,
          (select count(*)::int from identity_audit_events a
            where a.workspace_id=${workspaceId} and a.action='billing.pilot.opening_recorded') as opening_audits,
          (select count(*)::int from billing_pilot_opening_headers h
            where h.workspace_id=${workspaceId}) as opening_headers,
          (select count(*)::int from billing_pilot_usage u
            where u.workspace_id=${workspaceId}) as usage_rows
      `;
      return facts;
    }

    it("persists each new grant atomically, replays at the two-slot cap, and rolls a third create back", async () => {
      const bootstrapResponse = await bootstrapPost(
        new Request("http://localhost/api/identity/bootstrap", {
          method: "POST",
          headers: {
            origin: "http://localhost:3000",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: "{}",
        }),
      );
      expect(bootstrapResponse.status).toBe(200);
      expect(
        await admin`select workspace_id from billing_pilot_actor_slots where actor_id=${actorId}`,
      ).toHaveLength(0);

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
          owner_memberships: number;
          audit_orphans: number;
          subscriptions: number;
          ledger_rows: number;
          credit_lots: number;
          payment_rows: number;
          purchase_effects: number;
          adjustments: number;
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
          (select count(*)::int from billing_accounts b where b.owner_actor_id=${actorId}) as financial_accounts,
          (select count(*)::int from identity_memberships m join identity_workspaces w on w.id=m.workspace_id where w.owner_user_id=${actorId} and m.user_id=${actorId}) as owner_memberships,
          (select count(*)::int from identity_audit_events a where a.actor_user_id=${actorId} and a.action='identity.workspace.created' and not exists(select 1 from identity_workspaces w where w.id::text=a.target_id)) as audit_orphans,
          (select count(*)::int from billing_subscriptions s join billing_accounts b on b.id=s.account_id where b.owner_actor_id=${actorId}) as subscriptions,
          (select count(*)::int from billing_ledger l join billing_accounts b on b.id=l.account_id where b.owner_actor_id=${actorId}) as ledger_rows,
          (select count(*)::int from billing_credit_lots c join billing_accounts b on b.id=c.account_id where b.owner_actor_id=${actorId}) as credit_lots,
          (select count(*)::int from billing_purchase_payments p where p.initiator_user_id=${actorId}) as payment_rows,
          (select count(*)::int from billing_purchase_effects e where e.initiator_user_id=${actorId}) as purchase_effects,
          (select count(*)::int from billing_adjustments a join billing_accounts b on b.id=a.account_id where b.owner_actor_id=${actorId}) as adjustments
      `;
      expect(persistedFacts[0]).toMatchObject({
        workspace_preferences: 2,
        member_preferences: 2,
        creation_audits: 2,
        grant_audits: 2,
        opening_headers: 2,
        opening_audits: 2,
        financial_accounts: 0,
        owner_memberships: 2,
        audit_orphans: 0,
        subscriptions: 0,
        ledger_rows: 0,
        credit_lots: 0,
        payment_rows: 0,
        purchase_effects: 0,
        adjustments: 0,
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
        // The default composition now collects publishing connections. An empty
        // workspace has a verified zero both in its opening snapshot and API.
        const opening =
          await admin`select totals_state, used::text, held::text, reason
          from billing_pilot_opening_meter_snapshots
          where workspace_id=${workspaceId} and meter='publishing.connections'`;
        expect(opening).toEqual([
          { totals_state: "verified", used: "0", held: "0", reason: null },
        ]);
        const body = await summary.json();
        expect(body.data).toMatchObject({
          state: "active",
          policyVersion: PILOT_POLICY_VERSION,
          policyHash: PILOT_POLICY_HASH,
          meters: {
            "storage.bytes": {
              kind: "capacity",
              totals: { state: "verified", used: "0", held: "0" },
            },
            "publishing.connections": {
              kind: "capacity",
              totals: { state: "verified", used: "0", held: "0" },
            },
          },
        });
      }
      const afterReads = await admin<{ grants: number; slots: number }[]>`
        select
          (select count(*)::int from billing_pilot_grants where issued_by=${actorId}) as grants,
          (select count(*)::int from billing_pilot_actor_slots where actor_id=${actorId}) as slots
      `;
      expect(afterReads[0]).toEqual({ grants: 2, slots: 2 });

      // Revocation is durable: an exact create replay stays read-only and does
      // not silently reactivate the original entitlement.
      await admin`update billing_pilot_grants set state='revoked', revoked_at=now()
        where workspace_id=${firstId} and state='active'`;
      const revokedReplay = await create(firstName, firstOperation);
      expect(revokedReplay.status).toBe(200);
      expect((await revokedReplay.json()).data.workspace.id).toBe(firstId);
      const revokedSummary = await pilotSummary(
        new Request(`http://localhost/api/billing/workspaces/${firstId}/pilot`),
        { params: Promise.resolve({ workspaceId: firstId }) },
      );
      expect((await revokedSummary.json()).data.state).toBe("revoked");
      const revoked = await admin<{ state: string; slots: number }[]>`
        select g.state, (select count(*)::int from billing_pilot_actor_slots s where s.workspace_id=g.workspace_id) as slots
          from billing_pilot_grants g where g.workspace_id=${firstId}
      `;
      expect(revoked[0]).toEqual({ state: "revoked", slots: 1 });
      const freshAfterRevocation = await create(
        `workspace after revoke ${randomUUID()}`,
        randomUUID(),
      );
      expect(freshAfterRevocation.status).toBe(409);
      const permanentSlots = await admin<{ count: number }[]>`
        select count(*)::int as count from billing_pilot_actor_slots where actor_id=${actorId}
      `;
      expect(permanentSlots).toEqual([{ count: 2 }]);
    }, 60_000);

    it("replays historical ungranted creates only for current members and never backfills slots", async () => {
      const legacyActor = await registerActor();
      const name = `legacy workspace ${randomUUID()}`;
      const legacyWorkspaceId = await createLegacyWorkspace(legacyActor, name);
      const operationId = randomUUID();
      const payloadHash = createHash("sha256")
        .update(name.trim().normalize("NFKC"))
        .digest("hex");
      await admin`insert into identity_operations(actor_user_id,operation_id,purpose,payload_hash,result_workspace_id)
        values (${legacyActor.userId},${operationId},'workspace_create',${payloadHash},${legacyWorkspaceId})`;
      authenticateAs(legacyActor);
      const historicalReplay = await create(name, operationId);
      expect(historicalReplay.status).toBe(200);
      expect((await historicalReplay.json()).data.workspace.id).toBe(
        legacyWorkspaceId,
      );
      expect(
        await admin`select id from billing_pilot_grants where workspace_id=${legacyWorkspaceId}`,
      ).toHaveLength(0);
      expect(
        await admin`select actor_id from billing_pilot_actor_slots where actor_id=${legacyActor.userId}`,
      ).toHaveLength(0);

      const successor = await registerActor();
      await admin.begin(async (tx) => {
        await tx`insert into identity_preferences(user_id) values (${successor.userId}) on conflict do nothing`;
        await tx`insert into identity_memberships(workspace_id,user_id) values (${legacyWorkspaceId},${successor.userId})`;
        await tx`insert into identity_member_preferences(workspace_id,user_id) values (${legacyWorkspaceId},${successor.userId})`;
      });
      const transferred = await transferOwnership(
        getDb(),
        legacyActor,
        legacyWorkspaceId,
        successor.userId,
        1,
      );
      expect(transferred).toBeTruthy();
      authenticateAs(legacyActor);
      const memberReplay = await create(name, operationId);
      expect(memberReplay.status).toBe(200);
      expect((await memberReplay.json()).data.workspace.role).toBe("member");
      expect(
        await admin`select actor_id from billing_pilot_actor_slots where actor_id=${legacyActor.userId}`,
      ).toHaveLength(0);

      authenticateAs(successor);
      const explicitEnrollment = await enroll(
        enrollRequest(legacyWorkspaceId, randomUUID()),
        { params: Promise.resolve({ workspaceId: legacyWorkspaceId }) },
      );
      expect(explicitEnrollment.status).toBe(200);
      expect(
        await admin`select actor_id from billing_pilot_actor_slots where actor_id=${successor.userId}`,
      ).toHaveLength(1);

      await removeMember(
        getDb(),
        successor,
        legacyWorkspaceId,
        legacyActor.userId,
      );
      authenticateAs(legacyActor);
      const denied = await create(name, operationId);
      expect(denied.status).toBe(409);
      expect(
        await admin`select actor_id from billing_pilot_actor_slots where actor_id=${legacyActor.userId}`,
      ).toHaveLength(0);
    }, 30_000);

    it("rejects workspace-create reuse of an owner-enrollment operation key without writes", async () => {
      const wrongPurposeActor = await registerActor();
      const workspaceName = `wrong-purpose workspace ${randomUUID()}`;
      const operationId = randomUUID();
      const payloadHash = createHash("sha256")
        .update(workspaceName.trim().normalize("NFKC"))
        .digest("hex");
      await admin`insert into identity_operations(actor_user_id,operation_id,purpose,payload_hash)
        values (${wrongPurposeActor.userId},${operationId},'pilot_owner_enrollment',${payloadHash})`;
      authenticateAs(wrongPurposeActor);
      const response = await create(workspaceName, operationId);
      expect(response.status).toBe(409);
      expect(
        await admin`select id from identity_workspaces where owner_user_id=${wrongPurposeActor.userId}`,
      ).toHaveLength(0);
      expect(
        await admin`select actor_id from billing_pilot_actor_slots where actor_id=${wrongPurposeActor.userId}`,
      ).toHaveLength(0);
    }, 15_000);

    it("serializes competing final-slot create operations and create versus explicit enrollment", async () => {
      const compete = async (
        raceActor: Actor,
        startFirst: () => Promise<Response>,
        startSecond: () => Promise<Response>,
      ) => {
        const blocker = postgres(targetConnectionString(), {
          max: 1,
          prepare: false,
          connect_timeout: 5,
          connection: {
            application_name: `pilot-race-blocker-${randomUUID()}`,
            lock_timeout: 5_000,
            statement_timeout: 10_000,
            idle_in_transaction_session_timeout: 25_000,
          },
        });
        const attempts: Promise<Response>[] = [];
        try {
          // The two requests must both be waiting on this transaction before
          // the blocker commits. An observation failure releases it by rollback.
          await blocker.begin(async (tx) => {
            const rows =
              await tx`select pg_backend_pid() as pid from identity_preferences where user_id=${raceActor.userId} for update`;
            expect(rows).toHaveLength(1);
            attempts.push(startFirst());
            await waitForActorLockWaiters(rows[0].pid, 1);
            attempts.push(startSecond());
            await waitForActorLockWaiters(rows[0].pid, 2);
          });
          const responses = await Promise.all(attempts);
          expect(responses.map((response) => response.status).sort()).toEqual([
            200, 409,
          ]);
          const slots = await admin<{ count: number }[]>`
            select count(*)::int as count from billing_pilot_actor_slots where actor_id=${raceActor.userId}
          `;
          expect(slots[0].count).toBe(2);
        } finally {
          await Promise.allSettled(attempts);
          await blocker.end({ timeout: 5 });
        }
      };
      const runCreateCompetition = async () => {
        const raceActor = await registerActor();
        authenticateAs(raceActor);
        expect(
          (await create(`race seed ${randomUUID()}`, randomUUID())).status,
        ).toBe(200);
        const start = () =>
          create(`race candidate ${randomUUID()}`, randomUUID());
        await compete(raceActor, start, start);
      };
      const runObservedRace = async (firstKind: "create" | "enroll") => {
        const raceActor = await registerActor();
        authenticateAs(raceActor);
        const seed = await create(`race seed ${randomUUID()}`, randomUUID());
        expect(seed.status).toBe(200);
        const legacyWorkspace = await createLegacyWorkspace(
          raceActor,
          `legacy enrollment ${randomUUID()}`,
        );
        const createOne = () =>
          create(`race candidate ${randomUUID()}`, randomUUID());
        const enrollOne = () =>
          enroll(enrollRequest(legacyWorkspace, randomUUID()), {
            params: Promise.resolve({ workspaceId: legacyWorkspace }),
          });
        const startFirst = firstKind === "create" ? createOne : enrollOne;
        const startSecond = firstKind === "create" ? enrollOne : createOne;
        await compete(raceActor, startFirst, startSecond);
      };

      await runCreateCompetition();
      await runObservedRace("create");
      await runObservedRace("enroll");
    }, 60_000);

    it("replays lost create and enrollment responses onto one original grant", async () => {
      const replayActor = await registerActor();
      authenticateAs(replayActor);

      const existingWorkspaceId = await createLegacyWorkspace(
        replayActor,
        `existing pilot workspace ${randomUUID()}`,
      );
      const beforeEnrollment = await pilotSummaryFor(existingWorkspaceId);
      expect(beforeEnrollment.status).toBe(200);
      expect(beforeEnrollment.body.data).toMatchObject({
        state: "unconfigured",
        policyHash: null,
        meters: null,
      });

      // Enrollment commits, but the browser never sees the response. The retry
      // replays the same operation key instead of claiming a fresh slot.
      const enrollmentOperation = randomUUID();
      const enrollment = await enrollOwner(
        existingWorkspaceId,
        enrollmentOperation,
      );
      expect(enrollment.status).toBe(200);
      const enrolled = (await enrollment.json()).data;
      expect(enrolled).toMatchObject({
        state: "active",
        policyVersion: PILOT_POLICY_VERSION,
        policyHash: PILOT_POLICY_HASH,
        enrollment: {
          actorSlots: {
            used: 1,
            remaining: PILOT_POLICY.enrollmentSlotsPerVerifiedActor - 1,
            limit: PILOT_POLICY.enrollmentSlotsPerVerifiedActor,
          },
        },
      });
      const enrollmentReplay = await enrollOwner(
        existingWorkspaceId,
        enrollmentOperation,
      );
      expect(enrollmentReplay.status).toBe(200);
      const replayedEnrollment = (await enrollmentReplay.json()).data;
      expect(replayedEnrollment.grantId).toBe(enrolled.grantId);
      expect(replayedEnrollment.enrollment).toEqual(enrolled.enrollment);

      // The same lost-response replay for a brand new workspace.
      const createOperation = randomUUID();
      const newWorkspaceName = `new pilot workspace ${randomUUID()}`;
      const created = await create(newWorkspaceName, createOperation);
      expect(created.status).toBe(200);
      const createdBody = await created.json();
      const newWorkspaceId = createdBody.data.workspace.id as string;
      const createReplay = await create(newWorkspaceName, createOperation);
      expect(createReplay.status).toBe(200);
      expect((await createReplay.json()).data.workspace.id).toBe(
        newWorkspaceId,
      );

      const comparison = await admin<
        {
          slot_ordinal: number;
          workspace_id: string;
          grant_id: string;
          state: string;
          source: string;
          source_operation_id: string;
          issued_by: string;
          policy_version: string;
          policy_hash: string;
        }[]
      >`
        select s.slot_ordinal,
               s.workspace_id::text as workspace_id,
               s.grant_id::text as grant_id,
               s.source_operation_id::text as source_operation_id,
               g.state, g.source, g.issued_by::text as issued_by,
               g.policy_version, g.policy_hash
          from billing_pilot_actor_slots s
          join billing_pilot_grants g
            on g.id=s.grant_id and g.workspace_id=s.workspace_id
         where s.actor_id=${replayActor.userId}
         order by s.slot_ordinal
      `;
      const ordinals = comparison.map(({ slot_ordinal }) => slot_ordinal);
      expect(ordinals).toEqual([1, 2]);
      expect(comparison[0]).toMatchObject({
        workspace_id: existingWorkspaceId,
        source: "owner_enrollment",
        source_operation_id: enrollmentOperation,
        issued_by: replayActor.userId,
        state: "active",
        policy_version: PILOT_POLICY_VERSION,
        policy_hash: PILOT_POLICY_HASH,
      });
      expect(comparison[1]).toMatchObject({
        workspace_id: newWorkspaceId,
        source: "workspace_create",
        source_operation_id: createOperation,
        issued_by: replayActor.userId,
        state: "active",
        policy_version: PILOT_POLICY_VERSION,
        policy_hash: PILOT_POLICY_HASH,
      });
      expect(comparison[0].grant_id).not.toBe(comparison[1].grant_id);

      // Replays leave one grant, one slot and one opening per workspace.
      const existingFacts = await pilotFacts(replayActor, existingWorkspaceId);
      expect(existingFacts).toMatchObject({
        grants: 1,
        slots: 1,
        intents: 1,
        creation_audits: 0,
        enrollment_audits: 1,
        grant_audits: 1,
        opening_audits: 1,
        opening_headers: 1,
      });
      expect(existingFacts.usage_rows).toBeGreaterThan(0);
      const newFacts = await pilotFacts(replayActor, newWorkspaceId);
      expect(newFacts).toMatchObject({
        grants: 1,
        slots: 1,
        intents: 1,
        creation_audits: 1,
        enrollment_audits: 0,
        grant_audits: 1,
        opening_audits: 1,
        opening_headers: 1,
      });
      expect(newFacts.usage_rows).toBeGreaterThan(0);

      // Every grant-scoped row stays bound to its own workspace and provenance.
      const crossScope = await admin<{ count: number }[]>`
        select (
          (select count(*) from billing_pilot_usage u
            join billing_pilot_grants g on g.id=u.grant_id
           where u.workspace_id<>g.workspace_id) +
          (select count(*) from billing_pilot_opening_headers h
            join billing_pilot_grants g on g.id=h.grant_id
           where h.workspace_id<>g.workspace_id) +
          (select count(*) from billing_pilot_actor_slots s
            join billing_pilot_grants g on g.id=s.grant_id
           where s.workspace_id<>g.workspace_id or s.source_operation_id<>g.source_operation_id)
        )::int as count
      `;
      expect(crossScope[0].count).toBe(0);

      // A neighbouring actor keeps its own slots and cannot read these grants.
      const neighbour = await registerActor();
      authenticateAs(neighbour);
      const neighbourCreate = await create(
        `neighbour workspace ${randomUUID()}`,
        randomUUID(),
      );
      expect(neighbourCreate.status).toBe(200);
      const neighbourBody = await neighbourCreate.json();
      const neighbourWorkspaceId = neighbourBody.data.workspace.id as string;
      const neighbourSlots = await admin<
        { slot_ordinal: number; workspace_id: string }[]
      >`
        select slot_ordinal, workspace_id::text as workspace_id
          from billing_pilot_actor_slots where actor_id=${neighbour.userId}
      `;
      expect(neighbourSlots).toEqual([
        { slot_ordinal: 1, workspace_id: neighbourWorkspaceId },
      ]);
      const foreignRead = await pilotSummaryFor(newWorkspaceId);
      expect(foreignRead.status).toBe(404);
      expect(foreignRead.body.error.code).toBe("NOT_FOUND");

      authenticateAs(replayActor);
      const replaySlots = await admin`
        select count(*)::int as count from billing_pilot_actor_slots
         where actor_id=${replayActor.userId}
      `;
      expect(replaySlots).toEqual([{ count: 2 }]);
      const replayableSummary = await pilotSummaryFor(newWorkspaceId);
      expect(replayableSummary.body.data).toMatchObject({
        state: "active",
        policyHash: PILOT_POLICY_HASH,
      });
      const enrolledSummary = await pilotSummaryFor(existingWorkspaceId);
      expect(enrolledSummary.body.data).toMatchObject({
        state: "active",
        policyHash: PILOT_POLICY_HASH,
      });
    }, 60_000);

    it("coalesces concurrent duplicate enrollments and rejects a replayed intent for another workspace", async () => {
      const raceActor = await registerActor();
      authenticateAs(raceActor);
      const targetWorkspaceId = await createLegacyWorkspace(
        raceActor,
        `enrollment target ${randomUUID()}`,
      );
      const targetOperation = randomUUID();

      // The lost response makes the client resend both copies concurrently.
      const duplicates = await Promise.all([
        enrollOwner(targetWorkspaceId, targetOperation),
        enrollOwner(targetWorkspaceId, targetOperation),
      ]);
      expect(duplicates.map(({ status }) => status)).toEqual([200, 200]);
      const duplicateBodies = await Promise.all(
        duplicates.map((response) => response.json()),
      );
      expect(
        new Set(duplicateBodies.map((body) => body.data.grantId)).size,
      ).toBe(1);
      expect(
        duplicateBodies.map((body) => body.data.enrollment.actorSlots),
      ).toEqual([
        {
          used: 1,
          remaining: PILOT_POLICY.enrollmentSlotsPerVerifiedActor - 1,
          limit: PILOT_POLICY.enrollmentSlotsPerVerifiedActor,
        },
        {
          used: 1,
          remaining: PILOT_POLICY.enrollmentSlotsPerVerifiedActor - 1,
          limit: PILOT_POLICY.enrollmentSlotsPerVerifiedActor,
        },
      ]);
      const targetGrantId = duplicateBodies[0].data.grantId as string;
      expect(await pilotFacts(raceActor, targetWorkspaceId)).toMatchObject({
        grants: 1,
        slots: 1,
        intents: 1,
        creation_audits: 0,
        enrollment_audits: 1,
        grant_audits: 1,
        opening_audits: 1,
        opening_headers: 1,
      });

      // Competing explicit enrollments with distinct keys converge on the
      // original grant instead of opening a second slot for this workspace.
      const competing = await Promise.all([
        enrollOwner(targetWorkspaceId),
        enrollOwner(targetWorkspaceId),
      ]);
      expect(competing.map(({ status }) => status)).toEqual([200, 200]);
      const competingBodies = await Promise.all(
        competing.map((response) => response.json()),
      );
      expect(
        competingBodies.every((body) => body.data.grantId === targetGrantId),
      ).toBe(true);
      expect(
        competingBodies.map((body) => body.data.enrollment.actorSlots.used),
      ).toEqual([1, 1]);
      expect(await pilotFacts(raceActor, targetWorkspaceId)).toMatchObject({
        grants: 1,
        slots: 1,
        intents: 3,
        enrollment_audits: 3,
        grant_audits: 1,
        opening_headers: 1,
      });

      // The same enrollment key cannot be replayed against another workspace.
      const otherWorkspaceId = await createLegacyWorkspace(
        raceActor,
        `enrollment conflict ${randomUUID()}`,
      );
      const crossReplay = await enrollOwner(otherWorkspaceId, targetOperation);
      expect(crossReplay.status).toBe(409);
      const crossReplayBody = await crossReplay.json();
      expect(crossReplayBody.error.code).toBe("CONFLICT");
      const otherFacts = await pilotFacts(raceActor, otherWorkspaceId);
      expect(otherFacts).toEqual({
        grants: 0,
        slots: 0,
        intents: 0,
        creation_audits: 0,
        enrollment_audits: 0,
        grant_audits: 0,
        opening_audits: 0,
        opening_headers: 0,
        usage_rows: 0,
      });
      const unconfiguredOther = await pilotSummaryFor(otherWorkspaceId);
      expect(unconfiguredOther.body.data).toMatchObject({
        state: "unconfigured",
        meters: null,
      });
    }, 60_000);

    it("rolls the losing competing create back without consuming the free slot", async () => {
      const capActor = await registerActor();
      authenticateAs(capActor);
      const seed = await create(`cap seed ${randomUUID()}`, randomUUID());
      expect(seed.status).toBe(200);

      const candidateNames = [
        `cap candidate a ${randomUUID()}`,
        `cap candidate b ${randomUUID()}`,
      ];
      const candidateOperations = [randomUUID(), randomUUID()];
      const raced = await Promise.all(
        candidateNames.map((name, index) =>
          create(name, candidateOperations[index]),
        ),
      );
      expect(raced.map(({ status }) => status).sort()).toEqual([200, 409]);
      const racedBodies = await Promise.all(
        raced.map((response) => response.json()),
      );
      const winner = raced.findIndex(({ status }) => status === 200);
      const loser = 1 - winner;
      const winnerBody = racedBodies[winner].data.workspace;
      const winnerWorkspaceId = winnerBody.id as string;
      expect(winnerBody.name).toBe(candidateNames[winner]);
      expect(racedBodies[loser].error.code).toBe("CONFLICT");
      // The conflict is raised by the grant step, after the losing transaction
      // inserted its workspace, defaults, operation and creation audit.
      expect(racedBodies[loser].error.message).toBe(
        "This actor has used both free pilot workspace slots.",
      );

      // The losing create wrote its workspace, defaults, operation and audit
      // before the grant conflict; the transaction must roll all of it back.
      const loserName = candidateNames[loser];
      const loserWorkspaces = await admin`
        select id from identity_workspaces
         where owner_user_id=${capActor.userId} and name=${loserName}
      `;
      expect(loserWorkspaces).toHaveLength(0);
      const loserOperations = await admin`
        select operation_id from identity_operations
         where actor_user_id=${capActor.userId}
           and operation_id=${candidateOperations[loser]}
      `;
      expect(loserOperations).toHaveLength(0);
      const orphanRows = await admin<{ count: number }[]>`
        select (
          (select count(*) from identity_audit_events a
            where a.actor_user_id=${capActor.userId}
              and a.action in ('identity.workspace.created','billing.pilot.granted','billing.pilot.opening_recorded')
              and not exists (select 1 from identity_workspaces w where w.id=a.workspace_id)) +
          (select count(*) from billing_pilot_usage u
            where not exists (select 1 from billing_pilot_grants g where g.id=u.grant_id)) +
          (select count(*) from billing_pilot_opening_headers h
            where not exists (select 1 from billing_pilot_grants g where g.id=h.grant_id))
        )::int as count
      `;
      expect(orphanRows[0].count).toBe(0);

      const totals = await admin<
        {
          workspaces: number;
          grants: number;
          slots: number;
          intents: number;
          creation_audits: number;
        }[]
      >`
        select
          (select count(*)::int from identity_workspaces
            where owner_user_id=${capActor.userId}) as workspaces,
          (select count(*)::int from billing_pilot_grants
            where issued_by=${capActor.userId}) as grants,
          (select count(*)::int from billing_pilot_actor_slots
            where actor_id=${capActor.userId}) as slots,
          (select count(*)::int from identity_operations
            where actor_user_id=${capActor.userId}) as intents,
          (select count(*)::int from identity_audit_events
            where actor_user_id=${capActor.userId} and action='identity.workspace.created') as creation_audits
      `;
      expect(totals[0]).toEqual({
        workspaces: 2,
        grants: 2,
        slots: 2,
        intents: 2,
        creation_audits: 2,
      });
      const slotOrdinals = await admin`
        select slot_ordinal from billing_pilot_actor_slots
         where actor_id=${capActor.userId} order by slot_ordinal
      `;
      expect(slotOrdinals).toEqual([{ slot_ordinal: 1 }, { slot_ordinal: 2 }]);
      expect(await pilotFacts(capActor, winnerWorkspaceId)).toMatchObject({
        grants: 1,
        slots: 1,
        intents: 1,
        creation_audits: 1,
        enrollment_audits: 0,
        grant_audits: 1,
        opening_audits: 1,
        opening_headers: 1,
      });

      // The cap stays enforced after the rollback.
      const deniedName = `cap denied ${randomUUID()}`;
      const denied = await create(deniedName, randomUUID());
      expect(denied.status).toBe(409);
      const deniedBody = await denied.json();
      expect(deniedBody.error.code).toBe("CONFLICT");
      const deniedWorkspaces = await admin`
        select id from identity_workspaces
         where owner_user_id=${capActor.userId} and name=${deniedName}
      `;
      expect(deniedWorkspaces).toHaveLength(0);
      const finalSlots = await admin`
        select count(*)::int as count from billing_pilot_actor_slots
         where actor_id=${capActor.userId}
      `;
      expect(finalSlots).toEqual([{ count: 2 }]);
    }, 60_000);
  },
);

void native;
