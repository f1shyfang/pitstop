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

import { GET as accountsRoute } from "@/app/api/publishing/workspaces/[workspaceId]/accounts/route";
import {
  GET as draftsGet,
  POST as draftsPost,
} from "@/app/api/publishing/workspaces/[workspaceId]/drafts/route";
import { PUT as policyPut } from "@/app/api/publishing/workspaces/[workspaceId]/policies/route";
import { requireActor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import {
  createCredentialVault,
  type ScopedCredentialVault,
} from "./credential-vault";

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
  await applyPublishingConnectionComponentColumns(engine);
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
    expect((await responseData(accountsResponse)).data).toEqual({
      items: [],
      nextCursor: null,
    });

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
    expect((await responseData(listing)).data).toMatchObject({
      items: [{ state: "draft" }],
      nextCursor: null,
    });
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

  it("binds reusable credential access to the actual authorized workspace transaction", async () => {
    const actor = await requireActor();
    const credentialVault = createCredentialVault(
      {
        getKey: async (id) =>
          id === "vault-test-key" ? new Uint8Array(32).fill(8) : null,
      },
      { activeKeyId: "vault-test-key" },
    );
    const payload = {
      accessToken: "opaque-access-secret",
      refreshToken: null,
      scopes: ["ads_read"],
      expiresAt: null,
    };
    const stored = await credentialVault.withWorkspace(
      actor,
      workspaceId,
      "member",
      async ({ vault }) =>
        vault.store(
          {
            provider: "meta_ads",
            purpose: "advertising",
            subjectRef: "ad-account:opaque-1",
          },
          payload,
        ),
    );
    const read = await credentialVault.withWorkspace(
      actor,
      workspaceId,
      "member",
      async ({ vault }) => ({
        found: await vault.load(
          {
            provider: "meta_ads",
            purpose: "advertising",
            subjectRef: "ad-account:opaque-1",
          },
          stored.credentialRef,
        ),
        wrongPurpose: await vault.load(
          {
            provider: "meta_ads",
            purpose: "publishing",
            subjectRef: "ad-account:opaque-1",
          },
          stored.credentialRef,
        ),
      }),
    );
    expect(read.found?.payload).toEqual(payload);
    expect(read.wrongPurpose).toBeNull();
    let escapedVault: ScopedCredentialVault | undefined;
    await credentialVault.withWorkspace(
      actor,
      workspaceId,
      "member",
      async ({ vault }) => {
        escapedVault = vault;
      },
    );
    await expect(
      escapedVault!.load(
        {
          provider: "meta_ads",
          purpose: "advertising",
          subjectRef: "ad-account:opaque-1",
        },
        stored.credentialRef,
      ),
    ).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    await expect(
      credentialVault.withWorkspace(
        actor,
        otherWorkspaceId,
        "member",
        async ({ vault }) =>
          vault.load(
            {
              provider: "meta_ads",
              purpose: "advertising",
              subjectRef: "ad-account:opaque-1",
            },
            stored.credentialRef,
          ),
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const actions = await engine?.query<{
      action: string;
      metadata: { purpose: string; operation: string };
    }>(
      "SELECT action,metadata FROM identity_audit_events WHERE target_type='credential'",
    );
    expect(actions?.rows).toEqual([
      {
        action: "publishing.credential.accessed",
        metadata: { purpose: "advertising", operation: "store" },
      },
      {
        action: "publishing.credential.accessed",
        metadata: { purpose: "advertising", operation: "read" },
      },
    ]);
  });

  it("binds credential vault methods to the caller's existing AppTx and rolls back together", async () => {
    const actor = await requireActor();
    const credentialVault = createCredentialVault(
      { getKey: async () => new Uint8Array(32).fill(7) },
      { activeKeyId: "same-tx-key" },
    );
    const db = fixture.db as AppDb;
    await expect(
      db.transaction(async (tx) =>
        credentialVault.withAuthorizedTransaction(
          tx,
          actor,
          workspaceId,
          "member",
          async ({ vault }) => {
            await vault.store(
              {
                provider: "meta_ads",
                purpose: "advertising",
                subjectRef: "ad-account:same-tx",
              },
              {
                accessToken: "secret",
                refreshToken: null,
                scopes: [],
                expiresAt: null,
              },
            );
            throw new Error("rollback consumer transaction");
          },
        ),
      ),
    ).rejects.toThrow("rollback consumer transaction");
    const counts = await engine?.query<{ credentials: number; audits: number }>(
      `SELECT
         (SELECT count(*)::int FROM publishing_credential_vault WHERE subject_ref='ad-account:same-tx') AS credentials,
         (SELECT count(*)::int FROM identity_audit_events WHERE target_id IN (SELECT id::text FROM publishing_credential_vault WHERE subject_ref='ad-account:same-tx')) AS audits`,
    );
    expect(counts?.rows).toEqual([{ credentials: 0, audits: 0 }]);
  });

  it("drains unawaited vault work before commit and rolls back when it fails", async () => {
    const actor = await requireActor();
    const binding = {
      provider: "meta_ads",
      purpose: "advertising" as const,
      subjectRef: "ad-account:deferred",
    };
    const payload = {
      accessToken: "deferred-token",
      refreshToken: null,
      scopes: ["ads_read"],
      expiresAt: null,
    };
    let releaseKey!: (value: Uint8Array) => void;
    let started!: () => void;
    const keyStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const deferredKey = new Promise<Uint8Array>((resolve) => {
      releaseKey = resolve;
    });
    const deferredVault = createCredentialVault(
      {
        getKey: async () => {
          started();
          return deferredKey;
        },
      },
      { activeKeyId: "deferred-key" },
    );
    let transactionSettled = false;
    const pendingTransaction = deferredVault.withWorkspace(
      actor,
      workspaceId,
      "member",
      async ({ vault }) => {
        void vault.store(binding, payload);
      },
    );
    void pendingTransaction.finally(() => {
      transactionSettled = true;
    });
    await keyStarted;
    await Promise.resolve();
    expect(transactionSettled).toBe(false);
    releaseKey(new Uint8Array(32).fill(9));
    await pendingTransaction;
    const storedRows = await engine?.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM publishing_credential_vault WHERE subject_ref='ad-account:deferred'",
    );
    expect(storedRows?.rows[0]?.count).toBe(1);

    let releaseFailure!: (error: Error) => void;
    let failureStarted!: () => void;
    const failureBegan = new Promise<void>((resolve) => {
      failureStarted = resolve;
    });
    const failingKey = new Promise<Uint8Array>((_resolve, reject) => {
      releaseFailure = reject;
    });
    const failingVault = createCredentialVault(
      {
        getKey: async () => {
          failureStarted();
          return failingKey;
        },
      },
      { activeKeyId: "deferred-key" },
    );
    const rejectedTransaction = failingVault.withWorkspace(
      actor,
      workspaceId,
      "member",
      async ({ vault }) => {
        void vault.store(
          { ...binding, subjectRef: "ad-account:rollback" },
          payload,
        );
      },
    );
    await failureBegan;
    releaseFailure(new Error("secret sentinel must not escape"));
    await expect(rejectedTransaction).rejects.toMatchObject({
      code: "CREDENTIAL_KEY_UNAVAILABLE",
    });
    const rollbackRows = await engine?.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM publishing_credential_vault WHERE subject_ref='ad-account:rollback'",
    );
    expect(rollbackRows?.rows[0]?.count).toBe(0);

    let releaseEarlyFailure!: (error: Error) => void;
    let earlyFailureStarted!: () => void;
    const earlyStarted = new Promise<void>((resolve) => {
      earlyFailureStarted = resolve;
    });
    const earlyFailure = new Promise<Uint8Array>((_resolve, reject) => {
      releaseEarlyFailure = reject;
    });
    let keyRequests = 0;
    const earlyFailingVault = createCredentialVault(
      {
        getKey: async () => {
          keyRequests += 1;
          if (keyRequests === 1) {
            earlyFailureStarted();
            return earlyFailure;
          }
          return new Uint8Array(32).fill(6);
        },
      },
      { activeKeyId: "deferred-key" },
    );
    const earlyFailureTransaction = earlyFailingVault.withWorkspace(
      actor,
      workspaceId,
      "member",
      async ({ vault }) => {
        void vault
          .store(
            { ...binding, subjectRef: "ad-account:early-failure" },
            payload,
          )
          .catch(() => undefined);
        await earlyStarted;
        await vault.store(
          { ...binding, subjectRef: "ad-account:sibling-write" },
          payload,
        );
        releaseEarlyFailure(new Error("early key failure"));
        await Promise.resolve();
      },
    );
    await expect(earlyFailureTransaction).rejects.toMatchObject({
      code: "CREDENTIAL_KEY_UNAVAILABLE",
    });
    const siblingRows = await engine?.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM publishing_credential_vault WHERE subject_ref='ad-account:sibling-write'",
    );
    expect(siblingRows?.rows[0]?.count).toBe(0);

    await expect(
      earlyFailingVault.withWorkspace(actor, workspaceId, "member", () => {
        throw undefined;
      }),
    ).rejects.toBeUndefined();
  });
});
