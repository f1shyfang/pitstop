import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  db: undefined as unknown,
  clerkUserId: "clerk-owner",
}));
vi.mock("@/lib/db", () => ({ getDb: () => fixture.db }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: fixture.clerkUserId,
    sessionId: "session-test",
  }),
  currentUser: async () => null,
}));

import { GET as accountsRoute } from "@/app/api/publishing/workspaces/[workspaceId]/accounts/route";
import {
  GET as draftsGet,
  POST as draftsPost,
} from "@/app/api/publishing/workspaces/[workspaceId]/drafts/route";
import { PUT as policyPut } from "@/app/api/publishing/workspaces/[workspaceId]/policies/route";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const otherWorkspaceId = "00000000-0000-4000-8000-000000000099";
const actorId = "00000000-0000-4000-8000-000000000002";
const memberId = "00000000-0000-4000-8000-000000000003";
const migrationPath = fileURLToPath(
  new URL("../../../../drizzle/0007_publishing.sql", import.meta.url),
);
let engine: PGlite | undefined;

async function responseData(response: Response) {
  return (await response.json()) as {
    data?: unknown;
    error?: { code: string };
  };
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
    INSERT INTO users VALUES ('${memberId}','clerk-member');
    INSERT INTO identity_workspaces VALUES ('${workspaceId}','${actorId}');
    INSERT INTO identity_memberships(workspace_id,user_id) VALUES ('${workspaceId}','${actorId}');
    INSERT INTO identity_memberships(workspace_id,user_id) VALUES ('${workspaceId}','${memberId}');
    INSERT INTO identity_workspaces VALUES ('${otherWorkspaceId}','${actorId}');
  `);
  await engine.exec(await readFile(migrationPath, "utf8"));
});

afterEach(async () => {
  fixture.db = undefined;
  fixture.clerkUserId = "clerk-owner";
  await engine?.close();
  engine = undefined;
});

describe("bound Publishing routes through real Identity helpers and Drizzle AppTx", () => {
  it("reads persisted accounts and drafts with provider configuration absent", async () => {
    delete process.env.TIKTOK_CLIENT_KEY;
    delete process.env.TIKTOK_CLIENT_SECRET;
    const accountsResponse = await accountsRoute(
      new Request(
        `https://app.example.test/api/publishing/workspaces/${workspaceId}/accounts`,
      ),
    );
    expect(accountsResponse.status).toBe(200);
    expect((await responseData(accountsResponse)).data).toEqual([]);

    const draftRequest = new Request(
      `https://app.example.test/api/publishing/workspaces/${workspaceId}/drafts`,
      {
        method: "POST",
        headers: {
          origin: "https://app.example.test",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          requestKey: "30000000-0000-4000-8000-000000000001",
          caption: "Unscheduled draft",
        }),
      },
    );
    const created = await draftsPost(draftRequest);
    expect(created.status).toBe(200);
    expect((await responseData(created)).data).toMatchObject({
      state: "draft",
      revision: 1,
    });
    const listing = await draftsGet(
      new Request(
        `https://app.example.test/api/publishing/workspaces/${workspaceId}/drafts`,
      ),
    );
    expect(listing.status).toBe(200);
    expect((await responseData(listing)).data).toHaveLength(1);
    const audit = await engine?.query<{ action: string }>(
      "SELECT action FROM identity_audit_events",
    );
    expect(audit?.rows).toEqual([{ action: "publishing.placement.changed" }]);
  });

  it("enforces owner-only policy writes with the actual Identity role check", async () => {
    await engine?.exec(`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name)
      VALUES ('10000000-0000-4000-8000-000000000001','${workspaceId}','tiktok','tiktok-subject','Studio')`);
    const request = () =>
      new Request(
        `https://app.example.test/api/publishing/workspaces/${workspaceId}/policies`,
        {
          method: "PUT",
          headers: {
            origin: "https://app.example.test",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            accountId: "10000000-0000-4000-8000-000000000001",
            mode: "tiktok_direct",
            automationEnabled: true,
            dailyLimit: 10,
            timeZone: "Australia/Sydney",
          }),
        },
      );
    const ownerResponse = await policyPut(request());
    expect(ownerResponse.status).toBe(200);
    fixture.clerkUserId = "clerk-member";
    const memberResponse = await policyPut(request());
    expect(memberResponse.status).toBe(403);
    const row = await engine?.query<{ daily_limit: number }>(
      "SELECT daily_limit FROM publishing_policies",
    );
    expect(row?.rows).toEqual([{ daily_limit: 10 }]);
  });

  it("keeps membership isolation in the actual route binding", async () => {
    const response = await accountsRoute(
      new Request(
        `https://app.example.test/api/publishing/workspaces/${otherWorkspaceId}/accounts`,
      ),
    );
    expect(response.status).toBe(404);
    expect((await responseData(response)).error?.code).toBe("NOT_FOUND");
  });
});
