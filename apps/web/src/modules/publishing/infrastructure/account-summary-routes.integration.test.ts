import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { applyPublishingConnectionComponentColumns } from "@/modules/publishing/infrastructure/component-connection-columns.test-fixture";
import {
  listPlanningOrganicAccountsInTransaction,
  projectAccountCapabilities,
} from "../composition";
import { PublishingRepository } from "./repository";
import {
  createDurableCredentialVault,
  publishingKeyringFromEnvironment,
} from "./secrets";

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
const otherWorkspaceId = "00000000-0000-4000-8000-000000000099";
const actorId = "00000000-0000-4000-8000-000000000002";
const memberId = "00000000-0000-4000-8000-000000000003";
const accountId = "10000000-0000-4000-8000-000000000001";
const credentialId = "20000000-0000-4000-8000-000000000001";
const migrationPath = fileURLToPath(
  new URL("../../../../drizzle/0007_publishing.sql", import.meta.url),
);
let engine: PGlite | undefined;

function database(): PGlite {
  if (!engine) throw new Error("Test database is not initialized.");
  return engine;
}

async function responseData(response: Response) {
  return (await response.json()) as {
    data?: unknown;
    error?: { code: string };
  };
}

function accountsRequest(targetWorkspaceId = workspaceId) {
  return new Request(
    `https://app.example.test/api/publishing/workspaces/${targetWorkspaceId}/accounts`,
  );
}

async function listedAccounts() {
  const response = await accountsRoute(accountsRequest());
  expect(response.status).toBe(200);
  return (
    (await responseData(response)).data as {
      items: Array<{
        id: string;
        status: string;
        capabilities: Array<{
          mode: string;
          available: boolean;
          reason: string;
        }>;
      }>;
    }
  ).items;
}

async function durableSnapshot() {
  const result = await database().query(
    `SELECT
       (SELECT count(*)::integer FROM identity_audit_events) AS audits,
       (SELECT count(*)::integer FROM publishing_accounts) AS accounts,
       (SELECT count(*)::integer FROM publishing_credential_vault) AS credentials,
       (SELECT updated_at::text FROM publishing_accounts WHERE id=$1) AS account_updated_at,
       (SELECT updated_at::text FROM publishing_credential_vault WHERE id=$2) AS credential_updated_at`,
    [accountId, credentialId],
  );
  return result.rows;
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
  vi.unstubAllEnvs();
  await engine?.close();
  engine = undefined;
});

describe("bound Publishing account summaries", () => {
  it("keeps a genuinely encrypted current account ready while its historical vault key is retained", async () => {
    const providerEffect = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(
        new Error("Provider I/O is forbidden in account summary proof"),
      );
    try {
      const actor = await requireActor();
      const binding = {
        workspaceId,
        provider: "tiktok",
        purpose: "publishing" as const,
        subjectRef: accountId,
      };
      const payload = {
        accessToken: "controlled-private-access",
        refreshToken: "controlled-private-refresh",
        scopes: ["video.publish"],
        expiresAt: "2040-01-01T00:00:00.000Z",
      };
      const keyring = () => {
        const configured = publishingKeyringFromEnvironment();
        if (!configured) throw new Error("Controlled keyring is invalid");
        return configured;
      };
      const stored = await withWorkspaceMutation(
        actor,
        workspaceId,
        "owner",
        (tx, context) =>
          createDurableCredentialVault(keyring()).store(tx, binding, payload, {
            actorKind: "user",
            actorUserId: context.actor.userId,
          }),
      );
      await database().query(
        `INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status,granted_scopes,mode_capabilities,credential_id)
         VALUES($1,$2,'tiktok','retained-key-subject','Retained key account','connected',ARRAY['video.publish'],'{"tiktok_direct":true}'::jsonb,$3)`,
        [accountId, workspaceId, stored.credentialRef],
      );
      const durable = async () =>
        (
          await database().query<{
            id: string;
            account_revision: string;
            credential_id: string;
            key_id: string;
            credential_revision: number;
            sealed_payload: Uint8Array;
          }>(
            `SELECT a.id,a.revision::text AS account_revision,v.id AS credential_id,v.key_id,v.revision AS credential_revision,v.sealed_payload
         FROM publishing_accounts a JOIN publishing_credential_vault v ON v.workspace_id=a.workspace_id AND v.id=a.credential_id
         WHERE a.workspace_id=$1 AND a.id=$2`,
            [workspaceId, accountId],
          )
        ).rows;
      const original = await durable();
      const planning = () =>
        withWorkspaceMutation(actor, workspaceId, "owner", (tx) =>
          listPlanningOrganicAccountsInTransaction(tx, actor, workspaceId),
        );
      const originalPlanning = await planning();
      expect(
        Buffer.from(original[0].sealed_payload).includes(
          Buffer.from(payload.accessToken),
        ),
      ).toBe(false);
      expect((await listedAccounts())[0].capabilities[0]).toMatchObject({
        mode: "tiktok_direct",
        available: true,
        reason: "ready",
      });

      const retained = JSON.stringify({
        "account-test-key": Buffer.alloc(32, 23).toString("base64"),
        "next-account-key": Buffer.alloc(32, 42).toString("base64"),
      });
      vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "next-account-key");
      vi.stubEnv("PUBLISHING_KEYRING_KEYS", retained);
      const loadOriginal = () =>
        withWorkspaceMutation(actor, workspaceId, "owner", (tx, context) =>
          createDurableCredentialVault(keyring()).load(
            tx,
            binding,
            stored.credentialRef,
            { actorKind: "user", actorUserId: context.actor.userId },
          ),
        );
      await expect(loadOriginal()).resolves.toMatchObject({
        payload,
        revision: 1,
        keyId: "account-test-key",
      });
      const beforeRead = await durableSnapshot();
      const listed = await listedAccounts();
      expect(listed[0].capabilities[0]).toMatchObject({
        mode: "tiktok_direct",
        available: true,
        reason: "ready",
      });
      expect(await durable()).toEqual(original);
      expect(await durableSnapshot()).toEqual(beforeRead);
      expect(await planning()).toEqual(originalPlanning);
      expect(originalPlanning.items[0]).toMatchObject({
        id: accountId,
        connected: true,
        usable: true,
      });
      const schedulingCapabilities = await withWorkspaceMutation(
        actor,
        workspaceId,
        "owner",
        async (tx, context) => {
          const [row] = await new PublishingRepository(
            tx,
            context.workspaceId,
          ).listAccounts();
          return projectAccountCapabilities(row);
        },
      );
      expect(schedulingCapabilities[0]).toMatchObject({
        mode: "tiktok_direct",
        available: true,
        reason: "ready",
      });
      expect(JSON.stringify(listed)).not.toMatch(
        /controlled-private|account-test-key|next-account-key|sealed_payload/,
      );

      vi.stubEnv(
        "PUBLISHING_KEYRING_KEYS",
        JSON.stringify({
          "next-account-key": Buffer.alloc(32, 42).toString("base64"),
        }),
      );
      expect((await listedAccounts())[0].capabilities[0]).toMatchObject({
        available: false,
        reason: "reconnect_required",
      });
      const missingKeyPlanning = await planning();
      expect(missingKeyPlanning.items[0]).toMatchObject({
        id: accountId,
        connected: true,
        usable: false,
      });
      expect(missingKeyPlanning.items[0].version).not.toBe(
        originalPlanning.items[0].version,
      );
      await expect(loadOriginal()).rejects.toMatchObject({
        code: "CREDENTIAL_KEY_UNAVAILABLE",
      });
      for (const invalid of [
        "{invalid-keyring",
        JSON.stringify({
          "account-test-key": Buffer.alloc(32, 23).toString("base64"),
        }),
        JSON.stringify({
          "account-test-key": "invalid-key-bytes",
          "next-account-key": Buffer.alloc(32, 42).toString("base64"),
        }),
      ]) {
        vi.stubEnv("PUBLISHING_KEYRING_KEYS", invalid);
        expect(publishingKeyringFromEnvironment()).toBeNull();
        expect((await listedAccounts())[0].capabilities[0].available).toBe(
          false,
        );
      }

      vi.stubEnv("PUBLISHING_KEYRING_KEYS", retained);
      const newWrite = await withWorkspaceMutation(
        actor,
        workspaceId,
        "owner",
        (tx, context) =>
          createDurableCredentialVault(keyring()).store(tx, binding, payload, {
            actorKind: "user",
            actorUserId: context.actor.userId,
          }),
      );
      expect(newWrite.keyId).toBe("next-account-key");
      const rotated = await withWorkspaceMutation(
        actor,
        workspaceId,
        "owner",
        (tx, context) =>
          createDurableCredentialVault(keyring()).rotate(
            tx,
            binding,
            stored.credentialRef,
            1,
            { actorKind: "user", actorUserId: context.actor.userId },
          ),
      );
      expect(rotated).toEqual({ revision: 2, keyId: "next-account-key" });
      await expect(loadOriginal()).resolves.toMatchObject({
        payload,
        revision: 2,
        keyId: "next-account-key",
      });
      expect((await listedAccounts())[0].capabilities[0]).toMatchObject({
        available: true,
        reason: "ready",
      });
      expect((await durable())[0]).toMatchObject({
        id: accountId,
        account_revision: "1",
        credential_id: stored.credentialRef,
      });
      expect(providerEffect).not.toHaveBeenCalled();
    } finally {
      providerEffect.mockRestore();
    }
  });

  it("defaults to a bounded account page without hiding disconnected history", async () => {
    await database().exec(`
      INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status)
      SELECT ('10000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
        '${workspaceId}','youtube','history-' || n,'History ' || n,'disabled'
      FROM generate_series(1,26) AS n;
    `);
    const response = await accountsRoute(accountsRequest());
    expect(response.status).toBe(200);
    const page = (await responseData(response)).data as {
      items: Array<{ id: string; status: string }>;
      nextCursor: string | null;
    };
    expect(page.items).toHaveLength(25);
    expect(page.items.every((item) => item.status === "disabled")).toBe(true);
    expect(page.nextCursor).toEqual(expect.any(String));
  });

  it("honors limit before returning the public account page", async () => {
    await database().exec(`
      INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status)
      SELECT ('10000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
        '${workspaceId}','youtube','history-' || n,'History ' || n,'disabled'
      FROM generate_series(1,2) AS n;
    `);
    const response = await accountsRoute(
      new Request(`${accountsRequest().url}?limit=1`),
    );
    expect(response.status).toBe(200);
    const page = (await responseData(response)).data as {
      items: Array<{ id: string }>;
      nextCursor: string | null;
    };
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toEqual(expect.any(String));
  });

  it("continues across exact microseconds and display-name changes without skipping history", async () => {
    await database().exec(`
      INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status,created_at)
      SELECT ('10000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
        '${workspaceId}','youtube','history-' || n,'Same name','disabled',
        '2026-12-11T01:02:03.123455Z'::timestamptz + n * interval '1 microsecond'
      FROM generate_series(1,3) AS n;
    `);
    const first = await accountsRoute(
      new Request(`${accountsRequest().url}?limit=1`),
    );
    const page = (await responseData(first)).data as {
      items: Array<{ id: string }>;
      nextCursor: string;
    };
    expect(page.items.map((item) => item.id)).toEqual([accountId]);
    await database().exec(
      `UPDATE publishing_accounts SET display_name='A changed name' WHERE id='10000000-0000-4000-8000-000000000002'`,
    );
    const next = await accountsRoute(
      new Request(`${accountsRequest().url}?limit=2&cursor=${page.nextCursor}`),
    );
    const last = (await responseData(next)).data as {
      items: Array<{ id: string }>;
      nextCursor: string | null;
    };
    expect(last.items.map((item) => item.id)).toEqual([
      "10000000-0000-4000-8000-000000000002",
      "10000000-0000-4000-8000-000000000003",
    ]);
    expect(last.nextCursor).toBeNull();
    const foreign = await accountsRoute(
      new Request(
        `${accountsRequest(otherWorkspaceId).url}?cursor=${page.nextCursor}`,
      ),
    );
    expect(foreign.status).toBe(400);
  });

  it("returns only the public account summary fields and keeps ready capabilities", async () => {
    await database().exec(`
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
    const response = await accountsRoute(accountsRequest());

    expect(response.status).toBe(200);
    const page = (await responseData(response)).data as {
      items: Array<Record<string, unknown>>;
      nextCursor: string | null;
    };
    const data = page.items;
    expect(page.nextCursor).toBeNull();
    expect(data).toEqual([
      {
        id: accountId,
        revision: "1",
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
      "revision",
      "status",
    ]);
    expect(JSON.stringify(data)).not.toContain("do-not-return");
    expect(JSON.stringify(data)).not.toContain("account-test-key");
    expect(JSON.stringify(data)).not.toContain("credentialExpiresAt");
    expect(JSON.stringify(data)).not.toContain("credentialRevokedAt");
  });

  it("preserves capability reasons for configuration, credential, status, support, scope, and binding state", async () => {
    await database().exec(`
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
        ARRAY['video.publish'],jsonb_build_object('tiktok_direct',true,'tiktok_inbox',true),
        '${credentialId}'
      );
    `);

    const expectReason = async (
      reason: string,
      available = false,
      status = "connected",
      inboxReason = reason,
    ) => {
      const [account] = await listedAccounts();
      expect(account).toMatchObject({
        id: accountId,
        status,
        capabilities: [
          { mode: "tiktok_direct", available, reason },
          { mode: "tiktok_inbox", available: false, reason: inboxReason },
        ],
      });
    };

    await expectReason("ready", true, "connected", "insufficient_grant");

    vi.stubEnv("TIKTOK_CLIENT_KEY", "");
    await expectReason("provider_unconfigured");
    vi.stubEnv("TIKTOK_CLIENT_KEY", "synthetic-client-key");

    await database().exec(
      `UPDATE publishing_credential_vault SET expires_at='2000-01-01T00:00:00Z' WHERE id='${credentialId}'`,
    );
    await expectReason("reconnect_required");
    await database().exec(
      `UPDATE publishing_credential_vault SET expires_at='2040-01-01T00:00:00Z', revoked_at=now() WHERE id='${credentialId}'`,
    );
    await expectReason("reconnect_required");
    await database().exec(
      `UPDATE publishing_credential_vault SET revoked_at=NULL WHERE id='${credentialId}'; UPDATE publishing_accounts SET credential_id=NULL WHERE id='${accountId}'`,
    );
    await expectReason("reconnect_required");
    await database().exec(
      `UPDATE publishing_accounts SET credential_id='${credentialId}', status='disabled' WHERE id='${accountId}'`,
    );
    await expectReason("disabled", false, "disabled");
    await database().exec(
      `UPDATE publishing_accounts SET status='connected', granted_scopes=ARRAY[]::text[] WHERE id='${accountId}'`,
    );
    await expectReason("insufficient_grant");
    await database().exec(
      `UPDATE publishing_accounts SET granted_scopes=ARRAY['video.publish'], mode_capabilities='{}'::jsonb WHERE id='${accountId}'`,
    );
    await expectReason("unsupported");
    await database().exec(
      `UPDATE publishing_accounts SET mode_capabilities=jsonb_build_object('tiktok_direct',true,'tiktok_inbox',true) WHERE id='${accountId}'; UPDATE publishing_credential_vault SET subject_ref='different-account' WHERE id='${credentialId}'`,
    );
    await expectReason("reconnect_required");
  });

  it("admits owners and members, denies anonymous or revoked membership, and scopes the list to its workspace", async () => {
    await database().exec(`
      INSERT INTO publishing_accounts(
        workspace_id,provider,provider_subject,display_name,handle,status,granted_scopes
      ) VALUES (
        '${otherWorkspaceId}','tiktok','other-subject','Other tenant','@other','connected',ARRAY[]::text[]
      );
      INSERT INTO publishing_accounts(
        id,workspace_id,provider,provider_subject,display_name,handle,status,granted_scopes
      ) VALUES (
        '${accountId}','${workspaceId}','tiktok','own-subject','Own tenant','@own','connected',ARRAY[]::text[]
      );
    `);

    const ownerResponse = await accountsRoute(accountsRequest());
    expect(ownerResponse.status).toBe(200);
    expect(
      (
        (await responseData(ownerResponse)).data as {
          items: Array<{ id: string }>;
        }
      ).items.map(({ id }) => id),
    ).toEqual([accountId]);

    fixture.clerkUserId = "clerk-member";
    const memberResponse = await accountsRoute(accountsRequest());
    expect(memberResponse.status).toBe(200);
    expect(
      (
        (await responseData(memberResponse)).data as {
          items: Array<{ id: string }>;
        }
      ).items.map(({ id }) => id),
    ).toEqual([accountId]);

    fixture.clerkUserId = null;
    const anonymousResponse = await accountsRoute(accountsRequest());
    expect(anonymousResponse.status).toBe(401);

    fixture.clerkUserId = "clerk-member";
    await database().exec(
      `DELETE FROM identity_memberships WHERE workspace_id='${workspaceId}' AND user_id='${memberId}'`,
    );
    const revokedMemberResponse = await accountsRoute(accountsRequest());
    expect(revokedMemberResponse.status).toBe(404);
    expect((await responseData(revokedMemberResponse)).error?.code).toBe(
      "NOT_FOUND",
    );
  });

  it("does not change durable state when reading account summaries", async () => {
    await database().exec(`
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
        ARRAY['video.publish'],jsonb_build_object('tiktok_direct',true),'${credentialId}'
      );
    `);
    const before = await durableSnapshot();

    const response = await accountsRoute(accountsRequest());

    expect(response.status).toBe(200);
    expect(await durableSnapshot()).toEqual(before);
  });
});
