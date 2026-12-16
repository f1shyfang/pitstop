import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPublishingConnectionComponentColumns } from "@/modules/publishing/infrastructure/component-connection-columns.test-fixture";

const fixture = vi.hoisted(() => ({
  db: undefined as unknown,
  clerkUserId: "clerk-owner" as string | null,
}));
vi.mock("@/lib/db", () => ({ getDb: () => fixture.db }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: fixture.clerkUserId,
    sessionId: fixture.clerkUserId ? "session-test" : null,
  }),
  currentUser: async () => null,
}));

import { GET as listDrafts } from "@/app/api/publishing/workspaces/[workspaceId]/drafts/route";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const foreignWorkspaceId = "00000000-0000-4000-8000-000000000099";
const actorId = "00000000-0000-4000-8000-000000000002";
const memberId = "00000000-0000-4000-8000-000000000003";
const publishing = fileURLToPath(
  new URL("../../../../drizzle/0007_publishing.sql", import.meta.url),
);
const scheduling = fileURLToPath(
  new URL(
    "../../../../drizzle/0015_publishing_scheduling.sql",
    import.meta.url,
  ),
);
const authors = fileURLToPath(
  new URL(
    "../../../../drizzle/0016_publishing_review_authors.sql",
    import.meta.url,
  ),
);
let engine: PGlite | undefined;

function database(): PGlite {
  if (!engine) throw new Error("Test database is not initialized.");
  return engine;
}

function url(query = "", targetWorkspace = workspaceId) {
  return `https://app.example.test/api/publishing/workspaces/${targetWorkspace}/drafts${query ? `?${query}` : ""}`;
}

function request(query = "", targetWorkspace = workspaceId) {
  return new Request(url(query, targetWorkspace));
}

function uuid(number: number): string {
  return `10000000-0000-4000-8000-${number.toString(16).padStart(12, "0")}`;
}

async function seedPlacement(input: {
  id: string;
  targetWorkspace?: string;
  state?: string;
  updatedAt: string;
  reason?: string;
  payload?: string;
}) {
  await database().query(
    `INSERT INTO publishing_placements(id,workspace_id,request_key,request_digest,draft_payload,state,reason,created_by,updated_at)
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5::jsonb,$6,$7,$8::uuid,$9::timestamptz)`,
    [
      input.id,
      input.targetWorkspace ?? workspaceId,
      uuid(Number.parseInt(input.id.slice(-12), 16) + 1000),
      "request-digest-secret",
      input.payload ??
        '{"caption":"caption-secret","privateToken":"payload-secret"}',
      input.state ?? "draft",
      input.reason ?? "provider-error-secret",
      actorId,
      input.updatedAt,
    ],
  );
}

async function seedOrderedRows(count: number) {
  for (let n = count; n > 0; n -= 1) {
    const stamp = `2026-11-04T00:${String(Math.floor((n - 1) / 60)).padStart(2, "0")}:${String((n - 1) % 60).padStart(2, "0")}.123456Z`;
    await seedPlacement({
      id: uuid(n),
      updatedAt: stamp,
      state: n % 2 ? "draft" : "scheduled",
    });
  }
}

async function getPage(query = "", targetWorkspace = workspaceId) {
  return listDrafts(request(query, targetWorkspace));
}

function expectPrivate(response: Response) {
  expect(response.headers.get("cache-control")).toContain("private");
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.headers.get("vary")?.toLowerCase()).toContain("cookie");
  expect(response.headers.get("x-request-id")).toBeTruthy();
}

async function durableState() {
  const result = await database().query(
    `SELECT
      (SELECT count(*)::int FROM publishing_placements) AS placements,
      (SELECT count(*)::int FROM publishing_placement_snapshots) AS snapshots,
      (SELECT count(*)::int FROM publishing_jobs) AS jobs,
      (SELECT count(*)::int FROM publishing_commands) AS commands,
      (SELECT count(*)::int FROM publishing_feed_events) AS feed_events,
      (SELECT count(*)::int FROM identity_audit_events) AS audits,
      (SELECT string_agg(id::text || ':' || state || ':' || updated_at::text, ',' ORDER BY id) FROM publishing_placements) AS values`,
  );
  return result.rows[0];
}

function encodeCursor(payload: Record<string, unknown>) {
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

beforeEach(async () => {
  engine = new PGlite();
  fixture.db = drizzle(engine);
  fixture.clerkUserId = "clerk-owner";
  process.env.APP_ORIGIN = "https://app.example.test";
  await engine.exec(`
    CREATE TABLE users(id uuid PRIMARY KEY, clerk_user_id text UNIQUE);
    CREATE TABLE identity_workspaces(id uuid PRIMARY KEY, owner_user_id uuid NOT NULL);
    CREATE TABLE identity_memberships(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, user_id uuid NOT NULL, UNIQUE(workspace_id,user_id));
    CREATE TABLE identity_audit_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, actor_user_id uuid, actor_kind text NOT NULL, action text NOT NULL, target_type text NOT NULL, target_id text NOT NULL, metadata jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO users VALUES ('${actorId}','clerk-owner'), ('${memberId}','clerk-member');
    INSERT INTO identity_workspaces VALUES ('${workspaceId}','${actorId}'), ('${foreignWorkspaceId}','${actorId}');
    INSERT INTO identity_memberships(workspace_id,user_id) VALUES ('${workspaceId}','${actorId}'), ('${workspaceId}','${memberId}');
  `);
  await engine.exec(await readFile(publishing, "utf8"));
  await applyPublishingConnectionComponentColumns(engine);
  await engine.exec(await readFile(scheduling, "utf8"));
  await engine.exec(await readFile(authors, "utf8"));
});

afterEach(async () => {
  fixture.db = undefined;
  fixture.clerkUserId = "clerk-owner";
  await engine?.close();
  engine = undefined;
});

describe("GET publishing drafts list contract", () => {
  it("walks more than 100 static rows in exact database order with bounded pages", async () => {
    await seedOrderedRows(107);
    const rawExpected = await database().query<{
      id: string;
      state: string;
      updated_at: string;
    }>(
      `SELECT id::text, state,
        to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
       FROM publishing_placements WHERE workspace_id=$1::uuid
       ORDER BY updated_at DESC,id DESC`,
      [workspaceId],
    );
    const before = await durableState();
    const firstResponse = await getPage();
    expect(firstResponse.status).toBe(200);
    expectPrivate(firstResponse);
    const first = (await firstResponse.json()) as {
      data: {
        items: Array<Record<string, unknown>>;
        nextCursor: string | null;
      };
      meta: { requestId: string };
    };
    expect(first.meta.requestId).toBeTruthy();
    expect(Object.keys(first.data).sort()).toEqual(["items", "nextCursor"]);
    expect(first.data.items).toHaveLength(50);
    expect(first.data.nextCursor).toEqual(expect.any(String));
    expect(first.data.items[0]).toEqual({
      id: uuid(107),
      state: "draft",
      updatedAt: "2026-11-04T00:01:46.123456Z",
    });
    expect(Object.keys(first.data.items[0] ?? {}).sort()).toEqual([
      "id",
      "state",
      "updatedAt",
    ]);

    const all = [...first.data.items];
    let cursor = first.data.nextCursor;
    for (let pageNumber = 0; cursor && pageNumber < 2; pageNumber += 1) {
      const response = await getPage(
        `cursor=${encodeURIComponent(cursor)}&limit=100`,
      );
      expect(response.status).toBe(200);
      expectPrivate(response);
      const page = (await response.json()) as {
        data: {
          items: Array<Record<string, unknown>>;
          nextCursor: string | null;
        };
      };
      expect(page.data.items.length).toBeLessThanOrEqual(100);
      all.push(...page.data.items);
      cursor = page.data.nextCursor;
    }
    expect(cursor).toBeNull();
    expect(all).toHaveLength(107);
    expect(new Set(all.map((item) => item.id)).size).toBe(107);
    expect(all).toEqual(
      rawExpected.rows.map(({ id, state, updated_at }) => ({
        id,
        state,
        updatedAt: updated_at,
      })),
    );
    expect(await durableState()).toEqual(before);
  });

  it("honors limit 1 and 100, exact item keys, and omits secret-bearing columns", async () => {
    await seedOrderedRows(101);
    const one = await getPage("limit=1");
    expect(one.status).toBe(200);
    const oneText = await one.text();
    const oneBody = JSON.parse(oneText) as {
      data: {
        items: Array<Record<string, unknown>>;
        nextCursor: string | null;
      };
    };
    expect(oneBody.data.items).toHaveLength(1);
    expect(oneBody.data.nextCursor).toBeTruthy();
    expect(Object.keys(oneBody.data.items[0] ?? {}).sort()).toEqual([
      "id",
      "state",
      "updatedAt",
    ]);
    for (const marker of [
      "caption-secret",
      "payload-secret",
      "provider-error-secret",
      "request-digest-secret",
    ]) {
      expect(oneText).not.toContain(marker);
    }

    const hundred = await getPage("limit=100");
    expect(hundred.status).toBe(200);
    const hundredBody = (await hundred.json()) as {
      data: { items: unknown[]; nextCursor: string | null };
    };
    expect(hundredBody.data.items).toHaveLength(100);
    expect(hundredBody.data.nextCursor).toBeTruthy();
    const last = await getPage(
      `limit=100&cursor=${encodeURIComponent(hundredBody.data.nextCursor ?? "")}`,
    );
    expect(last.status).toBe(200);
    const lastBody = (await last.json()) as {
      data: { items: unknown[]; nextCursor: string | null };
    };
    expect(lastBody.data.items).toHaveLength(1);
    expect(lastBody.data.nextCursor).toBeNull();
    const emptyCursor = encodeCursor({
      v: 1,
      workspaceId,
      updatedAt: "0001-01-01T00:00:00.000000Z",
      id: "00000000-0000-0000-0000-000000000000",
    });
    const empty = await getPage(
      `limit=1&cursor=${encodeURIComponent(emptyCursor)}`,
    );
    expect(empty.status).toBe(200);
    const emptyBody = (await empty.json()) as {
      data: { items: unknown[]; nextCursor: string | null };
    };
    expect(emptyBody.data).toEqual({ items: [], nextCursor: null });
  });

  it("rejects malformed and ambiguous query strings with one generic 400", async () => {
    const invalid = [
      "unknown=x",
      "limit=1&limit=1",
      "cursor=x&cursor=x",
      "limit=",
      "limit=0",
      "limit=101",
      "limit=01",
      "limit=%201",
      "limit=%2B1",
      "limit=1.0",
      "limit=1e2",
      "cursor=",
      `cursor=${"a".repeat(513)}`,
    ];
    const badCursors = [
      "not-base64",
      "eyJ2IjoxfQ==",
      encodeCursor({
        v: 2,
        workspaceId,
        updatedAt: "2026-11-04T00:00:00.000000Z",
        id: uuid(1),
      }),
      encodeCursor({
        v: 1,
        workspaceId,
        updatedAt: "2026-02-30T00:00:00.000000Z",
        id: uuid(1),
      }),
      encodeCursor({
        v: 1,
        workspaceId,
        updatedAt: "2026-11-04T00:00:00.000000Z",
        id: uuid(1),
        extra: true,
      }),
      Buffer.from("\xff\xfe", "binary").toString("base64url"),
      Buffer.from(
        JSON.stringify({
          workspaceId,
          v: 1,
          updatedAt: "2026-11-04T00:00:00.000000Z",
          id: uuid(1),
        }),
      ).toString("base64url"),
      Buffer.from(
        `{"v":1,"workspaceId":"${workspaceId}","updatedAt":"2026-11-04T00:00:00.000000Z","id":"${uuid(1)}","id":"${uuid(2)}"}`,
      ).toString("base64url"),
    ];
    invalid.push(
      ...badCursors.map((cursor) => `cursor=${encodeURIComponent(cursor)}`),
    );
    for (const query of invalid) {
      const response = await getPage(query);
      expect(response.status, query).toBe(400);
      expectPrivate(response);
      const body = (await response.json()) as {
        error: { code: string; message: string; requestId: string };
      };
      expect(body.error).toMatchObject({
        code: "VALIDATION_ERROR",
        message: "Draft list query is invalid.",
      });
      expect(body.error.requestId).toBeTruthy();
    }
  });

  it("binds a valid-looking cursor to its workspace and never leaks foreign rows", async () => {
    await seedPlacement({
      id: uuid(1),
      updatedAt: "2026-11-04T00:00:00.123456Z",
    });
    const foreignId = uuid(2);
    await seedPlacement({
      id: foreignId,
      targetWorkspace: foreignWorkspaceId,
      updatedAt: "2026-11-04T00:00:00.123456Z",
    });
    const foreignCursor = encodeCursor({
      v: 1,
      workspaceId: foreignWorkspaceId,
      updatedAt: "2026-11-04T00:00:00.123456Z",
      id: foreignId,
    });
    const response = await getPage(
      `cursor=${encodeURIComponent(foreignCursor)}`,
    );
    expect(response.status).toBe(400);
    expectPrivate(response);
    const invalidBody = await response.text();
    expect(invalidBody).not.toContain(foreignId);
    expect(invalidBody).toContain("Draft list query is invalid.");

    const forgedSeek = encodeCursor({
      v: 1,
      workspaceId,
      updatedAt: "9999-12-31T23:59:59.999999Z",
      id: "ffffffff-ffff-ffff-ffff-ffffffffffff",
    });
    const scoped = await getPage(`cursor=${encodeURIComponent(forgedSeek)}`);
    expect(scoped.status).toBe(200);
    const body = (await scoped.json()) as {
      data: { items: Array<{ id: string }> };
    };
    expect(body.data.items.map((item) => item.id)).toEqual([uuid(1)]);
  });

  it("rechecks current membership and returns no durable side effects for reads", async () => {
    fixture.clerkUserId = "clerk-member";
    await seedPlacement({
      id: uuid(1),
      updatedAt: "2026-11-04T00:00:00.123456Z",
    });
    const valid = await getPage();
    expect(valid.status).toBe(200);
    await database().exec(
      `DELETE FROM identity_memberships WHERE workspace_id='${workspaceId}' AND user_id='${memberId}'`,
    );
    const revoked = await getPage();
    expect(revoked.status).toBe(404);
    expectPrivate(revoked);
    fixture.clerkUserId = "clerk-uninitialized";
    const uninitialized = await getPage();
    expect(uninitialized.status).toBe(409);
    expectPrivate(uninitialized);
    fixture.clerkUserId = null;
    const signedOut = await getPage();
    expect(signedOut.status).toBe(401);
    expectPrivate(signedOut);
    expect(await durableState()).toMatchObject({
      placements: 1,
      snapshots: 0,
      jobs: 0,
      commands: 0,
      feed_events: 0,
      audits: 0,
    });
  });

  it("fails closed for infinite and out-of-range persisted timestamps, including lookahead", async () => {
    await seedPlacement({
      id: uuid(1),
      updatedAt: "2026-11-04T00:00:00.123456Z",
    });
    await database().query(
      `INSERT INTO publishing_placements(id,workspace_id,request_key,request_digest,created_by,updated_at)
       VALUES ($1::uuid,$2::uuid,$3::uuid,'invalid-time', $4::uuid,'-infinity'::timestamptz)`,
      [uuid(2), workspaceId, uuid(1002), actorId],
    );
    const lookahead = await getPage("limit=1");
    expect(lookahead.status).toBe(409);
    expectPrivate(lookahead);
    expect(await lookahead.text()).toContain("Draft list is unavailable.");

    await database().exec(`DELETE FROM publishing_placements`);
    await database().query(
      `INSERT INTO publishing_placements(id,workspace_id,request_key,request_digest,created_by,updated_at)
       VALUES ($1::uuid,$2::uuid,$3::uuid,'invalid-time',$4::uuid,'infinity'::timestamptz)`,
      [uuid(3), workspaceId, uuid(1003), actorId],
    );
    const infinite = await getPage();
    expect(infinite.status).toBe(409);
    expectPrivate(infinite);

    await database().exec(`DELETE FROM publishing_placements`);
    await database().query(
      `INSERT INTO publishing_placements(id,workspace_id,request_key,request_digest,created_by,updated_at)
       VALUES ($1::uuid,$2::uuid,$3::uuid,'invalid-time',$4::uuid,'10000-01-01T00:00:00Z'::timestamptz)`,
      [uuid(4), workspaceId, uuid(1004), actorId],
    );
    const outOfRange = await getPage();
    expect(outOfRange.status).toBe(409);
    expectPrivate(outOfRange);
  });
});
