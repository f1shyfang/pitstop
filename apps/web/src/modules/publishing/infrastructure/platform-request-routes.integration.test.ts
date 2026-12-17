import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupPgliteTestPool } from "@/test/pglite-pool";

const pool = setupPgliteTestPool();
const fixture = vi.hoisted(() => ({
  db: undefined as unknown,
  clerk: "member" as string | null,
}));
vi.mock("@/lib/db", () => ({ getDb: () => fixture.db }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: fixture.clerk,
    sessionId: fixture.clerk ? "request-session" : null,
  }),
  currentUser: async () => null,
}));

import * as route from "@/app/api/publishing/workspaces/[workspaceId]/requests/route";

const origin = "https://app.example.test";
const workspaceId = randomUUID(),
  second = randomUUID(),
  owner = randomUUID(),
  member = randomUUID();
const cmd = {
  commandKey: randomUUID(),
  platform: "other",
  otherName: "  Example Channel  ",
  details: "  A private description 📝  ",
};
let db: PGlite;
function url(wid = workspaceId) {
  return origin + "/api/publishing/workspaces/" + wid + "/requests";
}
function post(body: unknown = cmd, wid = workspaceId, from = origin) {
  return route.POST(
    new Request(url(wid), {
      method: "POST",
      headers: {
        origin: from,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }),
  );
}
function list(wid = workspaceId, query = "") {
  return route.GET(new Request(url(wid) + query));
}
async function counts() {
  return (
    await db.query(
      "select (select count(*)::int from publishing_platform_requests) as requests,(select count(*)::int from publishing_commands) as receipts,(select count(*)::int from identity_audit_events) as audits,(select count(*)::int from publishing_accounts) as accounts",
    )
  ).rows[0];
}
beforeEach(async () => {
  db = await pool.acquire();
  fixture.db = drizzle(db);
  fixture.clerk = "member";
  vi.stubEnv("APP_ORIGIN", origin);
  await db.exec(
    [
      "CREATE TABLE users(id uuid PRIMARY KEY,clerk_user_id text UNIQUE)",
      "CREATE TABLE identity_workspaces(id uuid PRIMARY KEY,owner_user_id uuid NOT NULL)",
      "CREATE TABLE identity_memberships(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,user_id uuid NOT NULL,UNIQUE(workspace_id,user_id))",
      "CREATE TABLE identity_audit_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,actor_user_id uuid,actor_kind text NOT NULL,action text NOT NULL,target_type text NOT NULL,target_id text NOT NULL,metadata jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now())",
    ].join(";"),
  );
  await db.query("INSERT INTO users VALUES ($1,'member'),($2,'owner')", [
    member,
    owner,
  ]);
  await db.query("INSERT INTO identity_workspaces VALUES ($1,$3),($2,$3)", [
    workspaceId,
    second,
    owner,
  ]);
  await db.query(
    "INSERT INTO identity_memberships(workspace_id,user_id) VALUES($1,$2),($1,$3),($4,$3)",
    [workspaceId, member, owner, second],
  );
  await db.exec(
    await readFile(
      new URL("../../../../drizzle/0007_publishing.sql", import.meta.url),
      "utf8",
    ),
  );
});
afterEach(() => {
  fixture.db = undefined;
  vi.unstubAllEnvs();
});
describe("current member platform requests", () => {
  it("recovers a lost response with a single request and audit, bound to exact normalized input", async () => {
    const first = await post();
    expect(first.status).toBe(200);
    const { data } = await first.json();
    expect(data).toEqual({
      saved: true,
      sent: false,
      id: expect.stringMatching(/^[a-f0-9-]{36}$/),
      commandKey: cmd.commandKey,
    });
    const again = await post({
      ...cmd,
      commandKey: cmd.commandKey.toUpperCase(),
      details: cmd.details.trim(),
      otherName: cmd.otherName.trim(),
    });
    expect(again.status).toBe(200);
    expect((await again.json()).data).toEqual(data);
    for (const changed of [
      { details: "different" },
      { otherName: "Another" },
      { platform: "youtube", otherName: undefined },
    ])
      expect((await post({ ...cmd, ...changed })).status).toBe(409);
    expect(await counts()).toEqual({
      requests: 1,
      receipts: 1,
      audits: 1,
      accounts: 0,
    });
    expect(
      (
        await db.query(
          "select id,workspace_id,requested_by,platform,details from publishing_platform_requests",
        )
      ).rows,
    ).toEqual([
      {
        id: data.id,
        workspace_id: workspaceId,
        requested_by: member,
        platform: "other",
        details: cmd.details.trim(),
      },
    ]);
    const audit = (
      await db.query(
        "select actor_user_id,target_id,action,metadata from identity_audit_events",
      )
    ).rows;
    expect(audit).toEqual([
      {
        actor_user_id: member,
        target_id: data.id,
        action: "publishing.platform.requested",
        metadata: { platform: "other" },
      },
    ]);
    const receipt = JSON.stringify(
      (await db.query("select response from publishing_commands")).rows,
    );
    expect(receipt).toContain(cmd.otherName.trim());
    expect(receipt).not.toContain("private description");
  });
  it("keeps legacy saves and shows five recent author-only summaries without free text or keys", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      const response = await post({
        platform: "other",
        details: "Legacy content " + i,
      });
      expect(response.status).toBe(200);
      const data = (await response.json()).data;
      expect(data).toEqual({ saved: true, id: expect.any(String) });
      ids.unshift(data.id);
      await db.query(
        "update publishing_platform_requests set created_at='2026-12-01T00:00:00Z'::timestamptz+$1::int*interval '1 millisecond' where id=$2",
        [i, data.id],
      );
    }
    fixture.clerk = "owner";
    expect(
      (await post({ platform: "tiktok", details: "owner only" })).status,
    ).toBe(200);
    fixture.clerk = "member";
    const response = await list();
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      items: ids.slice(0, 5).map((id, i) => ({
        id,
        createdAt: new Date(
          Date.UTC(2026, 11, 1, 0, 0, 0, 6 - i),
        ).toISOString(),
        platform: "other",
        sent: false,
      })),
    });
    expect((await list(workspaceId, "?actorId=" + owner)).status).toBe(400);
    expect(await counts()).toEqual({
      requests: 8,
      receipts: 0,
      audits: 8,
      accounts: 0,
    });
  });
  it("checks current membership on replay and limits reads to the same actor in this workspace", async () => {
    expect((await post()).status).toBe(200);
    expect((await post(cmd, second)).status).toBe(404);
    expect((await list(second)).status).toBe(404);
    fixture.clerk = "owner";
    expect((await post()).status).toBe(409);
    expect((await (await list()).json()).data).toEqual({ items: [] });
    expect((await post(cmd, second)).status).toBe(200);
    expect((await (await list()).json()).data).toEqual({ items: [] });
    fixture.clerk = "member";
    await db.query("DELETE FROM identity_memberships WHERE user_id=$1", [
      member,
    ]);
    expect((await post()).status).toBe(404);
    expect((await list()).status).toBe(404);
    fixture.clerk = null;
    expect((await post()).status).toBe(401);
    expect((await list()).status).toBe(401);
    expect(await counts()).toEqual({
      requests: 2,
      receipts: 2,
      audits: 2,
      accounts: 0,
    });
  });
  it("rejects invalid text, unsupported fields and cross-origin submissions without an effect", async () => {
    expect(
      (await post(cmd, workspaceId, "https://other.example.test")).status,
    ).toBe(403);
    for (const input of [
      { commandKey: "invalid" },
      { commandKey: undefined },
      { otherName: undefined },
      { otherName: " " },
      { otherName: "a".repeat(101) },
      { otherName: "bad\nline" },
      { otherName: "\ud800" },
      { platform: "linkedin" },
      { platform: "not-supported", otherName: undefined },
      { details: " " },
      { details: "x".repeat(1001) },
      { details: "bad\x00text" },
      { details: "bad\u0088text" },
      { details: "a\ud800b" },
      { details: "not stored", sent: true },
    ])
      expect((await post({ ...cmd, ...input })).status).toBe(400);
    expect(await counts()).toEqual({
      requests: 0,
      receipts: 0,
      audits: 0,
      accounts: 0,
    });
    expect(
      (
        await post({
          ...cmd,
          otherName: "x".repeat(100),
          details: "a\tb\r\n" + "x".repeat(995),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await post({
          commandKey: randomUUID(),
          platform: "instagram",
          details: "Text",
        })
      ).status,
    ).toBe(200);
  });
  it("rolls back request and receipt together if the audit cannot be recorded", async () => {
    await db.exec(
      "alter table identity_audit_events add constraint audit_refused check (action <> 'publishing.platform.requested')",
    );
    expect((await post()).status).toBe(500);
    expect(await counts()).toEqual({
      requests: 0,
      receipts: 0,
      audits: 0,
      accounts: 0,
    });
    await db.exec(
      "alter table identity_audit_events drop constraint audit_refused",
    );
    expect((await post()).status).toBe(200);
    expect(await counts()).toEqual({
      requests: 1,
      receipts: 1,
      audits: 1,
      accounts: 0,
    });
  });
  it("denies broken proof and refuses receipt-shaped values from another command", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    const { data } = await res.json();
    await db.query(
      "UPDATE publishing_commands SET response=response||jsonb_build_object('sent',true)",
    );
    expect((await post()).status).toBe(409);
    await db.query(
      "UPDATE publishing_commands SET response=response||jsonb_build_object('sent',false)",
    );
    await db.query(
      "UPDATE publishing_platform_requests SET details='changed' WHERE id=$1",
      [data.id],
    );
    expect((await post()).status).toBe(409);
    expect(await counts()).toEqual({
      requests: 1,
      receipts: 1,
      audits: 1,
      accounts: 0,
    });
  });
});
