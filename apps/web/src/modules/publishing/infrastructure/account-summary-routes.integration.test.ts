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
    sessionId: fixture.clerkUserId ? "session-account-test" : null,
  }),
  currentUser: async () => null,
}));

import { GET as accountsRoute } from "@/app/api/publishing/workspaces/[workspaceId]/accounts/route";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const actorId = "00000000-0000-4000-8000-000000000002";
const accountId = "10000000-0000-4000-8000-000000000001";
const credentialId = "20000000-0000-4000-8000-000000000001";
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
  vi.stubEnv("APP_ORIGIN", "https://app.example.test");
  vi.stubEnv("TIKTOK_CLIENT_KEY", "synthetic-client-key");
  vi.stubEnv("TIKTOK_CLIENT_SECRET", "synthetic-client-secret");
  vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "account-test-key");
  vi.stubEnv(
    "PUBLISHING_KEYRING_KEYS",
    JSON.stringify({
      "account-test-key": Buffer.alloc(32, 23).toString("base64"),
    }),
  );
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
  await engine.exec(`
    INSERT INTO publishing_credential_vault(
      id,workspace_id,provider,purpose,subject_ref,key_id,sealed_payload,expires_at
    ) VALUES (
      '${credentialId}','${workspaceId}','tiktok','publishing','${accountId}',
      'account-test-key',decode(repeat('ab',29),'hex'),'2040-01-01T00:00:00Z'
    );
    INSERT INTO publishing_accounts(
      id,workspace_id,provider,provider_subject,display_name,handle,status,
      granted_scopes,mode_capabilities,credential_id
    ) VALUES (
      '${accountId}','${workspaceId}','tiktok','provider-subject','Studio','@studio','connected',
      ARRAY['video.publish'],jsonb_build_object(
        'tiktok_direct',true,'private_account_projection_sentinel','do-not-return'
      ),'${credentialId}'
    );
  `);
});

afterEach(async () => {
  fixture.db = undefined;
  fixture.clerkUserId = "clerk-owner";
  vi.unstubAllEnvs();
  await engine?.close();
  engine = undefined;
});

describe("bound Publishing account summaries", () => {
  it("returns only the public account summary fields and keeps ready capabilities", async () => {
    const response = await accountsRoute(
      new Request(
        `https://app.example.test/api/publishing/workspaces/${workspaceId}/accounts`,
      ),
    );

    expect(response.status).toBe(200);
    const data = (await responseData(response)).data as Array<
      Record<string, unknown>
    >;
    expect(data).toEqual([
      {
        id: accountId,
        provider: "tiktok",
        displayName: "Studio",
        handle: "@studio",
        status: "connected",
        grantedScopes: ["video.publish"],
        capabilities: [
          { mode: "tiktok_direct", available: true, reason: "ready" },
          {
            mode: "tiktok_inbox",
            available: false,
            reason: "unsupported",
          },
        ],
      },
    ]);
    expect(Object.keys(data[0] ?? {}).sort()).toEqual([
      "capabilities",
      "displayName",
      "grantedScopes",
      "handle",
      "id",
      "provider",
      "status",
    ]);
    expect(JSON.stringify(data)).not.toContain("do-not-return");
    expect(JSON.stringify(data)).not.toContain("account-test-key");
    expect(JSON.stringify(data)).not.toContain("credentialExpiresAt");
    expect(JSON.stringify(data)).not.toContain("credentialRevokedAt");
  });
});
