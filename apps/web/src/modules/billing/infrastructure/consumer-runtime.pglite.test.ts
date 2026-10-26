import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  type ServiceWorkspaceContext,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";

vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth/actor", () => ({ requireActor: vi.fn() }));
vi.mock("@/lib/auth/workspace", () => ({ withWorkspaceMutation: vi.fn() }));
vi.mock("@/lib/api/route", () => ({ guardMutation: vi.fn() }));

import type { Actor } from "@/lib/auth/actor";
import type { AppDb, AppTx } from "@/lib/db";
import { BillingError } from "../domain/contracts";
import { createBillingConsumerRuntime } from "./consumer-runtime";
import { createBillingIdentityRuntime } from "./identity-runtime";

const actorId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000001";
const membershipId = "30000000-0000-4000-8000-000000000001";
const accountId = "40000000-0000-4000-8000-000000000001";
const linkId = "50000000-0000-4000-8000-000000000001";
const replacementAccountId = "40000000-0000-4000-8000-000000000002";
const replacementLinkId = "50000000-0000-4000-8000-000000000002";
const operationId = "60000000-0000-4000-8000-000000000001";

function errorCode(code: string) {
  return (error: unknown) =>
    error instanceof BillingError && error.code === code;
}

describe("server billing consumer facade with shared Identity and PGlite", () => {
  const client = new PGlite();
  const rawDb = drizzle(client);
  const previousToken = process.env.INTERNAL_JOB_TOKEN;
  const previousScopes = process.env.INTERNAL_JOB_SCOPES;
  const actor = { userId: actorId } as Actor;
  const identity = createBillingIdentityRuntime({
    database: () => rawDb as unknown as AppDb,
    actor: async () => actor,
    guardMutation: () => {},
    withWorkspaceMutation: async <T>(
      _actor: Actor,
      _workspaceId: string,
      _role: "member" | "owner",
      run: (tx: AppTx, context: never) => Promise<T>,
    ) =>
      rawDb.transaction((tx) =>
        run(tx as unknown as AppTx, undefined as never),
      ),
    effects: {
      runOnce: async () => ({ claimed: 0, completed: 0, retried: 0 }),
    },
  });
  const runtime = createBillingConsumerRuntime({
    identity: identity.consumer,
    mediaQuotaEntitlements: { resolveStorageCap: async () => BigInt(100) },
    // These verifier stubs deliberately reject use. This test covers identity/transaction
    // composition only; production callbacks must verify their domain's persisted proof.
    verifyAndAuditTerminalUpload: async () => {
      throw new Error("terminal upload verifier was not expected in this test");
    },
    verifyAndAuditTerminalSocialConnection: async () => {
      throw new Error(
        "terminal publishing verifier was not expected in this test",
      );
    },
    resolveResearchBillingEvidence: async () => {
      throw new Error(
        "research evidence verifier was not expected in this test",
      );
    },
  });

  beforeAll(async () => {
    process.env.INTERNAL_JOB_TOKEN =
      "consumer-runtime-fixture-token-012345678901234567890123456789";
    process.env.INTERNAL_JOB_SCOPES = "intelligence.jobs.run";
    await client.exec(`
      create table identity_workspaces (id uuid primary key, owner_user_id uuid not null);
      create table identity_memberships (id uuid primary key, workspace_id uuid not null, user_id uuid not null);
      create table billing_accounts (id uuid primary key, owner_actor_id text not null);
      create table billing_workspace_links (
        id uuid primary key, account_id uuid not null, workspace_id text not null,
        ownership_version text not null, state varchar(24) not null, created_at timestamptz not null default now()
      );
      create table billing_operations (
        id uuid primary key, account_id uuid not null, workspace_id text not null,
        actor_id text not null, action varchar(64) not null, state varchar(32) not null,
        units bigint not null, evidence_version integer not null default 0,
        reconciliation_reason text, created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      insert into identity_workspaces(id,owner_user_id) values('${workspaceId}','${actorId}');
      insert into identity_memberships(id,workspace_id,user_id) values('${membershipId}','${workspaceId}','${actorId}');
      insert into billing_accounts(id,owner_actor_id) values('${accountId}','${actorId}');
      insert into billing_workspace_links(id,account_id,workspace_id,ownership_version,state)
        values('${linkId}','${accountId}','${workspaceId}','${actorId}','active');
    `);
  });

  afterAll(async () => {
    await client.close();
    if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
    else process.env.INTERNAL_JOB_TOKEN = previousToken;
    if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
    else process.env.INTERNAL_JOB_SCOPES = previousScopes;
  });

  it("resolves the real Identity scope and passes the caller-owned transaction boundary", async () => {
    let transactionCount = 0;
    const context = await rawDb.transaction(async (tx) => {
      transactionCount += 1;
      return runtime.resolveContext(tx as unknown as AppTx, {
        kind: "identity",
        actor,
        workspaceId,
      });
    });
    expect(transactionCount).toBe(1);
    expect(context).toEqual({
      actorId,
      workspaceId,
      role: "owner",
      membershipVersion: membershipId,
      ownershipVersion: actorId,
    });
  });

  it("rejects a revoked membership on the supplied transaction", async () => {
    await client.query("delete from identity_memberships where id=$1", [
      membershipId,
    ]);
    await expect(
      rawDb.transaction((tx) =>
        runtime.resolveContext(tx as unknown as AppTx, {
          kind: "identity",
          actor,
          workspaceId,
        }),
      ),
    ).rejects.toSatisfy(errorCode("FORBIDDEN"));
  });

  it("resolves a genuine service context and derives membership versions from Identity rows", async () => {
    await client.query(
      "insert into identity_memberships(id,workspace_id,user_id) values($1,$2,$3)",
      [membershipId, workspaceId, actorId],
    );
    const serviceContext = {
      workspaceId,
      initiatorUserId: actorId,
      role: "owner",
      service: serviceCapabilityForCli("intelligence.jobs.run"),
    } as ServiceWorkspaceContext;
    const context = await rawDb.transaction((tx) =>
      runtime.resolveContext(tx as unknown as AppTx, {
        kind: "service",
        context: serviceContext,
      }),
    );
    expect(context).toEqual({
      actorId,
      workspaceId,
      role: "owner",
      membershipVersion: membershipId,
      ownershipVersion: actorId,
    });
  });

  it("looks up an old reservation after the workspace funding link is replaced", async () => {
    await client.exec(`
      insert into billing_accounts(id,owner_actor_id) values('${replacementAccountId}','${actorId}');
      update billing_workspace_links set state='closed' where id='${linkId}';
      insert into billing_workspace_links(id,account_id,workspace_id,ownership_version,state)
        values('${replacementLinkId}','${replacementAccountId}','${workspaceId}','${actorId}','active');
      insert into billing_operations(id,account_id,workspace_id,actor_id,action,state,units)
        values('${operationId}','${accountId}','${workspaceId}','${actorId}','creative.static','reserved',4);
    `);
    const result = await rawDb.transaction((tx) =>
      runtime.lookupGenerationReservation(
        tx as unknown as AppTx,
        { kind: "identity", actor, workspaceId },
        operationId,
      ),
    );
    expect(result).toMatchObject({
      operationId,
      action: "creative.static",
      state: "reserved",
      units: "4",
    });
    expect(result).not.toHaveProperty("accountId");
  });
});
