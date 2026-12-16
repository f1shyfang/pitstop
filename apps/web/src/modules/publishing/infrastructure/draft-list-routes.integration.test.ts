import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPublishingConnectionComponentColumns } from "@/modules/publishing/infrastructure/component-connection-columns.test-fixture";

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

import { PATCH as draftPatch } from "@/app/api/publishing/workspaces/[workspaceId]/drafts/[draftId]/route";
import {
  GET as draftsGet,
  POST as draftsPost,
} from "@/app/api/publishing/workspaces/[workspaceId]/drafts/route";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const actorId = "00000000-0000-4000-8000-000000000002";
const migrationPath = fileURLToPath(
  new URL("../../../../drizzle/0007_publishing.sql", import.meta.url),
);
const schedulingMigrationPath = fileURLToPath(
  new URL(
    "../../../../drizzle/0015_publishing_scheduling.sql",
    import.meta.url,
  ),
);
const authorMigrationPath = fileURLToPath(
  new URL(
    "../../../../drizzle/0016_publishing_review_authors.sql",
    import.meta.url,
  ),
);
let engine: PGlite | undefined;

async function data(response: Response): Promise<Record<string, unknown>> {
  const body = (await response.json()) as { data?: Record<string, unknown> };
  return body.data ?? {};
}

function mutationRequest(url: string, body: unknown) {
  return new Request(url, {
    method: "POST",
    headers: {
      origin: "https://app.example.test",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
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
  await engine.exec(await readFile(migrationPath, "utf8"));
  await applyPublishingConnectionComponentColumns(engine);
  await engine.exec(await readFile(schedulingMigrationPath, "utf8"));
  await engine.exec(await readFile(authorMigrationPath, "utf8"));
});

afterEach(async () => {
  fixture.db = undefined;
  fixture.clerkUserId = "clerk-owner";
  await engine?.close();
  engine = undefined;
});

describe("draft list route", () => {
  it("returns refreshed metadata after creation and editing through the bound routes", async () => {
    const created = await draftsPost(
      mutationRequest(
        `https://app.example.test/api/publishing/workspaces/${workspaceId}/drafts`,
        {
          requestKey: "30000000-0000-4000-8000-000000000001",
          caption: "Initial caption",
        },
      ),
    );
    expect(created.status).toBe(200);
    const createdData = await data(created);
    const draftId = createdData.id as string;

    const url = `https://app.example.test/api/publishing/workspaces/${workspaceId}/drafts`;
    const firstList = await draftsGet(new Request(url));
    expect(firstList.status).toBe(200);
    expect(firstList.headers.get("cache-control")).toContain("private");
    expect(firstList.headers.get("vary")).toContain("Cookie");
    const firstPage = (await data(firstList)) as {
      items: Array<Record<string, unknown>>;
      nextCursor: string | null;
    };
    expect(Object.keys(firstPage).sort()).toEqual(["items", "nextCursor"]);
    expect(firstPage.nextCursor).toBeNull();
    expect(firstPage.items).toEqual([
      {
        id: draftId,
        state: "draft",
        updatedAt: expect.stringMatching(
          /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/,
        ),
      },
    ]);

    const beforeEdit = firstPage.items[0]?.updatedAt as string;
    const edited = await draftPatch(
      new Request(`${url}/${draftId}`, {
        method: "PATCH",
        headers: {
          origin: "https://app.example.test",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          requestKey: "30000000-0000-4000-8000-000000000002",
          expectedRevision: 1,
          caption: "Updated caption",
        }),
      }),
    );
    expect(edited.status, await edited.clone().text()).toBe(200);

    const refreshed = await draftsGet(new Request(url));
    const refreshedPage = (await data(refreshed)) as {
      items: Array<Record<string, unknown>>;
    };
    expect(refreshedPage.items[0]).toMatchObject({
      id: draftId,
      state: "draft",
    });
    expect(refreshedPage.items[0]?.updatedAt).toMatch(
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/,
    );
    expect(refreshedPage.items[0]?.updatedAt).not.toBe(beforeEdit);
    const audit = await engine?.query<{ action: string }>(
      "SELECT action FROM identity_audit_events ORDER BY created_at",
    );
    expect(audit?.rows).toEqual([
      { action: "publishing.placement.changed" },
      { action: "publishing.placement.changed" },
    ]);
  });

  it("rejects malformed list queries with the generic Identity error envelope", async () => {
    const response = await draftsGet(
      new Request(
        `https://app.example.test/api/publishing/workspaces/${workspaceId}/drafts?limit=01`,
      ),
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toContain("private");
    const body = (await response.json()) as {
      error?: { code?: string; message?: string };
    };
    expect(body.error).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Draft list query is invalid.",
    });
  });
});
