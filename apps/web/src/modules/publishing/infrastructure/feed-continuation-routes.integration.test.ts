import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import { GET as feedGet } from "@/app/api/publishing/workspaces/[workspaceId]/feed/route";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const foreignWorkspaceId = "00000000-0000-4000-8000-000000000099";
const actorId = "00000000-0000-4000-8000-000000000002";
const publishing = fileURLToPath(
  new URL("../../../../drizzle/0007_publishing.sql", import.meta.url),
);
let engine: PGlite | undefined;

function database(): PGlite {
  if (!engine) throw new Error("Test database is not initialized.");
  return engine;
}

function request(query = "", targetWorkspace = workspaceId) {
  return new Request(
    `https://app.example.test/api/publishing/workspaces/${targetWorkspace}/feed${query ? `?${query}` : ""}`,
  );
}

function cursor(sequence: number) {
  return Buffer.from(`${workspaceId}:${sequence}`).toString("base64url");
}

async function appendEvents(first: number, last: number) {
  for (let sequence = first; sequence <= last; sequence += 1) {
    const id = `10000000-0000-4000-8000-${sequence.toString(16).padStart(12, "0")}`;
    const requestKey = `20000000-0000-4000-8000-${sequence.toString(16).padStart(12, "0")}`;
    await database().query(
      `INSERT INTO publishing_placements(id,workspace_id,request_key,request_digest,draft_payload,created_by)
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4,'{}'::jsonb,$5::uuid)`,
      [id, workspaceId, requestKey, `digest-${sequence}`, actorId],
    );
    await database().query(
      `INSERT INTO publishing_feed_events(workspace_id,sequence,placement_id,state)
       VALUES ($1::uuid,$2,$3::uuid,'public')`,
      [workspaceId, sequence, id],
    );
  }
  await database().query(
    `INSERT INTO publishing_feed_heads(workspace_id,next_sequence,oldest_sequence)
     VALUES ($1::uuid,$2,1)
     ON CONFLICT (workspace_id) DO UPDATE SET next_sequence=EXCLUDED.next_sequence`,
    [workspaceId, last + 1],
  );
}

async function seedFeed(count: number) {
  await appendEvents(1, count);
}

async function responseData(response: Response) {
  return (await response.json()) as {
    data?: {
      watermark: string;
      cursor: string;
      events: Array<{ sequence: string }>;
      snapshot: Array<unknown> | null;
      resyncRequired: boolean;
    };
    error?: { code?: string };
  };
}

async function durableState() {
  const result = await database().query(
    `SELECT
       (SELECT count(*)::int FROM publishing_placements) AS placements,
       (SELECT count(*)::int FROM publishing_feed_events) AS events,
       (SELECT count(*)::int FROM publishing_feed_heads) AS heads,
       (SELECT count(*)::int FROM identity_audit_events) AS audits`,
  );
  return result.rows[0];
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
    INSERT INTO users VALUES ('${actorId}','clerk-owner');
    INSERT INTO identity_workspaces VALUES ('${workspaceId}','${actorId}'), ('${foreignWorkspaceId}','${actorId}');
    INSERT INTO identity_memberships(workspace_id,user_id) VALUES ('${workspaceId}','${actorId}');
  `);
  await engine.exec(await readFile(publishing, "utf8"));
});

afterEach(async () => {
  fixture.db = undefined;
  fixture.clerkUserId = "clerk-owner";
  await engine?.close();
  engine = undefined;
});

describe("GET publishing feed continuation", () => {
  it("returns every committed event once when pages stop before the observed head", async () => {
    await seedFeed(5);

    const firstResponse = await feedGet(request("limit=2"));
    expect(firstResponse.status).toBe(200);
    expect(firstResponse.headers.get("cache-control")).toContain("private");
    expect(firstResponse.headers.get("cache-control")).toContain("no-store");
    expect(firstResponse.headers.get("vary")?.toLowerCase()).toContain(
      "cookie",
    );
    const first = (await responseData(firstResponse)).data;
    expect(first).toBeDefined();
    if (!first) throw new Error("Feed response is missing data.");
    expect(first.watermark).toBe("5");
    expect(first.cursor).toBe(cursor(2));
    expect(first.events.map((event) => event.sequence)).toEqual(["1", "2"]);

    const emitted = [...first.events.map((event) => event.sequence)];
    let nextCursor = first.cursor;
    for (let page = 0; page < 3; page += 1) {
      const response = await feedGet(
        request(`limit=2&cursor=${encodeURIComponent(nextCursor)}`),
      );
      expect(response.status).toBe(200);
      const body = (await responseData(response)).data;
      expect(body).toBeDefined();
      if (!body) throw new Error("Feed response is missing data.");
      emitted.push(...body.events.map((event) => event.sequence));
      nextCursor = body.cursor;
    }
    expect(emitted).toEqual(["1", "2", "3", "4", "5"]);
    expect(new Set(emitted).size).toBe(5);
  });

  it("preserves live continuation across appends and empty pages", async () => {
    const initiallyEmpty = await responseData(await feedGet(request()));
    expect(initiallyEmpty.data?.events).toEqual([]);
    expect(initiallyEmpty.data?.watermark).toBe("0");
    expect(initiallyEmpty.data?.cursor).toBe(cursor(0));

    await seedFeed(3);
    const first = await responseData(await feedGet(request("limit=2")));
    expect(first.data?.events.map((event) => event.sequence)).toEqual([
      "1",
      "2",
    ]);
    expect(first.data?.watermark).toBe("3");
    expect(first.data?.cursor).toBe(cursor(2));

    await appendEvents(4, 4);
    const second = await responseData(
      await feedGet(request(`limit=2&cursor=${encodeURIComponent(cursor(2))}`)),
    );
    expect(second.data?.events.map((event) => event.sequence)).toEqual([
      "3",
      "4",
    ]);
    expect(second.data?.watermark).toBe("4");
    expect(second.data?.cursor).toBe(cursor(4));

    const caughtUp = await responseData(
      await feedGet(request(`cursor=${encodeURIComponent(cursor(4))}`)),
    );
    expect(caughtUp.data?.events).toEqual([]);
    expect(caughtUp.data?.watermark).toBe("4");
    expect(caughtUp.data?.cursor).toBe(cursor(4));

    const future = await responseData(
      await feedGet(request(`cursor=${encodeURIComponent(cursor(9))}`)),
    );
    expect(future.data?.events).toEqual([]);
    expect(future.data?.watermark).toBe("4");
    expect(future.data?.cursor).toBe(cursor(9));

    const empty = await responseData(await feedGet(request()));
    expect(empty.data?.events).toEqual([]);
    expect(empty.data?.watermark).toBe("4");
    expect(empty.data?.cursor).toBe(cursor(4));
  });

  it("uses the actual emitted bigint sequence across gaps", async () => {
    await appendEvents(1, 1);
    const largeSequence = "9007199254740993";
    const id = "10000000-0000-4000-8000-000000000002";
    const requestKey = "20000000-0000-4000-8000-000000000002";
    await database().query(
      `INSERT INTO publishing_placements(id,workspace_id,request_key,request_digest,draft_payload,created_by)
       VALUES ($1::uuid,$2::uuid,$3::uuid,'digest-large','{}'::jsonb,$4::uuid)`,
      [id, workspaceId, requestKey, actorId],
    );
    await database().query(
      `INSERT INTO publishing_feed_events(workspace_id,sequence,placement_id,state)
       VALUES ($1::uuid,$2::bigint,$3::uuid,'public')`,
      [workspaceId, largeSequence, id],
    );
    await database().query(
      `UPDATE publishing_feed_heads SET next_sequence=$2::bigint WHERE workspace_id=$1::uuid`,
      [workspaceId, "9007199254740994"],
    );

    const first = await responseData(await feedGet(request("limit=1")));
    expect(first.data?.events.map((event) => event.sequence)).toEqual(["1"]);
    expect(first.data?.cursor).toBe(cursor(1));
    const second = await responseData(
      await feedGet(request(`limit=1&cursor=${encodeURIComponent(cursor(1))}`)),
    );
    expect(second.data?.watermark).toBe("9007199254740993");
    expect(second.data?.events.map((event) => event.sequence)).toEqual([
      largeSequence,
    ]);
    expect(second.data?.cursor).toBe(
      Buffer.from(`${workspaceId}:${largeSequence}`).toString("base64url"),
    );
  });

  it("resyncs pruned cursors at the snapshot watermark and replays later events", async () => {
    await seedFeed(5);
    await database().query(
      `DELETE FROM publishing_feed_events WHERE workspace_id=$1::uuid AND sequence < 4`,
      [workspaceId],
    );
    await database().query(
      `UPDATE publishing_feed_heads SET oldest_sequence=4 WHERE workspace_id=$1::uuid`,
      [workspaceId],
    );

    const resyncResponse = await feedGet(
      request(`cursor=${encodeURIComponent(cursor(2))}`),
    );
    expect(resyncResponse.status).toBe(200);
    const resync = (await responseData(resyncResponse)).data;
    expect(resync?.resyncRequired).toBe(true);
    expect(resync?.events).toEqual([]);
    expect(resync?.snapshot).toHaveLength(5);
    expect(resync?.watermark).toBe("5");
    expect(resync?.cursor).toBe(cursor(5));

    await appendEvents(6, 6);
    const replay = await responseData(
      await feedGet(request(`cursor=${encodeURIComponent(cursor(5))}`)),
    );
    expect(replay.data?.resyncRequired).toBe(false);
    expect(replay.data?.events.map((event) => event.sequence)).toEqual(["6"]);
    expect(replay.data?.cursor).toBe(cursor(6));
  });

  it("keeps GET read-only and enforces workspace membership and session access", async () => {
    await seedFeed(2);
    const before = await durableState();
    const response = await feedGet(request());
    expect(response.status).toBe(200);
    expect(await durableState()).toEqual(before);

    const foreign = await feedGet(request("", foreignWorkspaceId));
    expect(foreign.status).toBe(404);
    expect((await responseData(foreign)).error?.code).toBe("NOT_FOUND");

    await database().query(
      `DELETE FROM identity_memberships WHERE workspace_id=$1::uuid AND user_id=$2::uuid`,
      [workspaceId, actorId],
    );
    const revoked = await feedGet(request());
    expect(revoked.status).toBe(404);
    expect((await responseData(revoked)).error?.code).toBe("NOT_FOUND");

    fixture.clerkUserId = null;
    const anonymous = await feedGet(request());
    expect(anonymous.status).toBe(401);
    expect((await responseData(anonymous)).error?.code).toBe("UNAUTHENTICATED");
  });
});
