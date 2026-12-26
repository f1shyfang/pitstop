// Current-schema coverage with synthetic Clerk sessions. This does not run or
// replace the separately pinned actor-provisioning rehearsal on 0000–0002.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as bootstrap } from "@/app/api/identity/bootstrap/route";
import { POST as retired } from "@/app/api/users/route";
import { type Actor, provisionActor, requireActor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import {
  identityNativeTarget,
  migrateIdentitySchema,
} from "@/modules/identity/infrastructure/identity-native.test-fixture";
import {
  captureFixtureOutcome,
  type FixtureOutcome,
} from "@/test/fixture-outcome";

const origin = "https://actor.example.test";
const sharedEmail = "Contact@Example.Test";

function profile(id: string, status = "verified") {
  return {
    id,
    primaryEmailAddressId: "primary",
    emailAddresses: [
      {
        id: "other",
        emailAddress: "other@example.test",
        verification: { status: "verified" },
      },
      { id: "primary", emailAddress: sharedEmail, verification: { status } },
    ],
  };
}
function session(
  userId: string | null,
  sessionId: string | null = randomUUID(),
) {
  return { userId, sessionId };
}
type Context = {
  db: AppDb;
  session: ReturnType<typeof session>;
  profile: ReturnType<typeof profile> | null;
};
const invocation = new AsyncLocalStorage<Context>();
function current() {
  const context = invocation.getStore();
  if (!context) throw new Error("Missing actor invocation");
  return context;
}
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => current().session,
  currentUser: async () => current().profile,
}));
vi.mock("@/lib/db", () => ({ getDb: () => current().db }));

function request(path: string, body = {}) {
  return new Request(origin + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin,
      "sec-fetch-site": "same-origin",
    },
    body: JSON.stringify(body),
  });
}

async function waitForBlocked(
  tx: postgres.TransactionSql,
  waiter: number,
  blocker: number,
  kind: "advisory" | "transactionid",
) {
  await expect
    .poll(
      async () => {
        const [row] = await tx`SELECT EXISTS (
      SELECT 1 FROM pg_locks WHERE pid = ${waiter} AND NOT granted
        AND locktype = ${kind} AND ${blocker} = ANY(pg_blocking_pids(pid))
    ) AS waiting`;
        return row.waiting;
      },
      { timeout: 3000, interval: 20 },
    )
    .toBe(true);
}

it("refuses a canonical allocation combined with historical actor authority", () => {
  for (const key of [
    "SLOWLANE_TEST_IDENTITY_ACTOR_PROVISIONING_DATABASE_URL",
    "SLOWLANE_TEST_IDENTITY_ACTOR_PROVISIONING_ROOT_AUTHORITY",
  ]) {
    expect(() =>
      identityNativeTarget({
        IDENTITY_CANONICAL_TEST_DATABASE_URL:
          "postgres://owner@127.0.0.1:55433/test_identity",
        [key]: "set",
      }),
    ).toThrow("single dedicated test target");
  }
});

const target = identityNativeTarget();
describe.skipIf(!target)(
  "Actor provisioning on the current Identity journal",
  () => {
    const namespace = `actor_test_${randomUUID().replaceAll("-", "")}`;
    const clients: ReturnType<typeof postgres>[] = [];
    let created = false;
    let admin: ReturnType<typeof postgres>;
    let one: AppDb;
    let two: AppDb;
    let firstPid: number;
    let secondPid: number;

    function open() {
      if (!target) throw new Error("Canonical Identity allocation required");
      const client = postgres(target.raw, {
        max: 1,
        prepare: false,
        ssl: false,
        connect_timeout: 5,
        connection: {
          search_path: namespace,
          statement_timeout: 15000,
          lock_timeout: 10000,
        },
        onnotice: () => {},
      });
      clients.push(client);
      return client;
    }

    beforeAll(async () => {
      if (!target) throw new Error("Canonical Identity allocation required");
      admin = open();
      await target.attest(admin);
      await admin`CREATE SCHEMA ${admin(namespace)}`;
      created = true;
      await migrateIdentitySchema(admin, namespace);
      const first = open();
      const second = open();
      const pids = [];
      for (const client of clients) {
        await target.attest(client);
        const [row] = await client<
          { pid: number; path: string }[]
        >`SELECT pg_backend_pid() AS pid,current_schema() AS path`;
        expect(row.path).toBe(namespace);
        pids.push(row.pid);
      }
      expect(new Set(pids).size).toBe(3);
      [, firstPid, secondPid] = pids;
      one = drizzle(first, { schema });
      two = drizzle(second, { schema });
      vi.stubEnv("APP_ORIGIN", origin);
    }, 60000);

    afterAll(async () => {
      vi.unstubAllEnvs();
      const failures: unknown[] = [];
      const cleanup = async (task: () => Promise<unknown>) => {
        try {
          await task();
        } catch (error) {
          failures.push(error);
        }
      };
      for (const client of clients.slice(1))
        await cleanup(() => client.end({ timeout: 2 }));
      if (created)
        await cleanup(async () => {
          await admin`DROP SCHEMA ${admin(namespace)} CASCADE`;
          expect(
            await admin`SELECT 1 FROM pg_namespace WHERE nspname=${namespace}`,
          ).toHaveLength(0);
        });
      if (admin) await cleanup(() => admin.end({ timeout: 2 }));
      if (failures.length)
        throw new AggregateError(failures, "Actor fixture cleanup failed");
    }, 30000);

    function context(subject: string, db = one): Context {
      return { db, session: session(subject), profile: profile(subject) };
    }
    async function snapshot() {
      return admin`SELECT
        (SELECT jsonb_agg(u ORDER BY id) FROM users u) AS users,
        (SELECT jsonb_agg(p ORDER BY user_id) FROM identity_preferences p) AS preferences,
        (SELECT count(*) FROM identity_workspaces) AS workspaces,
        (SELECT count(*) FROM identity_memberships) AS memberships,
        (SELECT count(*) FROM identity_invitations) AS invitations,
        (SELECT count(*) FROM identity_audit_events) AS audit`;
    }

    it("replays bootstrap by subject without assigning a workspace or creating invitations", async () => {
      const subject = "bootstrap";
      const actor = await invocation.run(context(subject), provisionActor);
      for (const db of [one, two]) {
        const response = await invocation.run(context(subject, db), () =>
          bootstrap(request("/api/identity/bootstrap")),
        );
        expect(response.status).toBe(200);
        expect((await response.json()).data).toMatchObject({
          actor: { id: actor.userId },
          workspaces: [],
          selectedWorkspaceId: null,
        });
      }
      expect(
        await admin`SELECT user_id FROM identity_preferences WHERE user_id=${actor.userId}`,
      ).toEqual([{ user_id: actor.userId }]);
      expect((await snapshot())[0]).toMatchObject({
        workspaces: "0",
        memberships: "0",
        invitations: "0",
        audit: "0",
      });
    });

    it("stores lowercased verified contacts without linking legacy users and clears an unverified primary on replay", async () => {
      const email = sharedEmail.toLowerCase();
      const legacy =
        await admin`INSERT INTO users (email) VALUES (${email}) RETURNING *`;
      const a = await invocation.run(context("contact-a"), provisionActor);
      const b = await invocation.run(context("contact-b", two), provisionActor);
      expect(new Set([a.userId, b.userId, legacy[0].id]).size).toBe(3);
      expect(
        await admin`SELECT clerk_user_id,email FROM users WHERE id IN (${a.userId},${b.userId}) ORDER BY clerk_user_id`,
      ).toEqual([
        { clerk_user_id: "contact-a", email },
        { clerk_user_id: "contact-b", email },
      ]);
      const replay = await invocation.run(
        {
          ...context("contact-a", two),
          profile: profile("contact-a", "unverified"),
        },
        provisionActor,
      );
      expect(replay.userId).toBe(a.userId);
      expect(await admin`SELECT email FROM users WHERE id=${a.userId}`).toEqual(
        [{ email: null }],
      );
      const absent = await invocation.run(
        {
          ...context("contact-b"),
          profile: { ...profile("contact-b"), emailAddresses: [] },
        },
        provisionActor,
      );
      expect(absent.userId).toBe(b.userId);
      expect(await admin`SELECT email FROM users WHERE id=${b.userId}`).toEqual(
        [{ email: null }],
      );
      expect(await admin`SELECT * FROM users WHERE id=${legacy[0].id}`).toEqual(
        legacy,
      );
    });

    it("rejects missing or mismatched identities and submitted bootstrap identity without writes", async () => {
      const valid = context("protected");
      await invocation.run(valid, provisionActor);
      const before = await snapshot();
      for (const invalid of [
        { ...valid, session: session(null) },
        { ...valid, session: session("protected", null) },
        { ...valid, profile: null },
        { ...valid, profile: profile("other", "unverified") },
      ]) {
        await expect(
          invocation.run(invalid, provisionActor),
        ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
        expect(await snapshot()).toEqual(before);
      }
      const response = await invocation.run(valid, () =>
        bootstrap(
          request("/api/identity/bootstrap", {
            actorId: randomUUID(),
            role: "owner",
          }),
        ),
      );
      expect(response.status).toBe(400);
      expect(await snapshot()).toEqual(before);
      const noOrigin = request("/api/identity/bootstrap");
      noOrigin.headers.delete("origin");
      expect(
        (await invocation.run(valid, () => bootstrap(noOrigin))).status,
      ).toBe(403);
      expect(await snapshot()).toEqual(before);
    });

    it("keeps POST /api/users retired after checking the signed-in subject and ignores submitted identity", async () => {
      const valid = context("retired");
      const actor = await invocation.run(valid, provisionActor);
      const before = await snapshot();
      for (const [identity, status] of [
        [valid, 410],
        [context("unmapped"), 409],
        [{ ...valid, session: session(null, null), profile: null }, 401],
      ] as const) {
        const response = await invocation.run(identity, () =>
          retired(
            request("/api/users", {
              actorId: actor.userId,
              email: "forged@example.test",
            }),
          ),
        );
        expect(response.status).toBe(status);
        expect(await snapshot()).toEqual(before);
      }
    });

    it("returns one stable actor to concurrent sessions for a new subject", async () => {
      const subject = "concurrent";
      const left = context(subject);
      const right = context(subject, two);
      const [a, b] = await Promise.all([
        invocation.run(left, provisionActor),
        invocation.run(right, provisionActor),
      ]);
      expect(a.sessionId).toBe(left.session.sessionId);
      expect(b.sessionId).toBe(right.session.sessionId);
      expect(b.userId).toBe(a.userId);
      expect(await invocation.run(right, requireActor)).toEqual(b);
      expect(
        await admin`SELECT id FROM users WHERE clerk_user_id=${subject}`,
      ).toEqual([{ id: a.userId }]);
    });

    it("observes an uncommitted insert blocking the competing subject upsert before both converge", async () => {
      const subject = "gated";
      // Key the transaction gate by this isolated users table. Commit or rollback
      // releases it even when observation fails. The trigger never runs on UPDATE.
      await admin`CREATE FUNCTION hold_insert() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock(TG_RELID::bigint);
        RETURN NEW;
      END $$`;
      await admin`CREATE TRIGGER hold_actor AFTER INSERT ON users FOR EACH ROW
      WHEN (NEW.clerk_user_id = 'gated') EXECUTE FUNCTION hold_insert()`;
      const pending: Promise<FixtureOutcome<Actor>>[] = [];
      const observation = await captureFixtureOutcome(() =>
        admin.begin(async (tx) => {
          const [{ pid }] =
            await tx`SELECT pg_backend_pid() AS pid,pg_advisory_xact_lock('users'::regclass::oid::bigint)`;
          pending.push(
            captureFixtureOutcome(() =>
              invocation.run(context(subject), provisionActor),
            ),
          );
          await waitForBlocked(tx, firstPid, pid, "advisory");
          pending.push(
            captureFixtureOutcome(() =>
              invocation.run(context(subject, two), provisionActor),
            ),
          );
          await waitForBlocked(tx, secondPid, firstPid, "transactionid");
          expect(
            await tx`SELECT 1 FROM users WHERE clerk_user_id=${subject}`,
          ).toHaveLength(0);
        }),
      );
      const actors = await Promise.all(pending);
      if (!observation.ok) throw observation.error;
      const ids = actors.map((result) => {
        if (!result.ok) throw result.error;
        return result.value.userId;
      });
      expect(ids).toHaveLength(2);
      expect(ids[1]).toBe(ids[0]);
      expect(
        await admin`SELECT id FROM users WHERE clerk_user_id=${subject}`,
      ).toEqual([{ id: ids[0] }]);
    }, 25000);
  },
);
