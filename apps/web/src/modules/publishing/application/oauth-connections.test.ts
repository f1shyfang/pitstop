import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { applyPublishingConnectionComponentColumns } from "@/modules/publishing/infrastructure/component-connection-columns.test-fixture";
import { ensurePublishingAuditActionsRegistered } from "../infrastructure/audit";
import * as schema from "../infrastructure/schema";
import { createOAuthConnectionService } from "./oauth-connections";
import type { BillingPort, ConnectionProtocolPort } from "./ports";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const actorId = "00000000-0000-4000-8000-000000000002";
const migrationPath = fileURLToPath(
  new URL("../../../../drizzle/0007_publishing.sql", import.meta.url),
);
let engine: PGlite | undefined;
let previousActiveKeyId: string | undefined;

afterEach(async () => {
  await engine?.close();
  engine = undefined;
  if (previousActiveKeyId === undefined)
    delete process.env.PUBLISHING_KEYRING_ACTIVE_ID;
  else process.env.PUBLISHING_KEYRING_ACTIVE_ID = previousActiveKeyId;
  previousActiveKeyId = undefined;
});

describe("durable OAuth connection workflow", () => {
  it("reserves capacity before redirect, seals grants, selects one account, and disconnects", async () => {
    engine = new PGlite();
    await engine.exec(`
      CREATE TABLE users(id uuid PRIMARY KEY);
      CREATE TABLE identity_workspaces(id uuid PRIMARY KEY, owner_user_id uuid NOT NULL);
      CREATE TABLE identity_audit_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, actor_user_id uuid, actor_kind text NOT NULL, action text NOT NULL, target_type text NOT NULL, target_id text NOT NULL, metadata jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO users VALUES ('${actorId}');
      INSERT INTO identity_workspaces VALUES ('${workspaceId}','${actorId}');
    `);
    await engine.exec(await readFile(migrationPath, "utf8"));
    await applyPublishingConnectionComponentColumns(engine);
    const db = drizzle(engine, { schema });
    const actor = { userId: actorId } as Actor;
    const context = { actor, workspaceId, role: "owner" } as WorkspaceContext;
    const events: string[] = [];
    const billing: BillingPort = {
      requirePublishingEntitlementInTransaction: async () => ({
        decision: "allowed",
        capability: "publishing.publish",
        meter: "social_connections",
        cap: "5",
        used: "0",
      }),
      reserveSocialConnectionInTransaction: async (_tx, _context, input) => {
        events.push(`reserve:${input.connectionId}`);
        return {
          allocationId: "allocation-1",
          connectionId: input.connectionId,
          state: "pending",
          replay: false,
        };
      },
      confirmSocialConnectionInTransaction: async (_tx, evidence) => {
        events.push(`confirm:${evidence.connectionId}`);
        return { allocationId: "allocation-1", state: "live", replay: false };
      },
      definitiveSocialConnectionFailureInTransaction: async (_tx, evidence) => {
        events.push(`failed:${evidence.connectionId}`);
        return {
          allocationId: "allocation-1",
          state: "released",
          replay: false,
        };
      },
      releaseSocialConnectionInTransaction: async (_tx, evidence) => {
        events.push(`release:${evidence.connectionId}`);
        return {
          allocationId: "allocation-1",
          state: "released",
          replay: false,
        };
      },
    };
    let revokeCalls = 0;
    const protocol: ConnectionProtocolPort = {
      buildAuthorizationUrl: ({ state, redirectUri }) => {
        const url = new URL("https://provider.example.test/authorize");
        url.searchParams.set("state", state);
        url.searchParams.set("redirect_uri", redirectUri);
        return url;
      },
      exchangeCode: async () => ({
        accessToken: "sensitive-provider-token",
        refreshToken: "sensitive-refresh-token",
        expiresAt: "2026-10-25T01:00:00.000Z",
        scopes: ["video.publish"],
      }),
      discoverAccounts: async (credential) => [
        {
          providerSubject: "provider-subject-1",
          displayName: "Studio",
          handle: "@studio",
          capabilities: { tiktok_direct: true },
          credential,
        },
      ],
      revoke: async () => {
        revokeCalls += 1;
      },
    };
    previousActiveKeyId = process.env.PUBLISHING_KEYRING_ACTIVE_ID;
    process.env.PUBLISHING_KEYRING_ACTIVE_ID = "test-key-v1";
    const service = createOAuthConnectionService({
      withOwner: (verifiedActor, _workspace, run) =>
        db.transaction((tx) =>
          run(tx as unknown as AppTx, {
            ...context,
            actor: verifiedActor,
          }),
        ),
      billing,
      keyring: { getKey: async () => new Uint8Array(32).fill(19) },
      protocol: () => protocol,
      redirectUri: () => "https://app.example.test/callback",
      resolveStateBinding: async (stateHash) => {
        const [flow] = await db
          .select({
            workspaceId: schema.publishingOAuthFlows.workspaceId,
            actorUserId: schema.publishingOAuthFlows.actorUserId,
            provider: schema.publishingOAuthFlows.provider,
          })
          .from(schema.publishingOAuthFlows)
          .where(eq(schema.publishingOAuthFlows.stateHash, stateHash))
          .limit(1);
        return flow ?? null;
      },
      now: () => new Date("2026-10-25T00:00:00.000Z"),
    });
    ensurePublishingAuditActionsRegistered();

    const started = await service.start(actor, workspaceId, "tiktok");
    const authorization = new URL(started.authorizationUrl);
    const state = authorization.searchParams.get("state")!;
    const connectionId = events[0]?.split(":")[1];
    if (!connectionId) throw new Error("Reservation was not recorded.");
    expect(connectionId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(authorization.searchParams.get("redirect_uri")).toBe(
      "https://app.example.test/callback",
    );

    const candidates = await service.callback(actor, "tiktok", {
      state,
      code: "one-time-code",
    });
    if (candidates.status !== "selecting")
      throw new Error("OAuth account candidates were not available.");
    expect(candidates).toMatchObject({
      status: "selecting",
      candidates: [
        { providerSubject: "provider-subject-1", displayName: "Studio" },
      ],
    });
    const flowRows = await engine.query<{ candidate_metadata: unknown }>(
      "SELECT candidate_metadata FROM publishing_connections_oauth",
    );
    expect(JSON.stringify(flowRows.rows)).not.toContain(
      "sensitive-provider-token",
    );

    const selected = await service.select(
      actor,
      workspaceId,
      candidates.flowId,
      "provider-subject-1",
    );
    expect(selected).toEqual({ accountId: connectionId, replay: false });
    expect(
      await service.select(
        actor,
        workspaceId,
        candidates.flowId,
        "provider-subject-1",
      ),
    ).toEqual({
      accountId: connectionId,
      replay: true,
    });
    const accountRows = await engine.query<{
      status: string;
      purpose: string;
      subject_ref: string;
    }>(
      `SELECT a.status,v.purpose,v.subject_ref FROM publishing_accounts a
       JOIN publishing_credential_vault v ON v.id=a.credential_id
       WHERE a.id=$1`,
      [connectionId],
    );
    expect(accountRows.rows).toEqual([
      { status: "connected", purpose: "publishing", subject_ref: connectionId },
    ]);

    await expect(
      service.disconnect(actor, workspaceId, connectionId!),
    ).resolves.toEqual({
      disconnected: true,
      providerRevocation: "confirmed",
    });
    expect(revokeCalls).toBe(1);
    expect(events.some((event) => event.startsWith("confirm:"))).toBe(true);
    expect(events.some((event) => event.startsWith("release:"))).toBe(true);
  });

  it("marks ambiguous authorization exchanges unknown and refuses to resend their code", async () => {
    engine = new PGlite();
    await engine.exec(`
      CREATE TABLE users(id uuid PRIMARY KEY);
      CREATE TABLE identity_workspaces(id uuid PRIMARY KEY, owner_user_id uuid NOT NULL);
      CREATE TABLE identity_audit_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, actor_user_id uuid, actor_kind text NOT NULL, action text NOT NULL, target_type text NOT NULL, target_id text NOT NULL, metadata jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO users VALUES ('${actorId}');
      INSERT INTO identity_workspaces VALUES ('${workspaceId}','${actorId}');
    `);
    await engine.exec(await readFile(migrationPath, "utf8"));
    await applyPublishingConnectionComponentColumns(engine);
    const db = drizzle(engine, { schema });
    const actor = { userId: actorId } as Actor;
    const context = { actor, workspaceId, role: "owner" } as WorkspaceContext;
    const billing: BillingPort = {
      requirePublishingEntitlementInTransaction: async () => ({
        decision: "allowed",
        capability: "publishing.publish",
        meter: "social_connections",
        cap: "1",
        used: "0",
      }),
      reserveSocialConnectionInTransaction: async (_tx, _context, input) => ({
        allocationId: "allocation",
        connectionId: input.connectionId,
        state: "pending",
        replay: false,
      }),
      confirmSocialConnectionInTransaction: async () => ({
        allocationId: "allocation",
        state: "live",
        replay: false,
      }),
      definitiveSocialConnectionFailureInTransaction: async () => ({
        allocationId: "allocation",
        state: "released",
        replay: false,
      }),
      releaseSocialConnectionInTransaction: async () => ({
        allocationId: "allocation",
        state: "released",
        replay: false,
      }),
    };
    let exchanges = 0;
    const protocol: ConnectionProtocolPort = {
      buildAuthorizationUrl: ({ state }) =>
        new URL(`https://provider.example.test/?state=${state}`),
      exchangeCode: async () => {
        exchanges += 1;
        throw new Error("ambiguous transport failure");
      },
      discoverAccounts: async () => [],
      revoke: async () => undefined,
    };
    const service = createOAuthConnectionService({
      withOwner: (verifiedActor, _workspace, run) =>
        db.transaction((tx) =>
          run(tx as unknown as AppTx, { ...context, actor: verifiedActor }),
        ),
      billing,
      keyring: { getKey: async () => new Uint8Array(32).fill(9) },
      protocol: () => protocol,
      redirectUri: () => "https://app.example.test/callback",
      resolveStateBinding: async (stateHash) => {
        const [flow] = await db
          .select({
            workspaceId: schema.publishingOAuthFlows.workspaceId,
            actorUserId: schema.publishingOAuthFlows.actorUserId,
            provider: schema.publishingOAuthFlows.provider,
          })
          .from(schema.publishingOAuthFlows)
          .where(eq(schema.publishingOAuthFlows.stateHash, stateHash))
          .limit(1);
        return flow ?? null;
      },
      now: () => new Date("2026-10-25T00:00:00.000Z"),
    });
    ensurePublishingAuditActionsRegistered();
    const started = await service.start(actor, workspaceId, "tiktok");
    const state = new URL(started.authorizationUrl).searchParams.get("state")!;
    await expect(
      service.callback(actor, "tiktok", {
        state,
        code: "one-time-code",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      service.callback(actor, "tiktok", {
        state,
        code: "one-time-code",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(exchanges).toBe(1);
    const flow = await engine.query<{ status: string }>(
      "SELECT status FROM publishing_connections_oauth",
    );
    expect(flow.rows).toEqual([{ status: "exchange_unknown" }]);
  });
});
