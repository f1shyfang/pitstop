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
const actorId = "00000000-0000-4000-8000-000000000002";
const publishing = fileURLToPath(
  new URL("../../../../drizzle/0007_publishing.sql", import.meta.url),
);
let engine: PGlite | undefined;

function database(): PGlite {
  if (!engine) throw new Error("Test database is not initialized.");
  return engine;
}

function request(query = "") {
  return new Request(
    `https://app.example.test/api/publishing/workspaces/${workspaceId}/feed${query ? `?${query}` : ""}`,
  );
}

function cursor(sequence: number) {
  return Buffer.from(`${workspaceId}:${sequence}`).toString("base64url");
}

async function seedFeed(count: number) {
  for (let sequence = 1; sequence <= count; sequence += 1) {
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
     VALUES ($1::uuid,$2,1)`,
    [workspaceId, count + 1],
  );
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
    INSERT INTO identity_workspaces VALUES ('${workspaceId}','${actorId}');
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
    expect(firstResponse.headers.get("vary")?.toLowerCase()).toContain("cookie");
    const first = (await firstResponse.json()) as {
      data: {
        watermark: string;
        cursor: string;
        events: Array<{ sequence: string }>;
      };
    };
    expect(first.data.watermark).toBe("5");
    expect(first.data.cursor).toBe(cursor(2));
    expect(first.data.events.map((event) => event.sequence)).toEqual(["1", "2"]);

    const emitted = [...first.data.events.map((event) => event.sequence)];
    let nextCursor = first.data.cursor;
    for (let page = 0; page < 3; page += 1) {
      const response = await feedGet(
        request(`limit=2&cursor=${encodeURIComponent(nextCursor)}`),
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        data: { watermark: string; cursor: string; events: Array<{ sequence: string }> };
      };
      emitted.push(...body.data.events.map((event) => event.sequence));
      nextCursor = body.data.cursor;
    }
    expect(emitted).toEqual(["1", "2", "3", "4", "5"]);
    expect(new Set(emitted).size).toBe(5);
  });
});
