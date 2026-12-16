import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb, AppTx } from "@/lib/db";
import { applyPublishingConnectionComponentColumns } from "@/modules/publishing/infrastructure/component-connection-columns.test-fixture";
import { createAdvertisingCredentialReference } from "./advertising-credential-reference";
import { createCredentialVault } from "./credential-vault";
import * as schema from "./schema";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const otherWorkspaceId = "00000000-0000-4000-8000-000000000099";
const ownerId = "00000000-0000-4000-8000-000000000002";
const nextOwnerId = "00000000-0000-4000-8000-000000000003";
const memberId = "00000000-0000-4000-8000-000000000004";
const outsiderId = "00000000-0000-4000-8000-000000000005";
const fixedNow = new Date("2026-10-29T12:00:00.000Z");
const key = new Uint8Array(32).fill(73);
const migrationPath = fileURLToPath(
  new URL("../../../../drizzle/0007_publishing.sql", import.meta.url),
);
let engine: PGlite | undefined;
let db: AppDb;

function actor(userId: string): Actor {
  return {
    userId,
    clerkUserId: `test-${userId}`,
    sessionId: "test-session",
  } as Actor;
}

function txOf(tx: unknown): AppTx {
  return tx as AppTx;
}

async function inTransaction<T>(run: (tx: AppTx) => Promise<T>): Promise<T> {
  return db.transaction((tx) => run(txOf(tx)));
}

async function storeCredential(
  binding: {
    provider: string;
    purpose: "advertising" | "publishing";
    subjectRef: string;
  },
  expiresAt: string | null = null,
) {
  const vault = createCredentialVault(
    { getKey: async (keyId) => (keyId === "test-key" ? key : null) },
    { activeKeyId: "test-key", now: () => fixedNow },
  );
  return inTransaction((tx) =>
    vault.withAuthorizedTransaction(
      tx,
      actor(ownerId),
      workspaceId,
      "owner",
      ({ vault: scopedVault }) =>
        scopedVault.store(binding, {
          accessToken: "never-return-this-token",
          refreshToken: null,
          scopes: ["ads_read", "ads_management"],
          expiresAt,
        }),
    ),
  );
}

async function referenceFacade(
  keyring = { getKey: async (id: string) => (id === "test-key" ? key : null) },
) {
  return createAdvertisingCredentialReference({
    keyring,
    now: () => fixedNow,
  });
}

beforeEach(async () => {
  engine = new PGlite();
  db = drizzle(engine, { schema }) as unknown as AppDb;
  await engine.exec(`
    CREATE TABLE users(id uuid PRIMARY KEY, clerk_user_id text UNIQUE);
    CREATE TABLE identity_workspaces(id uuid PRIMARY KEY, owner_user_id uuid NOT NULL);
    CREATE TABLE identity_memberships(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      workspace_id uuid NOT NULL,
      user_id uuid NOT NULL,
      UNIQUE(workspace_id,user_id)
    );
    CREATE TABLE identity_audit_events(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      workspace_id uuid NOT NULL,
      actor_user_id uuid,
      actor_kind text NOT NULL,
      action text NOT NULL,
      target_type text NOT NULL,
      target_id text NOT NULL,
      metadata jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO users VALUES ('${ownerId}','test-owner');
    INSERT INTO users VALUES ('${nextOwnerId}','test-next-owner');
    INSERT INTO users VALUES ('${memberId}','test-member');
    INSERT INTO users VALUES ('${outsiderId}','test-outsider');
    INSERT INTO identity_workspaces VALUES ('${workspaceId}','${ownerId}');
    INSERT INTO identity_workspaces VALUES ('${otherWorkspaceId}','${outsiderId}');
    INSERT INTO identity_memberships(workspace_id,user_id) VALUES ('${workspaceId}','${ownerId}');
    INSERT INTO identity_memberships(workspace_id,user_id) VALUES ('${workspaceId}','${nextOwnerId}');
    INSERT INTO identity_memberships(workspace_id,user_id) VALUES ('${workspaceId}','${memberId}');
    INSERT INTO identity_memberships(workspace_id,user_id) VALUES ('${otherWorkspaceId}','${outsiderId}');
  `);
  await engine.exec(await readFile(migrationPath, "utf8"));
  await applyPublishingConnectionComponentColumns(engine);
});

afterEach(async () => {
  await engine?.close();
  engine = undefined;
});

describe("Advertising credential reference facade with actual Identity transactions", () => {
  it("authorizes against the current owner after transfer and refuses the revoked old owner", async () => {
    const stored = await storeCredential({
      provider: "meta",
      purpose: "advertising",
      subjectRef: `meta-user-${ownerId}`,
    });
    const facade = await referenceFacade();
    await engine?.exec(
      `UPDATE identity_workspaces SET owner_user_id='${nextOwnerId}' WHERE id='${workspaceId}'`,
    );

    await expect(
      inTransaction((tx) =>
        facade.revoke({
          tx,
          actor: actor(ownerId),
          workspaceId,
          credentialRef: stored.credentialRef,
        }),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      inTransaction((tx) =>
        facade.revoke({
          tx,
          actor: actor(nextOwnerId),
          workspaceId,
          credentialRef: stored.credentialRef,
        }),
      ),
    ).resolves.toEqual({ revoked: true });
    await expect(
      inTransaction((tx) =>
        facade.revoke({
          tx,
          actor: actor(nextOwnerId),
          workspaceId,
          credentialRef: stored.credentialRef,
        }),
      ),
    ).resolves.toEqual({ revoked: false });

    const status = await inTransaction((tx) =>
      facade.status({
        tx,
        actor: actor(nextOwnerId),
        workspaceId,
        credentialRef: stored.credentialRef,
      }),
    );
    expect(status).toEqual({
      status: "revoked",
      expiresAt: null,
    });
  });

  it("denies member and outsider revoke while allowing a member's sanitized status", async () => {
    const stored = await storeCredential({
      provider: "meta",
      purpose: "advertising",
      subjectRef: `meta-user-${ownerId}`,
    });
    const facade = await referenceFacade();

    await expect(
      inTransaction((tx) =>
        facade.revoke({
          tx,
          actor: actor(memberId),
          workspaceId,
          credentialRef: stored.credentialRef,
        }),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      inTransaction((tx) =>
        facade.status({
          tx,
          actor: actor(outsiderId),
          workspaceId,
          credentialRef: stored.credentialRef,
        }),
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const status = await inTransaction((tx) =>
      facade.status({
        tx,
        actor: actor(memberId),
        workspaceId,
        credentialRef: stored.credentialRef,
      }),
    );
    expect(status).toEqual({ status: "available", expiresAt: null });
    expect(JSON.stringify(status)).not.toContain("never-return-this-token");
    expect(JSON.stringify(status)).not.toContain(`meta-user-${ownerId}`);
    expect(JSON.stringify(status)).not.toContain(stored.credentialRef);
  });

  it("isolates provider and purpose and reports available, expired, revoked, and missing status", async () => {
    const facade = await referenceFacade();
    const available = await storeCredential({
      provider: "meta",
      purpose: "advertising",
      subjectRef: `meta-user-${ownerId}`,
    });
    const expired = await storeCredential(
      {
        provider: "meta",
        purpose: "advertising",
        subjectRef: `meta-user-${ownerId}`,
      },
      "2026-10-29T11:59:59.000Z",
    );
    const wrongProvider = await storeCredential({
      provider: "meta_ads",
      purpose: "advertising",
      subjectRef: `meta-user-${ownerId}`,
    });
    const wrongPurpose = await storeCredential({
      provider: "meta",
      purpose: "publishing",
      subjectRef: `meta-user-${ownerId}`,
    });

    const check = (credentialRef: string) =>
      inTransaction((tx) =>
        facade.status({
          tx,
          actor: actor(memberId),
          workspaceId,
          credentialRef,
        }),
      );
    await expect(check(available.credentialRef)).resolves.toEqual({
      status: "available",
      expiresAt: null,
    });
    await expect(check(expired.credentialRef)).resolves.toEqual({
      status: "expired",
      expiresAt: "2026-10-29T11:59:59.000Z",
    });
    await expect(check(wrongProvider.credentialRef)).resolves.toEqual({
      status: "missing",
      expiresAt: null,
    });
    await expect(check(wrongPurpose.credentialRef)).resolves.toEqual({
      status: "missing",
      expiresAt: null,
    });
    await expect(
      check("00000000-0000-0000-0000-000000000000"),
    ).resolves.toEqual({
      status: "missing",
      expiresAt: null,
    });

    await inTransaction((tx) =>
      facade.revoke({
        tx,
        actor: actor(ownerId),
        workspaceId,
        credentialRef: available.credentialRef,
      }),
    );
    await expect(check(available.credentialRef)).resolves.toEqual({
      status: "revoked",
      expiresAt: null,
    });
  });

  it("fails closed for unavailable, throwing, and invalid encryption keys or ciphertext", async () => {
    const stored = await storeCredential({
      provider: "meta",
      purpose: "advertising",
      subjectRef: `meta-user-${ownerId}`,
    });
    const unavailable = await referenceFacade({ getKey: async () => null });
    await expect(
      inTransaction((tx) =>
        unavailable.status({
          tx,
          actor: actor(memberId),
          workspaceId,
          credentialRef: stored.credentialRef,
        }),
      ),
    ).rejects.toMatchObject({ code: "CREDENTIAL_KEY_UNAVAILABLE" });

    const throwing = await referenceFacade({
      getKey: async () => {
        throw new Error("sensitive-keyring-detail");
      },
    });
    let caught: unknown;
    try {
      await inTransaction((tx) =>
        throwing.status({
          tx,
          actor: actor(memberId),
          workspaceId,
          credentialRef: stored.credentialRef,
        }),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: "CREDENTIAL_KEY_UNAVAILABLE" });
    expect(String(caught)).not.toContain("sensitive-keyring-detail");

    await engine?.exec(
      `UPDATE publishing_credential_vault SET sealed_payload=set_byte(sealed_payload,28,get_byte(sealed_payload,28)#1) WHERE id='${stored.credentialRef}'`,
    );
    const goodKeyring = await referenceFacade();
    await expect(
      inTransaction((tx) =>
        goodKeyring.status({
          tx,
          actor: actor(memberId),
          workspaceId,
          credentialRef: stored.credentialRef,
        }),
      ),
    ).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
  });

  it("revokes without decryption, is idempotent, and rolls back against the caller's exact AppTx", async () => {
    const stored = await storeCredential({
      provider: "meta",
      purpose: "advertising",
      subjectRef: `meta-user-${ownerId}`,
    });
    let keyLookups = 0;
    const noKey = await referenceFacade({
      getKey: async () => {
        keyLookups += 1;
        throw new Error("revoke must not decrypt");
      },
    });

    await expect(
      inTransaction((tx) =>
        noKey.revoke({
          tx,
          actor: actor(ownerId),
          workspaceId,
          credentialRef: stored.credentialRef,
        }),
      ),
    ).resolves.toEqual({ revoked: true });
    await expect(
      inTransaction((tx) =>
        noKey.revoke({
          tx,
          actor: actor(ownerId),
          workspaceId,
          credentialRef: stored.credentialRef,
        }),
      ),
    ).resolves.toEqual({ revoked: false });
    expect(keyLookups).toBe(0);

    const next = await storeCredential({
      provider: "meta",
      purpose: "advertising",
      subjectRef: `meta-user-${ownerId}`,
    });
    const normal = await referenceFacade();
    await expect(
      db.transaction(async (rawTx) => {
        await normal.revoke({
          tx: txOf(rawTx),
          actor: actor(ownerId),
          workspaceId,
          credentialRef: next.credentialRef,
        });
        throw new Error("caller transaction rollback");
      }),
    ).rejects.toThrow("caller transaction rollback");

    const row = await engine?.query<{ revoked_at: string | null }>(
      "SELECT revoked_at FROM publishing_credential_vault WHERE id=$1",
      [next.credentialRef],
    );
    expect(row?.rows[0]?.revoked_at).toBeNull();
    const revokeAudit = await engine?.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM identity_audit_events WHERE target_id=$1 AND metadata->>'operation'='revoke'",
      [next.credentialRef],
    );
    expect(revokeAudit?.rows[0]?.count).toBe(0);
  });
});
