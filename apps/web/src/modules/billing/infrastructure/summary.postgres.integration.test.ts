import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const clerkBoundary = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: clerkBoundary.auth,
  currentUser: vi.fn(),
}));

const connectionString = process.env.TEST_DATABASE_URL_UNPOOLED;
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
    let db: ReturnType<typeof postgres>;
    let observer: ReturnType<typeof postgres>;
    let holder: ReturnType<typeof postgres>;
    const schema = `billing_summary_${randomUUID().replaceAll("-", "")}`;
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
          "Native Billing summary tests require TEST_DATABASE_URL_UNPOOLED.",
        );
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
    }, 30_000);

    async function runMigration(sqlText: string) {
      for (const statement of sqlText
        .split(/-->\s*statement-breakpoint/g)
        .map((part) => part.trim())
        .filter(Boolean))
        await db.unsafe(statement);
    }

    afterAll(async () => {
      await closeClient(holder);
      await closeClient(observer);
      await closeClient(db);
      if (admin) {
        await admin.unsafe(`drop schema if exists "${schema}" cascade`);
        await admin.end({ timeout: 5 });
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
      process.env.DATABASE_URL_UNPOOLED = connectionString;
      process.env.TEST_DATABASE_URL_UNPOOLED = connectionString;
      process.env.APP_ORIGIN = "https://app.test";
      clerkBoundary.auth.mockClear();
      try {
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
          (select count(*)::int from billing_checkout_intents) as checkouts,
          (select count(*)::int from billing_provider_inbox) as provider_inbox,
          (select count(*)::int from billing_provider_outbox) as provider_outbox,
          (select count(*)::int from billing_purchase_payments) as payments,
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

    it("serializes simultaneous first-owner requests across two workspaces and on the same workspace", async () => {
      const owner = await seedUser();
      const firstWorkspace = await seedWorkspace(owner.id);
      const secondWorkspace = await seedWorkspace(owner.id);
      expect(await ownerCounts(owner.id)).toEqual({
        accounts: 0,
        links: 0,
        audits: 0,
      });
      setActor(owner.clerkId);
      const initial = await withDefaultApp(async ({ summaryRoute }) =>
        Promise.all([
          getSummary(summaryRoute, firstWorkspace),
          getSummary(summaryRoute, secondWorkspace),
        ]),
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

      const linkedWorkspace =
        initialBodies[0].data?.availability?.state === "configured"
          ? firstWorkspace
          : secondWorkspace;
      const repeated = await withDefaultApp(async ({ summaryRoute }) =>
        Promise.all([
          getSummary(summaryRoute, linkedWorkspace),
          getSummary(summaryRoute, linkedWorkspace),
        ]),
      );
      expect(repeated.map((response) => response.status)).toEqual([200, 200]);
      expect(
        (await Promise.all(repeated.map(body))).every(
          (result) => result.data?.availability?.state === "configured",
        ),
      ).toBe(true);
      expect(await ownerCounts(owner.id)).toEqual({
        accounts: 1,
        links: 1,
        audits: 2,
      });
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
        await waitForSummaryLockWait();
        hold.resolve(undefined);
        released = true;
        await transaction;
        return await pending;
      } finally {
        if (!released) hold.resolve(undefined);
        await transaction;
      }
    }

    async function waitForSummaryLockWait() {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const waiters = await observer`
          select wait_event_type, wait_event, state
          from pg_stat_activity
          where application_name=${appName}
            and datname=current_database()
            and wait_event_type='Lock'
        `;
        if (waiters.length > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(
        "Summary request did not enter a PostgreSQL row-lock wait.",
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
      const before = await counts();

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
      const mutationFailures = await withDefaultApp(({ mutateBilling }) =>
        Promise.all([
          mutateBilling(
            validMutation("quotes", { action: "creative.static", input: {} }),
            secondWorkspace,
            "quote",
          ),
          mutateBilling(
            validMutation("reservations", {
              quoteId: randomUUID(),
              action: "creative.static",
              input: {},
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
      expect((await counts()).accounts).toBe(before.accounts);
      expect((await counts()).links).toBe(before.links);
      expect((await counts()).audits).toBe(before.audits);
      expect((await counts()).quotes).toBe(before.quotes);
      expect((await counts()).operations).toBe(before.operations);
      expect((await counts()).checkouts).toBe(before.checkouts);
      expect((await counts()).provider_inbox).toBe(before.provider_inbox);
      expect((await counts()).provider_outbox).toBe(before.provider_outbox);
      expect((await counts()).payments).toBe(before.payments);
      expect((await counts()).feedback).toBe(before.feedback);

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
    });
  },
);
