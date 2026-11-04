import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { SQL } from "drizzle-orm";
import { eq } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb, AppTx } from "@/lib/db";
import * as coreSchema from "@/lib/db/schema";
import { userId } from "@/modules/identity/domain/ids";
import * as publishingSchema from "@/modules/publishing/infrastructure/schema";
import { createCredentialVault } from "@/modules/publishing/infrastructure/secrets";
import { createMetaOAuthCredentialTransactionPort } from "./meta-credentials";
import { sessionBindingHash, sha256 } from "./meta-oauth";
import { createMetaOAuthStore } from "./meta-oauth-store";
import * as advertisingSchema from "./schema";
import {
  advertisingAccountSelections,
  advertisingAccounts,
  advertisingConnections,
  advertisingOauthStates,
} from "./schema";

const databaseSchema = {
  ...coreSchema,
  ...publishingSchema,
  ...advertisingSchema,
};

vi.mock("server-only", () => ({}));
const dbHarness = vi.hoisted(() => ({ database: null as unknown }));
vi.mock("@/lib/db", () => ({ getDb: () => dbHarness.database }));

const cursorSecret = "meta-portable-store-test-secret-32-bytes";
let embedded: PGlite | null = null;

async function fixture() {
  embedded = new PGlite();
  for (const migration of [
    "0000_create_users.sql",
    "0001_sudden_salo.sql",
    "0002_identity_foundation.sql",
    "0003_brand.sql",
    "0007_publishing.sql",
    "0008_advertising.sql",
  ]) {
    await embedded.exec(
      await readFile(join(process.cwd(), "drizzle", migration), "utf8"),
    );
  }
  // This legacy fixture stops before Billing enrollment because its subjects
  // are Advertising credential lifecycle, not new-workspace grants.
  await embedded.exec(
    "ALTER TABLE identity_operations ADD COLUMN purpose varchar(32) NOT NULL DEFAULT 'workspace_create'",
  );
  const db = drizzle(embedded, { schema: databaseSchema }) as unknown as AppDb;
  dbHarness.database = db;
  const clerkUserId = `clerk_${randomUUID()}`;
  const [user] = await db
    .insert(coreSchema.users)
    .values({ clerkUserId, displayName: "Meta owner" })
    .returning({ id: coreSchema.users.id });
  const actor = {
    userId: userId(user.id),
    clerkUserId,
    sessionId: `session_${randomUUID()}`,
  } as Actor;
  const workspace = await db.transaction(async (tx) => {
    await tx.insert(coreSchema.identityPreferences).values({ userId: user.id });
    const [created] = await tx
      .insert(coreSchema.identityWorkspaces)
      .values({ name: "Meta portable store regression", ownerUserId: user.id })
      .returning({ id: coreSchema.identityWorkspaces.id });
    await tx.insert(coreSchema.identityMemberships).values({
      workspaceId: created.id,
      userId: user.id,
    });
    await tx.insert(coreSchema.identityWorkspacePreferences).values({
      workspaceId: created.id,
    });
    await tx.insert(coreSchema.identityMemberPreferences).values({
      workspaceId: created.id,
      userId: user.id,
    });
    return created;
  });
  const credentials = createMetaOAuthCredentialTransactionPort({
    keyring: null,
  });
  const store = createMetaOAuthStore({
    actor,
    workspaceId: workspace.id,
    credentials,
    cursorSecret,
  });
  return { db, actor, workspaceId: workspace.id, credentials, store };
}

async function seedLifecycleRows(db: AppDb, actor: Actor, workspaceId: string) {
  const connectionId = randomUUID();
  const credentialRef = randomUUID();
  const stateId = randomUUID();
  const selectionId = randomUUID();
  const now = new Date();
  await db.insert(publishingSchema.publishingCredentialVault).values({
    id: credentialRef,
    workspaceId,
    provider: "meta",
    purpose: "advertising",
    subjectRef: `meta-user-${actor.userId}`,
    keyId: "test-key",
    payloadVersion: 1,
    sealedPayload: Buffer.alloc(29, 7),
  });
  await db.insert(advertisingConnections).values({
    id: connectionId,
    workspaceId,
    provider: "meta",
    providerSubject: "synthetic-provider-subject",
    secretRef: credentialRef,
    state: "connected",
    revision: 3,
    verifiedAt: now,
  });
  await db.insert(advertisingOauthStates).values({
    id: stateId,
    workspaceId,
    actorId: actor.userId,
    initiatingSessionHash: "a".repeat(64),
    stateHash: "b".repeat(64),
    flowMode: "confidential_code",
    provider: "meta",
    redirectKey: "meta-callback-v1",
    redirectUri: "https://app.example.test/api/advertising/oauth/meta/callback",
    expiresAt: new Date(now.getTime() + 600_000),
  });
  await db.insert(advertisingAccountSelections).values({
    id: selectionId,
    workspaceId,
    connectionId,
    actorId: actor.userId,
    initiatingSessionHash: "c".repeat(64),
    selectionHash: "d".repeat(64),
    provider: "meta",
    externalAccountId: "act_12345",
    name: "Synthetic account",
    currency: "USD",
    minorUnitExponent: 2,
    providerTimezone: "UTC",
    accountStatus: 1,
    expiresAt: new Date(now.getTime() + 600_000),
  });
  return { connectionId, credentialRef, stateId, selectionId };
}

afterEach(async () => {
  dbHarness.database = null;
  if (embedded) await embedded.close();
  embedded = null;
  vi.restoreAllMocks();
});

describe("Advertising Meta lifecycle on portable Drizzle/PostgreSQL semantics", () => {
  it("revokes the local vault row and cancels selectors/flow atomically, including disconnected replay", async () => {
    const context = await fixture();
    const seeded = await seedLifecycleRows(
      context.db,
      context.actor,
      context.workspaceId,
    );
    await expect(
      context.store.disconnect({
        actor: context.actor,
        workspaceId: context.workspaceId,
        connectionId: seeded.connectionId,
        expectedRevision: 3,
      }),
    ).resolves.toMatchObject({ state: "disconnected", revision: 4 });

    const [connection] = await context.db
      .select()
      .from(advertisingConnections)
      .where(eq(advertisingConnections.id, seeded.connectionId));
    const [credential] = await context.db
      .select()
      .from(publishingSchema.publishingCredentialVault)
      .where(
        eq(publishingSchema.publishingCredentialVault.id, seeded.credentialRef),
      );
    const [selection] = await context.db
      .select()
      .from(advertisingAccountSelections)
      .where(eq(advertisingAccountSelections.id, seeded.selectionId));
    const [flow] = await context.db
      .select()
      .from(advertisingOauthStates)
      .where(eq(advertisingOauthStates.id, seeded.stateId));
    expect(connection).toMatchObject({
      state: "disconnected",
      revision: 4,
      secretRef: null,
    });
    expect(credential.revokedAt).toBeInstanceOf(Date);
    expect(selection.consumedAt).toBeInstanceOf(Date);
    expect(flow.consumedStatus).toBe("cancelled");

    const replayStateId = randomUUID();
    const replaySelectionId = randomUUID();
    await context.db.insert(advertisingOauthStates).values({
      id: replayStateId,
      workspaceId: context.workspaceId,
      actorId: context.actor.userId,
      initiatingSessionHash: "e".repeat(64),
      stateHash: "f".repeat(64),
      flowMode: "confidential_code",
      provider: "meta",
      redirectKey: "meta-callback-v1",
      redirectUri:
        "https://app.example.test/api/advertising/oauth/meta/callback",
      expiresAt: new Date(Date.now() + 600_000),
    });
    await context.db.insert(advertisingAccountSelections).values({
      id: replaySelectionId,
      workspaceId: context.workspaceId,
      connectionId: seeded.connectionId,
      actorId: context.actor.userId,
      initiatingSessionHash: "1".repeat(64),
      selectionHash: "2".repeat(64),
      provider: "meta",
      externalAccountId: "act_98765",
      name: "Replay account",
      currency: "USD",
      minorUnitExponent: 2,
      providerTimezone: "UTC",
      accountStatus: 1,
      expiresAt: new Date(Date.now() + 600_000),
    });
    await context.store.disconnect({
      actor: context.actor,
      workspaceId: context.workspaceId,
      connectionId: seeded.connectionId,
      expectedRevision: 3,
    });
    const [replayState] = await context.db
      .select()
      .from(advertisingOauthStates)
      .where(eq(advertisingOauthStates.id, replayStateId));
    const [replaySelection] = await context.db
      .select()
      .from(advertisingAccountSelections)
      .where(eq(advertisingAccountSelections.id, replaySelectionId));
    const [afterReplay] = await context.db
      .select({ revision: advertisingConnections.revision })
      .from(advertisingConnections)
      .where(eq(advertisingConnections.id, seeded.connectionId));
    expect(replayState.consumedStatus).toBe("cancelled");
    expect(replaySelection.consumedAt).toBeInstanceOf(Date);
    expect(afterReplay.revision).toBe(4);
  });

  it("rolls back vault revocation, flow cancellation, selectors and connection update when a later port step fails", async () => {
    const context = await fixture();
    const seeded = await seedLifecycleRows(
      context.db,
      context.actor,
      context.workspaceId,
    );
    const failingCredentials = {
      ...context.credentials,
      async revoke(
        tx: Parameters<typeof context.credentials.revoke>[0],
        actor: Actor,
        workspaceId: string,
        credentialRef: string,
      ) {
        await context.credentials.revoke(tx, actor, workspaceId, credentialRef);
        throw new Error("injected failure after real vault revoke");
      },
    };
    const failingStore = createMetaOAuthStore({
      actor: context.actor,
      workspaceId: context.workspaceId,
      credentials: failingCredentials,
      cursorSecret,
    });
    await expect(
      failingStore.disconnect({
        actor: context.actor,
        workspaceId: context.workspaceId,
        connectionId: seeded.connectionId,
        expectedRevision: 3,
      }),
    ).rejects.toThrow("injected failure");
    const [connection] = await context.db
      .select()
      .from(advertisingConnections)
      .where(eq(advertisingConnections.id, seeded.connectionId));
    const [credential] = await context.db
      .select()
      .from(publishingSchema.publishingCredentialVault)
      .where(
        eq(publishingSchema.publishingCredentialVault.id, seeded.credentialRef),
      );
    const [selection] = await context.db
      .select()
      .from(advertisingAccountSelections)
      .where(eq(advertisingAccountSelections.id, seeded.selectionId));
    const [flow] = await context.db
      .select()
      .from(advertisingOauthStates)
      .where(eq(advertisingOauthStates.id, seeded.stateId));
    expect(connection).toMatchObject({
      state: "connected",
      revision: 3,
      secretRef: seeded.credentialRef,
    });
    expect(credential.revokedAt).toBeNull();
    expect(selection.consumedAt).toBeNull();
    expect(flow.consumedStatus).toBeNull();
  });

  it("rejects asynchronously when refreshing statement_timeout fails instead of leaving the query pending", async () => {
    const context = await fixture();
    let workspaceLockCompleted = false;
    let timeoutRefreshRejected = false;
    const database = new Proxy(context.db as AppDb, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver);
        if (property !== "transaction" || typeof value !== "function")
          return value;
        return (
          callback: (tx: AppTx) => Promise<unknown>,
          ...args: unknown[]
        ) =>
          Reflect.apply(value, target, [
            (tx: AppTx) =>
              callback(
                new Proxy(tx, {
                  get(txTarget, txProperty, txReceiver) {
                    const txValue = Reflect.get(
                      txTarget,
                      txProperty,
                      txReceiver,
                    );
                    if (txProperty === "execute")
                      return (...executeArgs: unknown[]) => {
                        const queryText = new PgDialect()
                          .sqlToQuery(executeArgs[0] as SQL)
                          .sql.toLowerCase();
                        const isWorkspaceLock =
                          queryText.includes(
                            "select id from identity_workspaces",
                          ) && queryText.includes("for update");
                        if (
                          workspaceLockCompleted &&
                          queryText.includes("set_config") &&
                          !timeoutRefreshRejected
                        ) {
                          timeoutRefreshRejected = true;
                          return Promise.reject(
                            new Error("injected set_config failure"),
                          );
                        }
                        const result = Reflect.apply(
                          txValue,
                          txTarget,
                          executeArgs,
                        );
                        if (isWorkspaceLock)
                          return Promise.resolve(result).then((value) => {
                            workspaceLockCompleted = true;
                            return value;
                          });
                        return result;
                      };
                    return typeof txValue === "function"
                      ? txValue.bind(txTarget)
                      : txValue;
                  },
                }),
              ),
            ...args,
          ]);
      },
    });
    dbHarness.database = database;
    await expect(
      context.store.list({
        actor: context.actor,
        workspaceId: context.workspaceId,
        kind: "connections",
        limit: 10,
        cursor: null,
        connectionId: null,
      }),
    ).rejects.toThrow("injected set_config failure");
    expect(workspaceLockCompleted).toBe(true);
    expect(timeoutRefreshRejected).toBe(true);
    await expect(
      context.db
        .select({ id: coreSchema.identityWorkspaces.id })
        .from(coreSchema.identityWorkspaces)
        .where(eq(coreSchema.identityWorkspaces.id, context.workspaceId)),
    ).resolves.toHaveLength(1);
  });

  it("uses valid UUID connection filters and advances a real flat cursor across SQL pages", async () => {
    const context = await fixture();
    const connectionIds = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of connectionIds) {
      await context.db.insert(advertisingConnections).values({
        id,
        workspaceId: context.workspaceId,
        provider: "meta",
        providerSubject: `subject-${id}`,
        state: "disconnected",
        revision: 1,
      });
    }
    const first = await context.store.list({
      actor: context.actor,
      workspaceId: context.workspaceId,
      kind: "connections",
      limit: 2,
      cursor: null,
      connectionId: null,
    });
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    const second = await context.store.list({
      actor: context.actor,
      workspaceId: context.workspaceId,
      kind: "connections",
      limit: 2,
      cursor: first.nextCursor,
      connectionId: null,
    });
    expect(second.items).toHaveLength(1);
    expect(
      new Set([...first.items, ...second.items].map((item) => item.id)).size,
    ).toBe(3);

    const filterConnectionId = connectionIds[0];
    if (!filterConnectionId)
      throw new Error("Fixture connection ID is missing.");
    const accountId = randomUUID();
    await context.db.insert(advertisingAccounts).values({
      id: accountId,
      workspaceId: context.workspaceId,
      connectionId: filterConnectionId,
      provider: "meta",
      externalAccountId: "act_23456",
      name: "Filtered account",
      currency: "USD",
      minorUnitExponent: 2,
      providerTimezone: "UTC",
      state: "error",
      revision: 1,
      verifiedAt: new Date(),
    });
    await expect(
      context.store.list({
        actor: context.actor,
        workspaceId: context.workspaceId,
        kind: "accounts",
        limit: 10,
        cursor: null,
        connectionId: filterConnectionId,
      }),
    ).resolves.toMatchObject({
      items: [{ id: accountId, connectionId: filterConnectionId }],
    });
  });

  it("attaches a valid session-bound selection and permits only its exact usable-credential replay", async () => {
    const context = await fixture();
    const keyring = {
      async getKey(keyId: string) {
        return keyId === "test-key" ? new Uint8Array(32).fill(9) : null;
      },
    };
    const credentialRef = randomUUID();
    const connectionId = randomUUID();
    const stateHash = "4".repeat(64);
    const selectionId = randomUUID();
    const expiresAt = new Date(Date.now() + 600_000);
    const sealed = await createCredentialVault(keyring).seal(
      {
        workspaceId: context.workspaceId,
        provider: "meta",
        purpose: "advertising",
        subjectRef: `meta-user-${context.actor.userId}`,
        keyId: "test-key",
      },
      {
        accessToken: "synthetic-token-for-store-test",
        refreshToken: null,
        scopes: ["ads_read", "ads_management"],
        expiresAt: null,
      },
    );
    await context.db.insert(publishingSchema.publishingCredentialVault).values({
      id: credentialRef,
      workspaceId: context.workspaceId,
      provider: "meta",
      purpose: "advertising",
      subjectRef: `meta-user-${context.actor.userId}`,
      keyId: sealed.keyId,
      payloadVersion: sealed.payloadVersion,
      sealedPayload: Buffer.concat([
        Buffer.from(sealed.nonce),
        Buffer.from(sealed.authTag),
        Buffer.from(sealed.ciphertext),
      ]),
    });
    await context.db.insert(advertisingConnections).values({
      id: connectionId,
      workspaceId: context.workspaceId,
      provider: "meta",
      providerSubject: "synthetic-selection-owner",
      secretRef: credentialRef,
      state: "connected",
      revision: 1,
      verifiedAt: new Date(),
    });
    await context.db.insert(advertisingOauthStates).values({
      workspaceId: context.workspaceId,
      actorId: context.actor.userId,
      initiatingSessionHash: "5".repeat(64),
      stateHash,
      flowMode: "confidential_code",
      provider: "meta",
      redirectKey: "meta-callback-v1",
      redirectUri:
        "https://app.example.test/api/advertising/oauth/meta/callback",
      expiresAt,
      consumedAt: new Date(),
      consumedStatus: "completed",
    });
    const [workspace] = await context.db
      .select({ version: coreSchema.identityWorkspaces.version })
      .from(coreSchema.identityWorkspaces)
      .where(eq(coreSchema.identityWorkspaces.id, context.workspaceId));
    const [membership] = await context.db
      .select({ id: coreSchema.identityMemberships.id })
      .from(coreSchema.identityMemberships)
      .where(
        eq(coreSchema.identityMemberships.workspaceId, context.workspaceId),
      );
    const sessionHash = sessionBindingHash(
      cursorSecret,
      context.actor.sessionId,
    );
    const authority = createHmac("sha256", cursorSecret)
      .update(
        `advertising-meta-authority-v1|${context.workspaceId}|${context.actor.userId}|${sessionHash}|${workspace.version}|${membership.id}`,
      )
      .digest("hex");
    const selectionBinding = createHmac("sha256", cursorSecret)
      .update(
        `advertising-meta-selection-binding-v1|${authority}|${stateHash}|${connectionId}|1|${expiresAt.toISOString()}|${context.actor.userId}`,
      )
      .digest("hex");
    const selectionToken = createHmac("sha256", cursorSecret)
      .update(
        `advertising-meta-selection-token-v1|${selectionId}|${context.workspaceId}|${context.actor.userId}|${stateHash}|1|${expiresAt.toISOString()}|${selectionBinding}`,
      )
      .digest("base64url");
    await context.db.insert(advertisingAccountSelections).values({
      id: selectionId,
      workspaceId: context.workspaceId,
      connectionId,
      actorId: context.actor.userId,
      initiatingSessionHash: selectionBinding,
      selectionHash: sha256(selectionToken),
      provider: "meta",
      externalAccountId: "act_56789",
      name: "Synthetic selected account",
      currency: "USD",
      minorUnitExponent: 2,
      providerTimezone: "UTC",
      accountStatus: 1,
      expiresAt,
    });
    const credentials = createMetaOAuthCredentialTransactionPort({ keyring });
    const store = createMetaOAuthStore({
      actor: context.actor,
      workspaceId: context.workspaceId,
      credentials,
      cursorSecret,
    });
    const request = {
      selectionHash: sha256(selectionToken),
      workspaceId: context.workspaceId,
      actorId: context.actor.userId,
      sessionBindingHash: sessionHash,
      deadlineAt: performance.now() + 60_000,
    };
    const first = await store.selectDiscoveredAccount(request);
    const replay = await store.selectDiscoveredAccount(request);
    expect(replay).toEqual(first);
    let statusCalls = 0;
    const expiresDuringFinalCheckCredentials = {
      ...credentials,
      async status(
        tx: Parameters<typeof credentials.status>[0],
        actor: Actor,
        workspaceId: string,
        ref: string,
      ) {
        const status = await credentials.status(tx, actor, workspaceId, ref);
        statusCalls += 1;
        if (statusCalls !== 2) return status;
        const expiresAt = new Date(Date.now() + 30).toISOString();
        await new Promise((resolve) => setTimeout(resolve, 50));
        return { status: "available", expiresAt };
      },
    };
    const expiringReplayStore = createMetaOAuthStore({
      actor: context.actor,
      workspaceId: context.workspaceId,
      credentials: expiresDuringFinalCheckCredentials,
      cursorSecret,
    });
    await expect(
      expiringReplayStore.selectDiscoveredAccount(request),
    ).rejects.toThrow();
    const [account] = await context.db
      .select()
      .from(advertisingAccounts)
      .where(eq(advertisingAccounts.id, first.id));
    const [selection] = await context.db
      .select({ consumedAt: advertisingAccountSelections.consumedAt })
      .from(advertisingAccountSelections)
      .where(eq(advertisingAccountSelections.id, selectionId));
    expect(account).toMatchObject({
      connectionId,
      externalAccountId: "act_56789",
      state: "error",
      revision: 1,
    });
    expect(selection.consumedAt).toBeInstanceOf(Date);
  });

  it("rejects ambiguous act_ legacy aliases with a bounded SQL guard before any vault write", async () => {
    const context = await fixture();
    const seeded = await seedLifecycleRows(
      context.db,
      context.actor,
      context.workspaceId,
    );
    for (const externalAccountId of ["12345", "act_12345"]) {
      await context.db.insert(advertisingAccounts).values({
        workspaceId: context.workspaceId,
        connectionId: seeded.connectionId,
        provider: "meta",
        externalAccountId,
        name: "Legacy duplicate",
        currency: "USD",
        minorUnitExponent: 2,
        providerTimezone: "UTC",
        state: "error",
        revision: 1,
        verifiedAt: new Date(),
      });
    }
    const [workspace] = await context.db
      .select({ version: coreSchema.identityWorkspaces.version })
      .from(coreSchema.identityWorkspaces)
      .where(eq(coreSchema.identityWorkspaces.id, context.workspaceId));
    const [membership] = await context.db
      .select({ id: coreSchema.identityMemberships.id })
      .from(coreSchema.identityMemberships)
      .where(
        eq(coreSchema.identityMemberships.workspaceId, context.workspaceId),
      );
    const sessionHash = sessionBindingHash(
      cursorSecret,
      context.actor.sessionId,
    );
    const authority = createHmac("sha256", cursorSecret)
      .update(
        `advertising-meta-authority-v1|${context.workspaceId}|${context.actor.userId}|${sessionHash}|${workspace.version}|${membership.id}`,
      )
      .digest("hex");
    const stateHash = "3".repeat(64);
    const flowBinding = createHmac("sha256", cursorSecret)
      .update(
        `advertising-meta-flow-v1|${authority}|reconnect|${seeded.connectionId}|3`,
      )
      .digest("hex");
    await context.db.insert(advertisingOauthStates).values({
      workspaceId: context.workspaceId,
      actorId: context.actor.userId,
      initiatingSessionHash: flowBinding,
      stateHash,
      flowMode: "confidential_code",
      provider: "meta",
      redirectKey: "meta-callback-v1",
      redirectUri:
        "https://app.example.test/api/advertising/oauth/meta/callback",
      expiresAt: new Date(Date.now() + 600_000),
      consumedAt: new Date(),
      consumedStatus: "callback",
    });
    await expect(
      context.store.completeConnection({
        workspaceId: context.workspaceId,
        actorId: context.actor.userId,
        sessionBindingHash: sessionHash,
        stateHash,
        intent: {
          mode: "reconnect",
          connectionId: seeded.connectionId,
          expectedRevision: 3,
        },
        subject: "synthetic-provider-subject",
        accessToken: "synthetic-token",
        accounts: [],
        verifiedAt: new Date(),
        deadlineAt: performance.now() + 60_000,
      }),
    ).rejects.toThrow("ambiguous legacy ad account identities");
    const [connection] = await context.db
      .select({ secretRef: advertisingConnections.secretRef })
      .from(advertisingConnections)
      .where(eq(advertisingConnections.id, seeded.connectionId));
    const [credential] = await context.db
      .select({
        revokedAt: publishingSchema.publishingCredentialVault.revokedAt,
      })
      .from(publishingSchema.publishingCredentialVault)
      .where(
        eq(publishingSchema.publishingCredentialVault.id, seeded.credentialRef),
      );
    expect(connection.secretRef).toBe(seeded.credentialRef);
    expect(credential.revokedAt).toBeNull();
  });
});

describe("Advertising Meta native acceptance (Root fixture required)", () => {
  it.todo(
    "races serialized workspace starts and rejects callback completion after supersession or disconnect",
  );
  it.todo(
    "rechecks owner transfer-away/back, membership removal/rejoin, and different-session fences against native Identity",
  );
  it.todo(
    "uses the Root-approved Meta protocol, app settings, and confidential-flow approval for the provider callback",
  );
  it.todo(
    "stores the exchanged credential with the real keyring and rolls back vault, connection, selector, and audit writes together",
  );
  it.todo(
    "recovers only current session-bound selections with a real usable vault credential and exact replay semantics",
  );
  it.todo(
    "cancels a deliberately blocked database statement within the remaining operation budget and proves transaction rollback",
  );
  it.todo(
    "bounds native COMMIT to the remaining deadline and sanitizes global provider-subject unique races",
  );
});
