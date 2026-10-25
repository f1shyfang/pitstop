import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  BillingAuthorizationPort,
  BillingDatabase,
} from "../application/credit-ledger";
import {
  createResearchBillingAdapter,
  type ResearchBillingEvidence,
} from "./research-billing-adapter";

const accountId = "30000000-0000-4000-8000-000000000001";
const workspace = "30000000-0000-4000-8000-000000000002";
const linkId = "30000000-0000-4000-8000-000000000003";
const actor = "30000000-0000-4000-8000-000000000004";
const jobOne = "30000000-0000-4000-8000-000000000005";
const jobTwo = "30000000-0000-4000-8000-000000000006";
const lot = "30000000-0000-4000-8000-000000000007";
const context = {
  workspaceId: workspace,
  actorId: actor,
  role: "owner" as const,
  membershipVersion: "30000000-0000-4000-8000-000000000008",
  ownershipVersion: actor,
};

describe("Research Billing production adapter over PGlite", () => {
  const client = new PGlite();
  const db = drizzle(client) as unknown as BillingDatabase;
  const previousToken = process.env.INTERNAL_JOB_TOKEN;
  const previousScopes = process.env.INTERNAL_JOB_SCOPES;
  const proofs = new Map<string, ResearchBillingEvidence>();
  const authorization: BillingAuthorizationPort = {
    lockAuthorizedBillingScope: async () => ({
      accountId,
      linkId,
      linkVersion: "1",
    }),
    authorizeOperation: async () => {},
    assertEntitled: async () => {},
    authorizeSettlement: async () => {
      throw new Error("adapter must replace arbitrary settlement authority");
    },
  };
  const adapter = createResearchBillingAdapter({
    authorization,
    currentContext: async (tx, identity) => {
      const member = await tx.execute(sql`
        select id from identity_memberships
        where workspace_id=${identity.workspaceId} and user_id=${identity.actorId}`);
      if (rows(member).length !== 1)
        throw new Error("test identity membership is required");
      return context;
    },
    resolveResearchBillingEvidence: async (_tx, input, capability) => {
      expect(capability.purpose).toBe("intelligence.jobs.run");
      const evidence = proofs.get(input.reservationId);
      if (!evidence) return null;
      if (
        input.usageReference &&
        input.usageReference !== evidence.providerRequestId
      )
        return null;
      return evidence;
    },
  });

  beforeAll(async () => {
    process.env.INTERNAL_JOB_TOKEN =
      "research-adapter-fixture-token-012345678901234567890123456789";
    process.env.INTERNAL_JOB_SCOPES = "intelligence.jobs.run";
    await client.exec(await readFile("drizzle/0010_billing.sql", "utf8"));
    await client.exec(`
      create table identity_workspaces(id uuid primary key, owner_user_id uuid not null);
      create table identity_memberships(id uuid primary key, workspace_id uuid not null, user_id uuid not null);
      create table identity_audit_events(
        id uuid primary key default gen_random_uuid(),workspace_id uuid not null,actor_user_id uuid,
        actor_kind varchar(8) not null,action varchar(100) not null,target_type varchar(40) not null,
        target_id varchar(120) not null,metadata jsonb not null default '{}',created_at timestamptz not null default now()
      );
      insert into identity_workspaces values ('${workspace}','${actor}');
      insert into identity_memberships values ('${context.membershipVersion}','${workspace}','${actor}');
      insert into billing_accounts(id,owner_actor_id) values ('${accountId}','${actor}');
      insert into billing_workspace_links(id,account_id,workspace_id,ownership_version,state)
        values ('${linkId}','${accountId}','${workspace}','${actor}','active');
      insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at)
      values ('research-test',
        '{"features":{"research":true},"pricedActions":{"intelligence.research":{"feature":"research","units":"4","inputSchema":{"type":"object","properties":{"actorId":{"type":"string","minLength":1,"maxLength":80},"jobId":{"type":"string","minLength":1,"maxLength":80},"provider":{"type":"string","minLength":1,"maxLength":80},"purpose":{"type":"string","minLength":1,"maxLength":80,"enum":["competitor_ads","customer_sources","trend_sources","customer_analysis","trends"]},"workspaceId":{"type":"string","minLength":1,"maxLength":80}},"required":["actorId","jobId","provider","purpose","workspaceId"],"additionalProperties":false},"outputPolicy":{"mode":"fixed","outputCount":1}}}}',
        'fixture-hash','reviewer',now(),now());
      insert into billing_subscriptions(account_id,provider,status,catalog_version,paid_period_start,paid_period_end)
        values ('${accountId}','stripe','active','research-test',now()-interval '1 day',now()+interval '30 days');
      insert into billing_credit_lots(id,account_id,origin_kind,origin_key,grant_period,units,available)
        values ('${lot}','${accountId}','subscription','invoice-research','2026-10',12,12);
    `);
  });
  afterAll(async () => {
    await client.close();
    if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
    else process.env.INTERNAL_JOB_TOKEN = previousToken;
    if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
    else process.env.INTERNAL_JOB_SCOPES = previousScopes;
  });

  it("reserves, captures, and releases through the actual ledger in the caller transaction", async () => {
    const reservation = await db.transaction((tx) =>
      adapter.reserve(tx, {
        jobId: jobOne,
        workspaceId: workspace,
        actorId: actor,
        provider: "tavily",
        purpose: "customer_sources",
      }),
    );
    expect(reservation).toMatchObject({ billable: true });
    const reserved = await client.query<{
      available: string;
      reserved: string;
    }>(
      `select available::text,reserved::text from billing_credit_lots where id='${lot}'`,
    );
    expect(reserved.rows[0]).toEqual({ available: "8", reserved: "4" });

    proofs.set(reservation.reservationId, {
      operationId: reservation.reservationId,
      workspaceId: workspace,
      initiatorUserId: actor,
      providerRequestId: "research-provider-request-one",
      jobId: jobOne,
      evidenceId: "30000000-0000-4000-8000-000000000009",
      outcome: "billable",
      leaseToken: "lease-one",
      fenceVersion: 1,
      units: "1",
      provider: "tavily",
      purpose: "customer_sources",
    });
    await db.transaction((tx) =>
      adapter.capture(
        tx,
        reservation.reservationId,
        "research-provider-request-one",
      ),
    );

    const second = await db.transaction((tx) =>
      adapter.reserve(tx, {
        jobId: jobTwo,
        workspaceId: workspace,
        actorId: actor,
        provider: "tavily",
        purpose: "customer_sources",
      }),
    );
    proofs.set(second.reservationId, {
      operationId: second.reservationId,
      workspaceId: workspace,
      initiatorUserId: actor,
      providerRequestId: "research-provider-request-two",
      jobId: jobTwo,
      evidenceId: "30000000-0000-4000-8000-000000000010",
      outcome: "zero_capture",
      reason: "cancelled",
      leaseToken: "lease-two",
      fenceVersion: 2,
      provider: "tavily",
      purpose: "customer_sources",
    });
    await db.transaction((tx) =>
      adapter.capture(
        tx,
        second.reservationId,
        "research-provider-request-two",
      ),
    );
    const balances = await client.query<{
      available: string;
      reserved: string;
      captured: string;
    }>(
      `select available::text,reserved::text,captured::text from billing_credit_lots where id='${lot}'`,
    );
    expect(balances.rows[0]).toEqual({
      available: "8",
      reserved: "0",
      captured: "4",
    });
    const audit = await client.query<{ count: string }>(
      "select count(*)::text count from identity_audit_events where action='billing.research.credits_settled'",
    );
    expect(audit.rows[0]?.count).toBe("2");
  });
});

function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}
