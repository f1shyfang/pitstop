import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { ensurePublishingAuditActionsRegistered } from "../infrastructure/audit";
import * as schema from "../infrastructure/schema";
import { createOAuthConnectionService } from "./oauth-connections";
import type { BillingPort, ConnectionProtocolPort } from "./ports";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const actorId = "00000000-0000-4000-8000-000000000002";
const migrationPath = fileURLToPath(
  new URL("../../../../drizzle/0007_publishing.sql", import.meta.url),
);
const capacityEvidenceMigrationPath = fileURLToPath(
  new URL(
    "../../../../drizzle/0013_publishing_capacity_evidence.sql",
    import.meta.url,
  ),
);
const billingAllocationScopeMigrationPath = fileURLToPath(
  new URL(
    "../../../../drizzle/0012_billing_resource_allocation_workspace_id_unique.sql",
    import.meta.url,
  ),
);
const billingAccountId = "00000000-0000-4000-8000-000000000003";
const allocationId = "00000000-0000-4000-8000-000000000004";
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
      CREATE TABLE billing_resource_allocations(
        id uuid PRIMARY KEY, workspace_id text NOT NULL, account_id uuid NOT NULL,
        domain text NOT NULL, resource_id text NOT NULL, meter text NOT NULL,
        state text NOT NULL, units bigint NOT NULL, UNIQUE(domain,resource_id,meter));
      INSERT INTO users VALUES ('${actorId}');
      INSERT INTO identity_workspaces VALUES ('${workspaceId}','${actorId}');
    `);
    await engine.exec(await readFile(migrationPath, "utf8"));
    await engine.exec(
      await readFile(billingAllocationScopeMigrationPath, "utf8"),
    );
    await engine.exec(await readFile(capacityEvidenceMigrationPath, "utf8"));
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
      reserveSocialConnectionInTransaction: async (tx, _context, input) => {
        await tx.execute(sql`
          insert into billing_resource_allocations
            (id,workspace_id,account_id,domain,resource_id,meter,state,units)
          values(${allocationId},${workspaceId},${billingAccountId},'publishing',
            ${input.connectionId},'social_connections','pending',1)`);
        events.push(`reserve:${input.connectionId}`);
        return {
          allocationId,
          connectionId: input.connectionId,
          state: "pending",
          replay: false,
        };
      },
      confirmOwnerConnectionInTransaction: async (_tx, _context, evidence) => {
        events.push(`confirm:${evidence.connectionId}`);
        return { allocationId: "allocation-1", state: "live", replay: false };
      },
      failOwnerConnectionInTransaction: async (_tx, _context, evidence) => {
        events.push(`failed:${evidence.connectionId}`);
        return {
          allocationId: "allocation-1",
          state: "released",
          replay: false,
        };
      },
      releaseOwnerConnectionInTransaction: async (_tx, _context, evidence) => {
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
    const flowRows = await engine.query<{
      candidate_metadata: unknown;
      operation_id: string;
      reservation_id: string;
      provider_result_id: string;
      provider_result_digest: string;
      provider_verified_at: Date;
    }>(
      `SELECT candidate_metadata,operation_id,reservation_id,provider_result_id,
        provider_result_digest,provider_verified_at FROM publishing_connections_oauth`,
    );
    expect(JSON.stringify(flowRows.rows)).not.toContain(
      "sensitive-provider-token",
    );
    expect(flowRows.rows[0]).toMatchObject({
      operation_id: expect.stringMatching(/^[0-9a-f-]{36}$/i),
      reservation_id: allocationId,
      provider_result_id: expect.stringMatching(/^[0-9a-f-]{36}$/i),
      provider_result_digest: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(flowRows.rows[0]?.provider_verified_at).toBeInstanceOf(Date);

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
    const selectedEvidence = await engine.query<{
      status: string;
      selected_account_id: string;
      connection_version: number;
    }>(
      "SELECT status,selected_account_id,connection_version FROM publishing_connections_oauth WHERE id=$1",
      [candidates.flowId],
    );
    expect(selectedEvidence.rows).toEqual([
      {
        status: "complete",
        selected_account_id: connectionId,
        connection_version: 1,
      },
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
      CREATE TABLE billing_resource_allocations(
        id uuid PRIMARY KEY, workspace_id text NOT NULL, account_id uuid NOT NULL,
        domain text NOT NULL, resource_id text NOT NULL, meter text NOT NULL,
        state text NOT NULL, units bigint NOT NULL, UNIQUE(domain,resource_id,meter));
      INSERT INTO users VALUES ('${actorId}');
      INSERT INTO identity_workspaces VALUES ('${workspaceId}','${actorId}');
    `);
    await engine.exec(await readFile(migrationPath, "utf8"));
    await engine.exec(
      await readFile(billingAllocationScopeMigrationPath, "utf8"),
    );
    await engine.exec(await readFile(capacityEvidenceMigrationPath, "utf8"));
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
      reserveSocialConnectionInTransaction: async (tx, _context, input) => {
        await tx.execute(sql`
          insert into billing_resource_allocations
            (id,workspace_id,account_id,domain,resource_id,meter,state,units)
          values(${allocationId},${workspaceId},${billingAccountId},'publishing',
            ${input.connectionId},'social_connections','pending',1)`);
        return {
          allocationId,
          connectionId: input.connectionId,
          state: "pending",
          replay: false,
        };
      },
      confirmOwnerConnectionInTransaction: async () => ({
        allocationId: "allocation",
        state: "live",
        replay: false,
      }),
      failOwnerConnectionInTransaction: async () => ({
        allocationId: "allocation",
        state: "released",
        replay: false,
      }),
      releaseOwnerConnectionInTransaction: async () => ({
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
