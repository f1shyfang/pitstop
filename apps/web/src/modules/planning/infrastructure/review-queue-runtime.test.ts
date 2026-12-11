import { readFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import { setupPgliteTestPool } from "@/test/pglite-pool";

const harness = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  actorId: "20000000-0000-4000-8000-000000000001",
  allowed: true,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: () => harness.db }));
vi.mock("@/lib/auth/actor", () => ({
  requireActor: async () => ({ userId: harness.actorId }),
}));
vi.mock("@/lib/auth/workspace", () => ({
  requireWorkspace: async (_actor: unknown, workspaceId: string) => {
    if (!harness.allowed)
      throw Object.assign(new Error("Membership required"), { status: 403 });
    return { workspaceId, role: "member" };
  },
  withWorkspaceMutation: async (
    _actor: unknown,
    workspaceId: string,
    _role: unknown,
    run: (tx: unknown, context: unknown) => Promise<unknown>,
  ) => {
    if (!harness.allowed || !harness.db)
      throw Object.assign(new Error("Membership required"), { status: 403 });
    return harness.db.transaction((tx) =>
      run(tx, {
        workspaceId,
        actor: { userId: harness.actorId },
        role: "member",
      }),
    );
  },
}));

import { GET } from "@/app/api/planning/[...segments]/route";

const databases = setupPgliteTestPool();
const workspaceId = "10000000-0000-4000-8000-000000000001";
const otherWorkspaceId = "10000000-0000-4000-8000-000000000002";
const id = (index: number) =>
  `30000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
afterEach(() => {
  harness.db = undefined;
  harness.allowed = true;
  harness.actorId = "20000000-0000-4000-8000-000000000001";
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
async function fixture(count = 30) {
  const db = await databases.acquire();
  await db.exec("SET TIME ZONE 'UTC'");
  await db.exec(
    await readFile(
      new URL("../../../../drizzle/0005_planning.sql", import.meta.url),
      "utf8",
    ),
  );
  await db.exec(
    "ALTER TABLE planning_briefs ADD COLUMN brand_snapshot jsonb, ADD COLUMN brand_snapshot_hash varchar(64), ADD COLUMN brand_knowledge_revision integer",
  );
  // Component read rows only; native workflow owns real producers/approval.
  for (let index = 1; index <= count; index++) {
    const stamp =
      index <= 3
        ? "2026-12-12 00:00:00.123456+00"
        : "2026-12-12 00:00:00.123455+00";
    await db.query(
      "INSERT INTO planning_campaigns(id,workspace_id,created_by,objective_text,audience_id,channel,format,pace,spoken_captions,updated_at) VALUES($1,$2,$3,'Goal',$4,'organic','video','daily',true,$5)",
      [id(index), workspaceId, harness.actorId, id(99), stamp],
    );
    await db.query(
      "INSERT INTO planning_briefs(id,workspace_id,campaign_id,revision,source_campaign_version,snapshot,created_by,created_at) VALUES($1,$2,$1,1,1,$3::jsonb,$4,$5)",
      [
        id(index),
        workspaceId,
        JSON.stringify({ objective: { text: `Goal ${index}` }, angles: [] }),
        harness.actorId,
        stamp,
      ],
    );
    await db.query(
      "UPDATE planning_campaigns SET state='review',review_brief_id=$1 WHERE id=$1 AND workspace_id=$2",
      [id(index), workspaceId],
    );
  }
  harness.db = drizzle(db) as unknown as AppDb;
  vi.stubEnv(
    "PLANNING_CURSOR_SECRET",
    "owned-queue-signing-secret-at-least32characters",
  );
  return db;
}
async function get(
  query: Record<string, string> = {},
  workspace = workspaceId,
) {
  const url = new URL("https://app.test/api/planning/review-queue");
  url.searchParams.set("workspaceId", workspace);
  for (const [key, value] of Object.entries(query))
    url.searchParams.set(key, value);
  const response = await GET(new Request(url));
  return { status: response.status, body: await response.json() };
}
async function data(query: Record<string, string> = {}) {
  const result = await get(query);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body.data;
}
describe("mounted undated Planning review queue", () => {
  it("continues beyond the previous25-item truncation while preserving Home brief DTOs", async () => {
    await fixture();
    const first = await data();
    expect(first.items).toHaveLength(25);
    expect(first.items[0]).toHaveProperty("snapshot");
    expect(first.items[0]).toHaveProperty("brandKnowledgeRevision");
    expect(first.nextCursor).toBeTypeOf("string");
    const next = await data({ cursor: first.nextCursor });
    expect(next.items).toHaveLength(5);
    expect(next.nextCursor).toBeNull();
    expect(
      new Set(
        [...first.items, ...next.items].map((item: { id: string }) => item.id),
      ).size,
    ).toBe(30);
  });
  it("orders calendar pages by immutable microseconds and ID including exact ties", async () => {
    const db = await fixture(6);
    await db.query(
      "UPDATE planning_campaigns SET updated_at='2027-01-01' WHERE id=$1",
      [id(6)],
    );
    const expected = [id(3), id(2), id(1), id(6), id(5), id(4)];
    let cursor: string | undefined;
    const seen: string[] = [];
    do {
      const page = await data({
        view: "calendar",
        pageSize: "2",
        ...(cursor ? { cursor } : {}),
      });
      for (const item of page.items) {
        expect(Object.keys(item).sort()).toEqual([
          "campaignId",
          "id",
          "revision",
          "title",
        ]);
        expect(item.title).toMatch(/^Goal /);
        seen.push(item.id);
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(expected);
  });
  it("binds cursor actor/workspace/view, expires at one hour and rejects tampering", async () => {
    await fixture(4);
    const cursor = (await data({ view: "calendar", pageSize: "1" })).nextCursor;
    expect(cursor).toBeTypeOf("string");
    const invalidQueries: Array<Record<string, string>> = [
      { cursor },
      { view: "calendar", cursor: `${cursor}x` },
      { view: "bad" },
      { pageSize: "0" },
      { pageSize: "101" },
    ];
    for (const query of invalidQueries)
      expect((await get(query)).status).toBe(422);
    expect(
      (await get({ view: "calendar", cursor }, otherWorkspaceId)).status,
    ).toBe(422);
    harness.actorId = "20000000-0000-4000-8000-000000000002";
    expect((await get({ view: "calendar", cursor })).status).toBe(422);
    harness.actorId = "20000000-0000-4000-8000-000000000001";
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3_600_001);
    expect((await get({ view: "calendar", cursor })).status).toBe(422);
  });
  it("filters noncurrent/archived/approved/foreign briefs and authorizes reads", async () => {
    const db = await fixture(4);
    await db.query(
      "UPDATE planning_campaigns SET state='approved' WHERE id=$1",
      [id(2)],
    );
    await db.query(
      "UPDATE planning_campaigns SET archived_at=now() WHERE id=$1",
      [id(3)],
    );
    await db.query(
      "UPDATE planning_campaigns SET review_brief_id=NULL WHERE id=$1",
      [id(4)],
    );
    expect(
      (await data({ view: "calendar" })).items.map(
        (item: { id: string }) => item.id,
      ),
    ).toEqual([id(1)]);
    expect((await get({}, otherWorkspaceId)).body.data.items).toEqual([]);
    harness.allowed = false;
    expect((await get()).status).toBe(403);
  });
});
