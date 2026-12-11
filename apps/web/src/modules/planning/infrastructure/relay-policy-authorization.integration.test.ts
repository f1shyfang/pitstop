import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";

const fixture = vi.hoisted(() => ({
  database: undefined as AppDb | undefined,
  clerkUserId: "owner-policy",
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb: () => {
    if (!fixture.database) throw Error("owned_policy_database_required");
    return fixture.database;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: fixture.clerkUserId,
    sessionId: "controlled-policy-session",
  }),
  currentUser: async () => null,
}));

const origin = "https://policy.test.invalid";
const workspaceId = "10000000-0000-4000-8000-000000000041";
const ownerId = "20000000-0000-4000-8000-000000000041";
const memberId = "20000000-0000-4000-8000-000000000042";
const outsiderId = "20000000-0000-4000-8000-000000000043";
let engine: PGlite;
let routes: typeof import("@/app/api/planning/[...segments]/route");
beforeEach(async () => {
  vi.stubEnv("APP_ORIGIN", origin);
  engine = new PGlite();
  for (const migration of [
    "0000_create_users",
    "0001_sudden_salo",
    "0002_identity_foundation",
    "0005_planning",
  ])
    await engine.exec(
      await readFile(
        new URL(`../../../../drizzle/${migration}.sql`, import.meta.url),
        "utf8",
      ),
    );
  fixture.database = drizzle(engine, { schema }) as unknown as AppDb;
  for (const [id, subject] of [
    [ownerId, "owner-policy"],
    [memberId, "member-policy"],
    [outsiderId, "outsider-policy"],
  ])
    await engine.query(
      "INSERT INTO users(id,email,clerk_user_id) VALUES($1,$2,$3)",
      [id, `${subject}@test.invalid`, subject],
    );
  await engine.transaction(async (tx) => {
    await tx.query(
      "INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES($1,'Policy authorization',$2)",
      [workspaceId, ownerId],
    );
    for (const id of [ownerId, memberId])
      await tx.query(
        "INSERT INTO identity_memberships(workspace_id,user_id) VALUES($1,$2)",
        [workspaceId, id],
      );
  });
  fixture.clerkUserId = "owner-policy";
  routes = await import("@/app/api/planning/[...segments]/route");
}, 30000);
afterEach(async () => {
  fixture.database = undefined;
  if (engine) await engine.close();
  vi.unstubAllEnvs();
});
function request(method = "GET", body?: unknown, key = randomUUID()) {
  return new Request(
    `${origin}/api/planning/relay-policies${method === "PATCH" ? "/youtube" : ""}?workspaceId=${workspaceId}`,
    {
      method,
      headers:
        method === "PATCH"
          ? {
              "content-type": "application/json",
              origin,
              "sec-fetch-site": "same-origin",
              "Idempotency-Key": key,
            }
          : {},
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
  );
}
async function proof() {
  const result: Record<string, unknown> = {};
  for (const table of [
    "planning_relay_policies",
    "planning_idempotency",
    "identity_audit_events",
  ])
    result[table] = (
      await engine.query(
        `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb) AS value FROM ${table} t WHERE workspace_id=$1`,
        [workspaceId],
      )
    ).rows[0];
  return result;
}
describe("mounted owner-only Guido policy authorization", () => {
  it("keeps a member's disabled-policy edit forbidden after an actual owner save", async () => {
    const created = await routes.PATCH(
      request("PATCH", { expectedVersion: 0, enabled: false, dailyLimit: 2 }),
    );
    expect(created.status, await created.clone().text()).toBe(200);
    const before = await proof();
    fixture.clerkUserId = "member-policy";
    const read = await routes.GET(request());
    expect(read.status, await read.clone().text()).toBe(200);
    const denied = await routes.PATCH(
      request("PATCH", { expectedVersion: 1, enabled: false, dailyLimit: 4 }),
    );
    const after = await proof();
    console.info(
      "ACTUAL_MOUNTED_MEMBER_POLICY_EDIT",
      JSON.stringify({
        status: denied.status,
        body: await denied.clone().json(),
        before,
        after,
      }),
    );
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
    expect(after).toEqual(before);
  });
  it("keeps exact owner policy replay free of duplicate effects", async () => {
    const key = randomUUID();
    const body = { expectedVersion: 0, enabled: false, dailyLimit: 2 };
    const first = await routes.PATCH(request("PATCH", body, key));
    expect(first.status, await first.clone().text()).toBe(200);
    const expected = (await first.json()).data;
    const saved = await proof();
    const replay = await routes.PATCH(request("PATCH", body, key));
    expect(replay.status, await replay.clone().text()).toBe(200);
    expect((await replay.json()).data).toEqual(expected);
    const afterReplay = await proof();
    console.info(
      "ACTUAL_OWNER_POLICY_REPLAY",
      JSON.stringify({ saved, afterReplay }),
    );
    expect(afterReplay).toEqual(saved);
  });

  it("keeps owner enable unavailable and member or outsider changes denied without persisted effects", async () => {
    const create = await routes.PATCH(
      request("PATCH", { expectedVersion: 0, enabled: false, dailyLimit: 2 }),
    );
    expect(create.status, await create.clone().text()).toBe(200);
    const saved = await proof();
    const enable = await routes.PATCH(
      request("PATCH", { expectedVersion: 1, enabled: true, dailyLimit: 3 }),
    );
    expect(enable.status, await enable.clone().text()).toBe(503);
    expect(await enable.json()).toMatchObject({
      error: { code: "PROVIDER_UNAVAILABLE" },
    });
    expect(await proof()).toEqual(saved);
    fixture.clerkUserId = "member-policy";
    const memberEnable = await routes.PATCH(
      request("PATCH", { expectedVersion: 1, enabled: true, dailyLimit: 3 }),
    );
    expect(memberEnable.status, await memberEnable.clone().text()).toBe(403);
    expect(await proof()).toEqual(saved);
    fixture.clerkUserId = "outsider-policy";
    const read = await routes.GET(request());
    expect(read.status, await read.clone().text()).toBe(404);
    const denied = await routes.PATCH(
      request("PATCH", { expectedVersion: 1, enabled: false, dailyLimit: 3 }),
    );
    expect(denied.status, await denied.clone().text()).toBe(404);
    expect(await proof()).toEqual(saved);
    expect(
      (
        await engine.query(
          "SELECT id FROM planning_requests WHERE workspace_id=$1",
          [workspaceId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await engine.query(
          "SELECT id FROM planning_billing_settlement_outbox WHERE workspace_id=$1",
          [workspaceId],
        )
      ).rows,
    ).toHaveLength(0);
  });
  it("rolls back owner stale CAS and changed-intent receipt reuse without changing persisted originals", async () => {
    const key = randomUUID();
    const body = { expectedVersion: 0, enabled: false, dailyLimit: 2 };
    const first = await routes.PATCH(request("PATCH", body, key));
    expect(first.status, await first.clone().text()).toBe(200);
    const saved = await proof();
    const stale = await routes.PATCH(
      request("PATCH", { ...body, dailyLimit: 3 }),
    );
    expect(stale.status, await stale.clone().text()).toBe(409);
    expect(await proof()).toEqual(saved);
    const reused = await routes.PATCH(
      request("PATCH", { ...body, dailyLimit: 3 }, key),
    );
    expect(reused.status, await reused.clone().text()).toBe(409);
    expect(await proof()).toEqual(saved);
  });

  it("denies a former owner's exact receipt replay after actual ownership transfer", async () => {
    const key = randomUUID();
    const body = { expectedVersion: 0, enabled: false, dailyLimit: 2 };
    const first = await routes.PATCH(request("PATCH", body, key));
    expect(first.status, await first.clone().text()).toBe(200);
    await engine.query(
      "UPDATE identity_workspaces SET owner_user_id=$2 WHERE id=$1",
      [workspaceId, memberId],
    );
    const saved = await proof();
    const read = await routes.GET(request());
    expect(read.status, await read.clone().text()).toBe(200);
    const replay = await routes.PATCH(request("PATCH", body, key));
    expect(replay.status, await replay.clone().text()).toBe(403);
    expect(await proof()).toEqual(saved);
    fixture.clerkUserId = "member-policy";
    const next = await routes.PATCH(
      request("PATCH", { expectedVersion: 1, enabled: false, dailyLimit: 3 }),
    );
    expect(next.status, await next.clone().text()).toBe(200);
    expect((await next.json()).data).toMatchObject({
      enabled: false,
      dailyLimit: 3,
      version: 2,
    });
  });
});
