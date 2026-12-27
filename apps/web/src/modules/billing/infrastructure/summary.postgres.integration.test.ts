import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { assertCreativeDeletionTestTarget } from "@/test/creative-deletion-native-target";

const clerkBoundary = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: clerkBoundary.auth,
  currentUser: vi.fn(),
}));

const canonicalUrl = process.env.BILLING_SUMMARY_CANONICAL_URL;
if (canonicalUrl !== undefined) {
  assertCreativeDeletionTestTarget(canonicalUrl);
  for (const key of [
    "BILLING_SUMMARY_TEST_DATABASE_URL",
    "TEST_DATABASE_URL",
    "TEST_DATABASE_URL_UNPOOLED",
  ])
    assert(
      process.env[key] === undefined,
      "Billing summary requires one dedicated allocation",
    );
}
const connectionString =
  canonicalUrl ?? process.env.BILLING_SUMMARY_TEST_DATABASE_URL;

if (process.env.BILLING_SUMMARY_NATIVE_REQUIRED === "1" && !connectionString) {
  throw new Error(
    "BLOCKED: Set BILLING_SUMMARY_TEST_DATABASE_URL or BILLING_SUMMARY_CANONICAL_URL to run the native Billing summary tests.",
  );
}

const TEST_DATABASE = "slowlane_test_summary_20261026";
type NativeSummaryData = {
  availability?: { state: string; reason?: string };
  scope?: string;
  plan?: unknown;
  credits?: unknown;
  capabilities?: unknown;
  asOf?: string;
  [key: string]: unknown;
};
describe.skipIf(!connectionString)(
  "Billing summary on isolated native PostgreSQL through the default route",
  () => {
    let admin: ReturnType<typeof postgres>;
    let createdLegacySchema = false;
    let db: ReturnType<typeof postgres>;
    let observer: ReturnType<typeof postgres>;
    let holder: ReturnType<typeof postgres>;
    let fixture: ResearchFixture | undefined;
    let schema = `billing_summary_${randomUUID().replaceAll("-", "")}`;
    const appName = `billing-summary-${schema.slice(-16)}`;
    const allowedCapabilities = [
      "creative.dispatch",
      "creative.static",
      "creative.video",
      "storage.write",
      "api.access",
    ];

    beforeAll(async () => {
      if (!connectionString)
        throw new Error(
          "Native Billing summary tests require a dedicated test URL.",
        );
      if (canonicalUrl) {
        fixture = await openResearchFixture(canonicalUrl);
        schema = fixture.namespace;
      } else {
        const url = new URL(connectionString);
        if (
          !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
          url.pathname !== `/${TEST_DATABASE}` ||
          /neon\.tech$/i.test(url.hostname) ||
          /production|prod/i.test(url.pathname)
        )
          throw new Error(
            `Native Billing summary tests require the approved local ${TEST_DATABASE} database.`,
          );
        admin = postgres(connectionString, {
          max: 1,
          prepare: false,
          connect_timeout: 10,
          connection: { application_name: appName },
          onnotice: () => {},
        });
        await admin.unsafe(`create schema "${schema}"`);
        createdLegacySchema = true;
      }
      const testOptions = {
        max: 6,
        prepare: false,
        connect_timeout: 10,
        connection: {
          search_path: schema,
          application_name: appName,
          statement_timeout: 10_000,
          lock_timeout: 5_000,
        },
        onnotice: () => {},
      } as const;
      db = postgres(connectionString, testOptions);
      observer = postgres(connectionString, {
        ...testOptions,
        max: 1,
        connection: {
          ...testOptions.connection,
          application_name: `${appName}-observer`,
        },
        onnotice: () => {},
      });
      holder = postgres(connectionString, {
        ...testOptions,
        max: 1,
        connection: {
          ...testOptions.connection,
          application_name: `${appName}-holder`,
        },
        onnotice: () => {},
      });
      const [session] =
        await db`SELECT current_schema() AS namespace,current_setting('application_name') AS app`;
      expect(session).toEqual({ namespace: schema, app: appName });
      if (fixture) return;
      for (let version = 0; version <= 12; version++) {
        const name =
          version === 0
            ? "0000_create_users.sql"
            : `${String(version).padStart(4, "0")}_${
                [
                  "",
                  "sudden_salo",
                  "identity_foundation",
                  "brand",
                  "intelligence",
                  "planning",
                  "creative",
                  "publishing",
                  "advertising",
                  "performance",
                  "billing",
                  "provisioning",
                  "billing_resource_allocation_workspace_id_unique",
                ][version]
              }.sql`;
        let migration = await readFile(
          new URL(`../../../../drizzle/${name}`, import.meta.url),
          "utf8",
        );
        if (version === 2)
          migration = migration.replaceAll('"public".', `"${schema}".`);
        await runMigration(migration);
      }
    }, 120_000);

    async function runMigration(sqlText: string) {
      for (const statement of sqlText
        .split(/-->\s*statement-breakpoint/g)
        .map((part) => part.trim())
        .filter(Boolean))
        await db.unsafe(statement);
    }

    afterAll(async () => {
      try {
        await Promise.all([
          closeClient(holder),
          closeClient(observer),
          closeClient(db),
        ]);
      } finally {
        await fixture?.close();
        if (admin) {
          try {
            if (createdLegacySchema)
              await admin.unsafe(`drop schema "${schema}" cascade`);
          } finally {
            await admin.end({ timeout: 5 });
          }
        }
      }
    }, 30_000);

    async function closeClient(
      client: ReturnType<typeof postgres> | undefined,
    ) {
      if (client) await client.end({ timeout: 5 });
    }

    function appDatabaseUrl() {
      if (!connectionString)
        throw new Error("The isolated test database URL is unavailable.");
      const url = new URL(connectionString);
      url.searchParams.set("options", `-c search_path=${schema}`);
      url.searchParams.set("application_name", appName);
      return url.toString();
    }

    async function closeApplicationDb() {
      const dbModule = await import("@/lib/db");
      await dbModule.closeDb();
      const globalDb = globalThis as typeof globalThis & {
        __slowlanePostgres?: unknown;
        __slowlaneDb?: unknown;
      };
      delete globalDb.__slowlanePostgres;
      delete globalDb.__slowlaneDb;
    }

    async function withDefaultApp<T>(
      run: (handlers: {
        summaryRoute: (
          request: Request,
          context: { params: Promise<{ workspaceId: string }> },
        ) => Promise<Response>;
        readBilling(
          request: Request,
          workspaceId: string,
          kind: "summary" | "catalog" | "usage" | "ledger",
        ): Promise<Response>;
        mutateBilling(
          request: Request,
          workspaceId: string,
          kind: "quote" | "reservation" | "checkout" | "feedback",
        ): Promise<Response>;
      }) => Promise<T>,
    ): Promise<T> {
      await closeApplicationDb();
      vi.resetModules();
      const previous = {
        DATABASE_URL: process.env.DATABASE_URL,
        DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
        TEST_DATABASE_URL_UNPOOLED: process.env.TEST_DATABASE_URL_UNPOOLED,
        APP_ORIGIN: process.env.APP_ORIGIN,
      };
      process.env.DATABASE_URL = appDatabaseUrl();
      process.env.DATABASE_URL_UNPOOLED = appDatabaseUrl();
      delete process.env.TEST_DATABASE_URL_UNPOOLED;
      process.env.APP_ORIGIN = "https://app.test";
      clerkBoundary.auth.mockClear();
      try {
        const { getDb } = await import("@/lib/db");
        const [session] = await getDb().execute(
          sql`SELECT current_schema() AS namespace,current_setting('application_name') AS app`,
        );
        expect(session).toEqual({ namespace: schema, app: appName });
        const route = await import(
          "@/app/api/billing/workspaces/[workspaceId]/summary/route"
        );
        const http = await import("@/modules/billing/presentation/http");
        return await run({
          summaryRoute: route.GET,
          readBilling: http.readBilling,
          mutateBilling: http.mutateBilling,
        });
      } finally {
        await closeApplicationDb();
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        vi.resetModules();
      }
    }

    function request(workspaceId: string, path = "summary") {
      return new Request(
        `https://app.test/api/billing/workspaces/${workspaceId}/${path}`,
      );
    }

    async function getSummary(
      summaryRoute: (
        request: Request,
        context: { params: Promise<{ workspaceId: string }> },
      ) => Promise<Response>,
      workspaceId: string,
    ) {
      return summaryRoute(request(workspaceId), {
        params: Promise.resolve({ workspaceId }),
      });
    }

    async function seedUser(clerkId = `user_${randomUUID()}`) {
      const id = randomUUID();
      await db`
        insert into users(id,clerk_user_id,email)
        values(${id},${clerkId},${`${clerkId}@example.test`})
      `;
      return { id, clerkId };
    }

    async function seedWorkspace(ownerId: string, memberIds: string[] = []) {
      const id = randomUUID();
      await db.begin(async (tx) => {
        await tx`insert into identity_workspaces(id,name,owner_user_id)
          values(${id},'Summary fixture',${ownerId})`;
        await tx`insert into identity_memberships(workspace_id,user_id)
          values(${id},${ownerId})`;
        for (const memberId of memberIds)
          await tx`insert into identity_memberships(workspace_id,user_id)
            values(${id},${memberId})`;
      });
      return id;
    }

    function setActor(clerkId: string | null) {
      clerkBoundary.auth.mockResolvedValue(
        clerkId ? { userId: clerkId, sessionId: `sess_${clerkId}` } : {},
      );
    }

    async function body(response: Response) {
      return (await response.json()) as {
        data?: NativeSummaryData;
        error?: { code: string; message: string };
        meta?: { requestId: string };
      };
    }

    function requiredData(result: Awaited<ReturnType<typeof body>>) {
      if (!result.data)
        throw new Error("Expected summary data in the response.");
      return result.data;
    }

    function deferred<T>() {
      let resolve: (value: T | PromiseLike<T>) => void = (_value) => {
        throw new Error("Deferred value was not initialized.");
      };
      const promise = new Promise<T>((complete) => (resolve = complete));
      return { promise, resolve: (value: T) => resolve(value) };
    }

    async function counts() {
      const [row] = await db`
        select
          (select count(*)::int from billing_accounts) as accounts,
          (select count(*)::int from billing_workspace_links) as links,
          (select count(*)::int from identity_audit_events where action like 'billing.%') as audits,
          (select count(*)::int from billing_quotes) as quotes,
          (select count(*)::int from billing_operations) as operations,
          (select count(*)::int from billing_allocations) as allocations,
          (select count(*)::int from billing_ledger) as ledger,
          (select count(*)::int from billing_credit_lots) as credit_lots,
          (select coalesce(sum(available),0)::text from billing_credit_lots) as credit_available,
          (select coalesce(sum(reserved),0)::text from billing_credit_lots) as credit_reserved,
          (select count(*)::int from billing_checkout_intents) as checkouts,
          (select count(*)::int from billing_provider_inbox) as provider_inbox,
          (select count(*)::int from billing_provider_outbox) as provider_outbox,
          (select count(*)::int from billing_purchase_payments) as payments,
          (select count(*)::int from billing_purchase_effects) as purchase_effects,
          (select count(*)::int from billing_feedback) as feedback
      `;
      return row;
    }

    async function ownerCounts(ownerId: string) {
      const [row] = await db`
        select
          (select count(*)::int from billing_accounts where owner_actor_id=${ownerId}) as accounts,
          (select count(*)::int from billing_workspace_links l
            join billing_accounts a on a.id=l.account_id
            where a.owner_actor_id=${ownerId}) as links,
          (select count(*)::int from identity_audit_events
            where actor_user_id=${ownerId} and action like 'billing.%') as audits
      `;
      return row;
    }

    function expectUnconfigured(value: NativeSummaryData) {
      expect(value).toEqual({
        availability: {
          state: "unconfigured",
          reason: "workspace_billing_unconfigured",
        },
        scope: "workspace",
        plan: null,
        credits: null,
        capabilities: allowedCapabilities.map((capability) => ({
          capability,
          decision: "unavailable",
          reason: "workspace_billing_unconfigured",
        })),
        asOf: expect.any(String),
      });
    }

    it("atomically rolls back failed bootstrap audits, then returns a configured first-workspace summary", async () => {
      const owner = await seedUser();
      const member = await seedUser();
      const workspace = await seedWorkspace(owner.id, [member.id]);
      await db.unsafe(`
        create function "${schema}".fail_billing_link_audit() returns trigger
        language plpgsql as $$ begin
          if new.action = 'billing.workspace.linked' then
            raise exception 'fixture audit failure';
          end if;
          return new;
        end $$;
        create trigger fail_billing_link_audit before insert on "${schema}".identity_audit_events
        for each row execute function "${schema}".fail_billing_link_audit();
      `);
      setActor(owner.clerkId);
      const failed = await withDefaultApp(({ summaryRoute }) =>
        getSummary(summaryRoute, workspace),
      );
      expect(failed.status).toBe(500);
      expect((await body(failed)).error?.code).toBe("INTERNAL_ERROR");
      expect(await counts()).toMatchObject({
        accounts: 0,
        links: 0,
        audits: 0,
      });
      await db.unsafe(`
        drop trigger fail_billing_link_audit on "${schema}".identity_audit_events;
        drop function "${schema}".fail_billing_link_audit();
      `);

      const response = await withDefaultApp(({ summaryRoute }) =>
        getSummary(summaryRoute, workspace),
      );
      expect(response.status).toBe(200);
      const result = await body(response);
      expect(result.data?.availability).toEqual({ state: "configured" });
      expect(result.data?.scope).toBe("account");
      expect(result.data?.capabilities).toEqual(
        allowedCapabilities.map((capability) =>
          expect.objectContaining({
            capability,
            decision: "unavailable",
          }),
        ),
      );
      const after = await counts();
      expect(after).toMatchObject({ accounts: 1, links: 1, audits: 2 });
      const auditActions = await db`
        select action from identity_audit_events where action like 'billing.%' order by action
      `;
      expect(auditActions.map(({ action }) => action)).toEqual([
        "billing.account.created",
        "billing.workspace.linked",
      ]);
      setActor(member.clerkId);
      const memberSummary = await withDefaultApp(({ summaryRoute }) =>
        getSummary(summaryRoute, workspace),
      );
      expect(memberSummary.status).toBe(200);
      const memberData = requiredData(await body(memberSummary));
      expect(memberData.availability).toEqual({ state: "configured" });
      expect(memberData.credits).toBeNull();
      expect(memberData).not.toHaveProperty("financialHold");
    });

    it("serializes first-owner requests that start together on one unbootstrapped workspace", async () => {
      const owner = await seedUser();
      const workspace = await seedWorkspace(owner.id);
      expect(await ownerCounts(owner.id)).toEqual({
        accounts: 0,
        links: 0,
        audits: 0,
      });
      setActor(owner.clerkId);
      const initial = await runWorkspaceWaiterRace(workspace, 2, () =>
        withDefaultApp(async ({ summaryRoute }) =>
          Promise.all([
            getSummary(summaryRoute, workspace),
            getSummary(summaryRoute, workspace),
          ]),
        ),
      );
      expect(initial.map((response) => response.status)).toEqual([200, 200]);
      const initialBodies = await Promise.all(initial.map(body));
      expect(
        initialBodies.map((result) => result.data?.availability?.state),
      ).toEqual(["configured", "configured"]);
      expect(await ownerCounts(owner.id)).toEqual({
        accounts: 1,
        links: 1,
        audits: 2,
      });
    });

    it("serializes simultaneous first-owner requests for different workspaces on the owner's advisory lock", async () => {
      const owner = await seedUser();
      const firstWorkspace = await seedWorkspace(owner.id);
      const secondWorkspace = await seedWorkspace(owner.id);
      expect(await ownerCounts(owner.id)).toEqual({
        accounts: 0,
        links: 0,
        audits: 0,
      });
      setActor(owner.clerkId);
      const initial = await runOwnerAdvisoryWaiterRace(owner.id, 2, () =>
        withDefaultApp(async ({ summaryRoute }) =>
          Promise.all([
            getSummary(summaryRoute, firstWorkspace),
            getSummary(summaryRoute, secondWorkspace),
          ]),
        ),
      );
      expect(initial.map((response) => response.status)).toEqual([200, 200]);
      const initialBodies = await Promise.all(initial.map(body));
      expect(
        initialBodies.map((result) => result.data?.availability?.state).sort(),
      ).toEqual(["configured", "unconfigured"]);
      const unconfigured = initialBodies.find(
        (result) => result.data?.availability?.state === "unconfigured",
      );
      expectUnconfigured(requiredData(unconfigured ?? {}));
      expect(await ownerCounts(owner.id)).toEqual({
        accounts: 1,
        links: 1,
        audits: 2,
      });
    });

    it("returns concurrent safe unconfigured summaries for an already-linked owner's other workspace without side effects", async () => {
      const owner = await seedUser();
      const firstWorkspace = await seedWorkspace(owner.id);
      const secondWorkspace = await seedWorkspace(owner.id);
      setActor(owner.clerkId);
      const configured = await withDefaultApp(({ summaryRoute }) =>
        getSummary(summaryRoute, firstWorkspace),
      );
      expect(configured.status).toBe(200);
      expect((await body(configured)).data?.availability).toEqual({
        state: "configured",
      });
      const before = await counts();
      const initialOwnerCounts = await ownerCounts(owner.id);

      const responses = await runWorkspaceWaiterRace(secondWorkspace, 2, () =>
        withDefaultApp(async ({ summaryRoute }) =>
          Promise.all([
            getSummary(summaryRoute, secondWorkspace),
            getSummary(summaryRoute, secondWorkspace),
          ]),
        ),
      );
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      for (const result of await Promise.all(responses.map(body)))
        expectUnconfigured(requiredData(result));
      expect(await counts()).toEqual(before);
      expect(await ownerCounts(owner.id)).toEqual(initialOwnerCounts);
    });

    it("returns the same safe unconfigured summary to owners and members without creating links", async () => {
      const owner = await seedUser();
      const member = await seedUser();
      const firstWorkspace = await seedWorkspace(owner.id);
      const secondWorkspace = await seedWorkspace(owner.id, [member.id]);
      setActor(owner.clerkId);
      const first = await withDefaultApp(({ summaryRoute }) =>
        getSummary(summaryRoute, firstWorkspace),
      );
      expect(first.status).toBe(200);
      expect((await body(first)).data?.availability).toEqual({
        state: "configured",
      });
      const before = await counts();

      setActor(owner.clerkId);
      const ownerResponse = await withDefaultApp(({ summaryRoute }) =>
        getSummary(summaryRoute, secondWorkspace),
      );
      expect(ownerResponse.status).toBe(200);
      const ownerBody = await body(ownerResponse);
      expectUnconfigured(requiredData(ownerBody));

      setActor(member.clerkId);
      const memberResponse = await withDefaultApp(({ summaryRoute }) =>
        getSummary(summaryRoute, secondWorkspace),
      );
      expect(memberResponse.status).toBe(200);
      expectUnconfigured(requiredData(await body(memberResponse)));
      expect(await counts()).toEqual(before);
      const secondLinks = await db`
        select count(*)::int as count from billing_workspace_links where workspace_id=${secondWorkspace}
      `;
      expect(secondLinks).toEqual([{ count: 0 }]);
    });

    it("preserves authorization, current-role locks, and ownership reconciliation", async () => {
      const owner = await seedUser();
      const member = await seedUser();
      const noMember = await seedUser();
      const workspace = await seedWorkspace(owner.id, [member.id]);

      const invalid = await withDefaultApp(({ summaryRoute }) =>
        summaryRoute(request("invalid"), {
          params: Promise.resolve({ workspaceId: "invalid" }),
        }),
      );
      expect(invalid.status).toBe(400);
      expect((await body(invalid)).error?.code).toBe("INVALID_INPUT");

      setActor(null);
      const anonymous = await withDefaultApp(({ summaryRoute }) =>
        getSummary(summaryRoute, workspace),
      );
      expect(anonymous.status).toBe(401);
      expect((await body(anonymous)).error?.code).toBe("UNAUTHENTICATED");

      setActor(noMember.clerkId);
      const forbidden = await withDefaultApp(({ summaryRoute }) =>
        getSummary(summaryRoute, workspace),
      );
      expect(forbidden.status).toBe(403);
      expect((await body(forbidden)).error?.code).toBe("FORBIDDEN");

      const ownerTransferWorkspace = await seedWorkspace(owner.id, [member.id]);
      setActor(owner.clerkId);
      const ownershipRace = await runWorkspaceLockRace(
        ownerTransferWorkspace,
        `update identity_workspaces set owner_user_id=${"$1"} where id=${"$2"}`,
        [member.id, ownerTransferWorkspace],
        () =>
          withDefaultApp(({ summaryRoute }) =>
            getSummary(summaryRoute, ownerTransferWorkspace),
          ),
      );
      expect(ownershipRace.status).toBe(200);
      expectUnconfigured(requiredData(await body(ownershipRace)));

      const memberRemovalWorkspace = await seedWorkspace(owner.id, [member.id]);
      setActor(member.clerkId);
      const memberRace = await runWorkspaceLockRace(
        memberRemovalWorkspace,
        `delete from identity_memberships where workspace_id=${"$1"} and user_id=${"$2"}`,
        [memberRemovalWorkspace, member.id],
        () =>
          withDefaultApp(({ summaryRoute }) =>
            getSummary(summaryRoute, memberRemovalWorkspace),
          ),
      );
      expect(memberRace.status).toBe(403);
      expect((await body(memberRace)).error?.code).toBe("FORBIDDEN");

      setActor(owner.clerkId);
      const linkedResponse = await withDefaultApp(({ summaryRoute }) =>
        getSummary(summaryRoute, workspace),
      );
      expect(linkedResponse.status).toBe(200);
      const linkedAccount = await db`
        select account_id from billing_workspace_links where workspace_id=${workspace}
      `;
      await db`update identity_workspaces set owner_user_id=${member.id} where id=${workspace}`;
      setActor(owner.clerkId);
      const staleLink = await withDefaultApp(({ summaryRoute }) =>
        getSummary(summaryRoute, workspace),
      );
      expect(staleLink.status).toBe(503);
      const staleBody = await body(staleLink);
      expect(staleBody.error?.code).toBe("CONFIGURATION_UNAVAILABLE");
      expect(staleBody.data).toBeUndefined();
      await db`update identity_workspaces set owner_user_id=${owner.id} where id=${workspace}`;
      await db`update billing_accounts set state='inactive' where id=${linkedAccount[0].account_id}`;
      const inactive = await withDefaultApp(({ summaryRoute }) =>
        getSummary(summaryRoute, workspace),
      );
      expect(inactive.status).toBe(503);
      expect((await body(inactive)).error?.code).toBe(
        "CONFIGURATION_UNAVAILABLE",
      );
      await db`update billing_accounts set state='active' where id=${linkedAccount[0].account_id}`;
    });

    async function runWorkspaceLockRace<T extends Response>(
      workspace: string,
      mutationSql: string,
      parameters: string[],
      pendingRequest: () => Promise<T>,
    ): Promise<T> {
      const locked = deferred<void>();
      const hold = deferred<void>();
      const transaction = holder.begin(async (tx) => {
        await tx`select id from identity_workspaces where id=${workspace} for update`;
        locked.resolve(undefined);
        await hold.promise;
        await tx.unsafe(mutationSql, parameters);
      });
      await locked.promise;
      let released = false;
      try {
        const pending = pendingRequest();
        await waitForSummaryLockWait(1);
        hold.resolve(undefined);
        released = true;
        await transaction;
        return await pending;
      } finally {
        if (!released) hold.resolve(undefined);
        await transaction;
      }
    }

    async function runWorkspaceWaiterRace<T>(
      workspace: string,
      expectedWaiters: number,
      pendingRequest: () => Promise<T>,
    ): Promise<T> {
      const locked = deferred<void>();
      const hold = deferred<void>();
      const transaction = holder.begin(async (tx) => {
        await tx`select id from identity_workspaces where id=${workspace} for update`;
        locked.resolve(undefined);
        await hold.promise;
      });
      await locked.promise;
      let released = false;
      try {
        const pending = pendingRequest();
        await waitForSummaryLockWait(expectedWaiters);
        hold.resolve(undefined);
        released = true;
        await transaction;
        return await pending;
      } finally {
        if (!released) hold.resolve(undefined);
        await transaction;
      }
    }

    async function runOwnerAdvisoryWaiterRace<T>(
      ownerId: string,
      expectedWaiters: number,
      pendingRequest: () => Promise<T>,
    ): Promise<T> {
      const locked = deferred<number>();
      const hold = deferred<void>();
      const transaction = holder.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext(${ownerId}))`;
        const [backend] = await tx`select pg_backend_pid()::int as pid`;
        locked.resolve(backend.pid);
        await hold.promise;
      });
      const holderPid = await locked.promise;
      let released = false;
      try {
        const pending = pendingRequest();
        await waitForOwnerAdvisoryLockWait(holderPid, expectedWaiters);
        hold.resolve(undefined);
        released = true;
        await transaction;
        return await pending;
      } finally {
        if (!released) hold.resolve(undefined);
        await transaction;
      }
    }

    async function waitForSummaryLockWait(expectedWaiters: number) {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const waiters = await observer`
          select distinct a.pid
          from pg_stat_activity a
          where a.application_name=${appName}
            and datname=current_database()
            and a.wait_event_type='Lock'
            and a.query ilike '%identity_workspaces%for update%'
        `;
        if (waiters.length >= expectedWaiters) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(
        `Expected ${expectedWaiters} summary requests to wait on the PostgreSQL workspace row lock.`,
      );
    }

    async function waitForOwnerAdvisoryLockWait(
      holderPid: number,
      expectedWaiters: number,
    ) {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const waiters = await observer`
          select distinct waiter.pid
          from pg_stat_activity waiter
          join pg_locks waiting_lock on waiting_lock.pid=waiter.pid
            and waiting_lock.locktype='advisory' and not waiting_lock.granted
          join pg_locks held_lock on held_lock.locktype=waiting_lock.locktype
            and held_lock.database=waiting_lock.database
            and held_lock.classid=waiting_lock.classid
            and held_lock.objid=waiting_lock.objid
            and held_lock.objsubid=waiting_lock.objsubid
            and held_lock.granted and held_lock.pid=${holderPid}
          where waiter.application_name=${appName}
            and waiter.datname=current_database()
            and waiter.wait_event_type='Lock'
            and waiter.wait_event='advisory'
            and waiter.query ilike '%pg_advisory_xact_lock%'
        `;
        if (waiters.length >= expectedWaiters) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(
        `Expected ${expectedWaiters} requests to wait on the owner's held advisory lock.`,
      );
    }

    it("keeps strict Billing paths closed and produces no side effects for an unlinked workspace", async () => {
      const owner = await seedUser();
      const firstWorkspace = await seedWorkspace(owner.id);
      const secondWorkspace = await seedWorkspace(owner.id);
      setActor(owner.clerkId);
      const configured = await withDefaultApp(({ summaryRoute }) =>
        getSummary(summaryRoute, firstWorkspace),
      );
      expect(configured.status).toBe(200);

      const validMutation = (kind: string, bodyValue: unknown) =>
        new Request(
          `https://app.test/api/billing/workspaces/${secondWorkspace}/${kind}`,
          {
            method: "POST",
            headers: {
              origin: "https://app.test",
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
              "idempotency-key": `summary-test:${randomUUID()}`,
            },
            body: JSON.stringify(bodyValue),
          },
        );

      const [funding] = await db`
        select account_id from billing_workspace_links
        where workspace_id=${firstWorkspace} and state='active'
      `;
      const [linkedFixture] = await db`
        insert into billing_workspace_links(account_id,workspace_id,ownership_version,state)
        values(${funding.account_id},${secondWorkspace},${owner.id},'active')
        returning id
      `;
      const catalogVersion = `summary-quote-${randomUUID()}`;
      const catalogSnapshot = {
        features: { generation_static: true },
        generationActions: {
          "creative.static": {
            feature: "generation_static",
            units: "17",
            inputSchema: {
              type: "object",
              properties: {
                prompt: { type: "string", minLength: 1, maxLength: 1000 },
              },
              required: ["prompt"],
              additionalProperties: false,
            },
            outputPolicy: { mode: "fixed", outputCount: 1 },
          },
        },
      };
      await db`
        insert into billing_catalog_versions(
          version,snapshot,source_hash,approved_by,approved_at,enabled_at
        ) values(
          ${catalogVersion},
          ${db.json(catalogSnapshot)}::jsonb,
          'summary-quote-approved-fixture','native-test',now(),now()
        )
      `;
      await db`
        insert into billing_subscriptions(
          account_id,provider,status,catalog_version,plan_key,
          paid_period_start,paid_period_end
        ) values(
          ${funding.account_id},'native-test','active',${catalogVersion},'summary-test',
          now()-interval '1 day',now()+interval '30 days'
        )
      `;
      await db`
        insert into billing_credit_lots(
          account_id,origin_kind,origin_key,grant_period,units,available
        ) values(
          ${funding.account_id},'plan',${`summary-test:${randomUUID()}`},
          'summary-test-period',17,17
        )
      `;
      const input = { prompt: "A valid issued quote fixture" };
      const pricingFixture = await db`
        select s.status,s.catalog_version,jsonb_typeof(c.snapshot) as snapshot_type,
          c.snapshot,c.approved_by,c.enabled_at
        from billing_subscriptions s join billing_catalog_versions c
          on c.version=s.catalog_version where s.account_id=${funding.account_id}
      `;
      expect(pricingFixture).toHaveLength(1);
      expect(pricingFixture[0]).toMatchObject({
        status: "active",
        catalog_version: catalogVersion,
        snapshot_type: "object",
        snapshot: catalogSnapshot,
        approved_by: "native-test",
      });
      const issued = await withDefaultApp(({ mutateBilling }) =>
        mutateBilling(
          validMutation("quotes", { action: "creative.static", input }),
          secondWorkspace,
          "quote",
        ),
      );
      const issuedBody = await body(issued);
      expect(issued.status, JSON.stringify(issuedBody)).toBe(200);
      expect(issuedBody.data).toMatchObject({
        quoteId: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
        ),
        action: "creative.static",
        units: "17",
      });
      const quoteId = String(issuedBody.data?.quoteId);
      await db`
        update billing_workspace_links set state='inactive'
        where id=${linkedFixture.id} and workspace_id=${secondWorkspace}
      `;
      const beforeUnlinkedReservation = await counts();

      const readFailures = await withDefaultApp(({ readBilling }) =>
        Promise.all(
          (["catalog", "usage", "ledger"] as const).map((kind) =>
            readBilling(request(secondWorkspace, kind), secondWorkspace, kind),
          ),
        ),
      );
      expect(readFailures.map((response) => response.status)).toEqual([
        503, 503, 503,
      ]);
      expect(
        (await Promise.all(readFailures.map(body))).map(
          (result) => result.error?.code,
        ),
      ).toEqual([
        "CONFIGURATION_UNAVAILABLE",
        "CONFIGURATION_UNAVAILABLE",
        "CONFIGURATION_UNAVAILABLE",
      ]);

      const mutationFailures = await withDefaultApp(({ mutateBilling }) =>
        Promise.all([
          mutateBilling(
            validMutation("quotes", { action: "creative.static", input: {} }),
            secondWorkspace,
            "quote",
          ),
          mutateBilling(
            validMutation("reservations", {
              quoteId,
              action: "creative.static",
              input,
            }),
            secondWorkspace,
            "reservation",
          ),
          mutateBilling(
            validMutation("checkouts", {
              catalogKey: "starter",
              interval: "month",
            }),
            secondWorkspace,
            "checkout",
          ),
          mutateBilling(
            validMutation("feedback", {
              category: "not_ready",
              message: "later",
            }),
            secondWorkspace,
            "feedback",
          ),
        ]),
      );
      expect(mutationFailures.map((response) => response.status)).toEqual([
        503, 503, 503, 503,
      ]);
      expect(await counts()).toEqual(beforeUnlinkedReservation);

      const [ctx] = await db`
        select w.id as "workspaceId", m.id as "membershipVersion",
          w.owner_user_id as "ownershipVersion"
        from identity_workspaces w join identity_memberships m
          on m.workspace_id=w.id and m.user_id=${owner.id}
        where w.id=${secondWorkspace}
      `;
      await withDefaultApp(async () => {
        const { createBillingIdentityRuntime } = await import(
          "@/modules/billing/infrastructure/identity-runtime"
        );
        const { getDb } = await import("@/lib/db");
        const runtime = createBillingIdentityRuntime();
        await expect(
          getDb().transaction((tx) =>
            runtime.consumer.authorization.lockAuthorizedBillingScope(tx, {
              actorId: owner.id,
              workspaceId: ctx.workspaceId,
              role: "owner",
              membershipVersion: ctx.membershipVersion,
              ownershipVersion: ctx.ownershipVersion,
            }),
          ),
        ).rejects.toMatchObject({ code: "CONFIGURATION_UNAVAILABLE" });
      });
      expect(await counts()).toEqual(beforeUnlinkedReservation);
    });
  },
);
