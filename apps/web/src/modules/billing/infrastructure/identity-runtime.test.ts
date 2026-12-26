import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth/actor", () => ({ requireActor: vi.fn() }));
vi.mock("@/lib/auth/workspace", () => ({ withWorkspaceMutation: vi.fn() }));
vi.mock("@/lib/api/route", () => ({ guardMutation: vi.fn() }));

import type { Actor } from "@/lib/auth/actor";
import type { AppDb, AppTx } from "@/lib/db";
import { readReferralSummary } from "../application/queries";
import {
  configureBillingHttp,
  mutateBilling,
  readBilling,
} from "../presentation/http";
import { createBillingIdentityRuntime } from "./identity-runtime";

const actorId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000001";
const membershipId = "30000000-0000-4000-8000-000000000001";
function resultRows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}

describe("Billing Identity runtime adapter with a PostgreSQL engine", () => {
  const client = new PGlite();
  const rawDb = drizzle(client);
  let actor = { userId: actorId } as Actor;
  const runtime = createBillingIdentityRuntime({
    database: () => rawDb as unknown as AppDb,
    actor: async () => actor,
    guardMutation: () => {},
    withWorkspaceMutation: async <T>(
      currentActor: Actor,
      requestedWorkspace: string,
      required: "member" | "owner",
      run: (
        tx: AppTx,
        context: {
          workspaceId: string;
          actor: Actor;
          role: "owner" | "member";
        },
      ) => Promise<T>,
    ) =>
      rawDb.transaction(async (tx) => {
        await tx.execute(sql`
          select id from identity_workspaces where id=${requestedWorkspace}::uuid for update
        `);
        const [workspace] = resultRows<{ id: string; owner_user_id: string }>(
          await tx.execute(sql`
          select id,owner_user_id from identity_workspaces where id=${requestedWorkspace}::uuid
        `),
        );
        const [membership] = resultRows<{ id: string }>(
          await tx.execute(sql`
          select id from identity_memberships
          where workspace_id=${requestedWorkspace}::uuid and user_id=${currentActor.userId}::uuid
        `),
        );
        if (!workspace || !membership)
          throw new Error("workspace access denied");
        const role =
          workspace.owner_user_id === currentActor.userId ? "owner" : "member";
        if (required === "owner" && role !== "owner")
          throw new Error("owner required");
        return run(tx as unknown as AppTx, {
          workspaceId: workspace.id,
          actor: currentActor,
          role,
        });
      }),
  });

  beforeAll(async () => {
    await client.exec(`
      create table identity_workspaces (id uuid primary key, owner_user_id uuid not null);
      create table identity_memberships (id uuid primary key, workspace_id uuid not null, user_id uuid not null);
      create table identity_audit_events (
        id uuid primary key default gen_random_uuid(), workspace_id uuid not null,
        actor_user_id uuid, actor_kind varchar(8) not null, action varchar(100) not null,
        target_type varchar(40) not null, target_id varchar(120) not null,
        metadata jsonb not null default '{}', created_at timestamptz not null default now()
      );
      create table billing_accounts (
        id uuid primary key default gen_random_uuid(), owner_actor_id text not null,
        state varchar(24) not null default 'active', financial_hold boolean not null default false,
        version integer not null default 1, created_at timestamptz not null default now()
      );
      create table billing_workspace_links (
        id uuid primary key default gen_random_uuid(), account_id uuid not null,
        workspace_id text not null, ownership_version text not null, state varchar(24) not null,
        created_at timestamptz not null default now()
      );
      create table billing_credit_lots (
        id uuid primary key default gen_random_uuid(), account_id uuid not null,
        available bigint not null default 0, reserved bigint not null default 0,
        expires_at timestamptz
      );
      create table billing_subscriptions (
        id uuid primary key default gen_random_uuid(), account_id uuid not null,
        status varchar(32) not null, catalog_version varchar(80) not null,
        paid_period_start timestamptz, paid_period_end timestamptz,
        updated_at timestamptz not null default now()
      );
      create table billing_catalog_versions (
        id uuid primary key default gen_random_uuid(), version varchar(80) unique not null,
        snapshot jsonb not null, approved_by text, approved_at timestamptz,
        enabled_at timestamptz, created_at timestamptz not null default now()
      );
      create table billing_occupancy (
        id uuid primary key default gen_random_uuid(), workspace_id text not null,
        account_id uuid, meter varchar(48) not null, used bigint not null default 0,
        reserved bigint not null default 0
      );
      create table billing_usage_buckets (
        id uuid primary key default gen_random_uuid(), scope_kind varchar(24) not null,
        scope_id text not null, meter varchar(48) not null, cap bigint not null,
        used bigint not null default 0, reserved bigint not null default 0,
        period_start timestamptz not null, period_end timestamptz not null
      );
      create table billing_ledger (
        id uuid primary key default gen_random_uuid(), account_id uuid not null,
        workspace_id text, event_kind varchar(40) not null, source_key text not null,
        units bigint not null, metadata jsonb not null default '{}',
        created_at timestamptz not null default now()
      );
      create table billing_feedback (
        id uuid primary key default gen_random_uuid(), workspace_id text not null,
        account_id uuid not null, actor_id text not null, category varchar(32) not null,
        message text not null default '', created_at timestamptz not null default now()
      );
      create table billing_referral_codes (
        id uuid primary key default gen_random_uuid(), referrer_actor_id text not null,
        state varchar(24) not null, created_at timestamptz not null default now()
      );
      create table billing_referral_attributions (
        id uuid primary key default gen_random_uuid(), referrer_actor_id text not null,
        referred_customer_id text not null, state varchar(24) not null
      );
      create table billing_referral_commissions (
        id uuid primary key default gen_random_uuid(), attribution_id uuid not null,
        currency varchar(3) not null, state varchar(24) not null,
        commission_minor bigint not null, reversed_minor bigint not null default 0
      );
      insert into identity_workspaces(id,owner_user_id) values('${workspaceId}','${actorId}');
      insert into identity_memberships(id,workspace_id,user_id) values('${membershipId}','${workspaceId}','${actorId}');
    `);
    configureBillingHttp(runtime);
  });

  afterAll(async () => client.close());

  it("authorizes a real route, seeds one scoped account, and persists feedback with audit", async () => {
    const resolved = await runtime.resolveWorkspace(
      new Request(`https://app.test/api/billing/${workspaceId}/summary`),
      workspaceId,
      "member",
    );
    await runtime.summary(resolved);
    const response = await readBilling(
      new Request(`https://app.test/api/billing/${workspaceId}/summary`),
      workspaceId,
      "summary",
    );
    const summary = (await response.json()) as {
      data?: {
        availability: { state: string };
        scope: string;
        credits: {
          available: string;
          expiredAvailable: string;
          reserved: string;
        };
      };
      error?: unknown;
    };
    expect(response.status, JSON.stringify(summary)).toBe(200);
    expect(summary.data?.availability).toEqual({ state: "configured" });
    expect(summary.data?.scope).toBe("account");
    expect(summary.data?.credits).toEqual({
      available: "0",
      expiredAvailable: "0",
      reserved: "0",
    });

    const account = resultRows<{ account_id: string }>(
      await rawDb.execute(sql`
        select account_id from billing_workspace_links where workspace_id=${workspaceId}
      `),
    )[0];
    await rawDb.execute(sql`
      insert into billing_catalog_versions(version,snapshot,approved_by,approved_at,enabled_at)
      values(
        'catalog-v1',
        '{"offers":[{"key":"pro","name":"Pro","description":"Pro plan","amountMinor":"9000","currency":"USD","interval":"month","features":["video"],"caps":{"video_creations":25},"providerPriceKey":"price_secret"},{"key":"starter","name":"Starter","description":"Starter plan","amountMinor":"0","currency":"USD","interval":"month","features":[],"caps":{}}]}'::jsonb,
        ${actorId},now()-interval '1 day',now()-interval '1 day'
      )
    `);
    await rawDb.execute(sql`
      insert into billing_subscriptions(account_id,status,catalog_version,paid_period_start,paid_period_end)
      values(${account.account_id},'active','catalog-v1',now()-interval '1 day',now()+interval '30 days')
    `);
    const catalogResponse = await readBilling(
      new Request(`https://app.test/api/billing/${workspaceId}/catalog`),
      workspaceId,
      "catalog",
    );
    const catalog = (await catalogResponse.json()) as {
      data: { offers: Array<Record<string, unknown>> };
    };
    expect(catalog.data.offers).toHaveLength(2);
    expect(catalog.data.offers[0]).not.toHaveProperty("providerPriceKey");
    await rawDb.execute(sql`
      insert into billing_credit_lots(account_id,available,reserved,expires_at) values
        (${account.account_id},120,0,null),
        (${account.account_id},50,0,now()-interval '1 day'),
        (${account.account_id},10,25,now()-interval '1 day')
    `);
    const balanceResponse = await readBilling(
      new Request(`https://app.test/api/billing/${workspaceId}/summary`),
      workspaceId,
      "summary",
    );
    const balance = (await balanceResponse.json()) as {
      data: {
        plan: {
          name: string;
          status: string;
          paidPeriodEnd: string | null;
        } | null;
        credits: {
          available: string;
          expiredAvailable: string;
          reserved: string;
        };
      };
    };
    expect(balance.data.credits).toEqual({
      available: "120",
      expiredAvailable: "60",
      reserved: "25",
    });
    expect(balance.data.plan).toEqual({
      name: "Plan details unavailable",
      status: "active",
      paidPeriodEnd: expect.any(String),
    });
    await expect(runtime.referralSummary(actorId)).rejects.toMatchObject({
      code: "CONFIGURATION_UNAVAILABLE",
    });

    const feedback = await mutateBilling(
      new Request(`https://app.test/api/billing/${workspaceId}/feedback`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ category: "not_ready", message: "Maybe later" }),
      }),
      workspaceId,
      "feedback",
    );
    expect(feedback.status).toBe(200);
    const saved = resultRows<{
      workspace_id: string;
      actor_id: string;
      category: string;
      message: string;
    }>(
      await rawDb.execute(sql`
      select workspace_id,actor_id,category,message from billing_feedback
    `),
    );
    expect(saved).toEqual([
      {
        workspace_id: workspaceId,
        actor_id: actorId,
        category: "not_ready",
        message: "Maybe later",
      },
    ]);
    const audit = resultRows<{ action: string; metadata: unknown }>(
      await rawDb.execute(sql`
      select action,metadata from identity_audit_events order by action
    `),
    );
    expect(audit.map((item) => item.action)).toEqual([
      "billing.account.created",
      "billing.feedback.created",
      "billing.workspace.linked",
    ]);
  });

  it("returns a non-linking safe summary for an unconfigured second workspace", async () => {
    const secondWorkspaceId = "20000000-0000-4000-8000-000000000004";
    const secondMembershipId = "30000000-0000-4000-8000-000000000004";
    const memberId = "10000000-0000-4000-8000-000000000004";
    const memberMembershipId = "30000000-0000-4000-8000-000000000005";
    await rawDb.execute(sql`
      insert into identity_workspaces(id,owner_user_id)
      values(${secondWorkspaceId},${actorId})
    `);
    await rawDb.execute(sql`
      insert into identity_memberships(id,workspace_id,user_id) values
        (${secondMembershipId},${secondWorkspaceId},${actorId}),
        (${memberMembershipId},${secondWorkspaceId},${memberId})
    `);
    const before = resultRows<{
      accounts: number;
      links: number;
      audits: number;
    }>(
      await rawDb.execute(sql`
        select
          (select count(*)::int from billing_accounts) as accounts,
          (select count(*)::int from billing_workspace_links) as links,
          (select count(*)::int from identity_audit_events) as audits
      `),
    )[0];
    const expectedCapabilities = [
      "creative.dispatch",
      "creative.static",
      "creative.video",
      "storage.write",
      "api.access",
    ].map((capability) => ({
      capability,
      decision: "unavailable",
      reason: "workspace_billing_unconfigured",
    }));

    const ownerResponse = await readBilling(
      new Request(`https://app.test/api/billing/${secondWorkspaceId}/summary`),
      secondWorkspaceId,
      "summary",
    );
    expect(ownerResponse.status).toBe(200);
    const ownerBody = (await ownerResponse.json()) as {
      data: Record<string, unknown>;
    };
    expect(ownerBody.data).toEqual({
      availability: {
        state: "unconfigured",
        reason: "workspace_billing_unconfigured",
      },
      scope: "workspace",
      plan: null,
      credits: null,
      capabilities: expectedCapabilities,
      asOf: expect.any(String),
    });
    for (const key of ["financialHold", "accountId", "linkId", "provider"])
      expect(ownerBody.data).not.toHaveProperty(key);
    await expect(
      runtime.resolveWorkspace(
        new Request(
          `https://app.test/api/billing/${secondWorkspaceId}/catalog`,
        ),
        secondWorkspaceId,
        "member",
      ),
    ).rejects.toMatchObject({ code: "CONFIGURATION_UNAVAILABLE" });

    actor = { userId: memberId } as Actor;
    const memberResponse = await readBilling(
      new Request(`https://app.test/api/billing/${secondWorkspaceId}/summary`),
      secondWorkspaceId,
      "summary",
    );
    expect(memberResponse.status).toBe(200);
    const memberBody = (await memberResponse.json()) as {
      data: Record<string, unknown>;
    };
    expect(Object.keys(memberBody.data).sort()).toEqual(
      Object.keys(ownerBody.data).sort(),
    );
    expect(memberBody.data).toMatchObject({
      availability: {
        state: "unconfigured",
        reason: "workspace_billing_unconfigured",
      },
      scope: "workspace",
      plan: null,
      credits: null,
      capabilities: expectedCapabilities,
      asOf: expect.any(String),
    });
    const after = resultRows<{
      accounts: number;
      links: number;
      audits: number;
    }>(
      await rawDb.execute(sql`
        select
          (select count(*)::int from billing_accounts) as accounts,
          (select count(*)::int from billing_workspace_links) as links,
          (select count(*)::int from identity_audit_events) as audits
      `),
    )[0];
    expect(after).toEqual(before);
    actor = { userId: actorId } as Actor;
  });

  it("returns a member workspace projection without account balances", async () => {
    const memberId = "10000000-0000-4000-8000-000000000002";
    const memberMembershipId = "30000000-0000-4000-8000-000000000002";
    await client.exec(`
      insert into identity_memberships(id,workspace_id,user_id)
      values('${memberMembershipId}','${workspaceId}','${memberId}');
      insert into billing_credit_lots(account_id,available,reserved)
      select account_id,900,25 from billing_workspace_links where workspace_id='${workspaceId}';
      insert into billing_occupancy(workspace_id,account_id,meter,used,reserved)
      select '${workspaceId}',account_id,'storage_bytes',17,3
      from billing_workspace_links where workspace_id='${workspaceId}';
      insert into billing_ledger(account_id,workspace_id,event_kind,source_key,units,metadata)
      select account_id,'${workspaceId}','capture','provider-secret-test',900,
        '{"providerPayload":"private"}'::jsonb
      from billing_workspace_links where workspace_id='${workspaceId}';
    `);
    actor = { userId: memberId } as Actor;
    const response = await readBilling(
      new Request(`https://app.test/api/billing/${workspaceId}/summary`),
      workspaceId,
      "summary",
    );
    expect(response.status).toBe(200);
    const result = (await response.json()) as {
      data: { scope: string; credits: unknown };
    };
    expect(result.data.scope).toBe("workspace");
    expect(result.data.credits).toBeNull();
    const usageResponse = await readBilling(
      new Request(`https://app.test/api/billing/${workspaceId}/usage`),
      workspaceId,
      "usage",
    );
    const usage = (await usageResponse.json()) as {
      data: {
        occupancy: Array<{ meter: string; used: string; reserved: string }>;
      };
    };
    expect(usage.data.occupancy).toEqual([
      { meter: "storage_bytes", used: "17", reserved: "3" },
    ]);
    const ledgerResponse = await readBilling(
      new Request(`https://app.test/api/billing/${workspaceId}/ledger`),
      workspaceId,
      "ledger",
    );
    const ledger = (await ledgerResponse.json()) as {
      data: { items: unknown[]; state: string };
    };
    expect(ledger.data).toEqual({
      items: [],
      nextCursor: null,
      state: "unavailable",
    });
  });

  it("keeps another billing account owner's finances out of a linked workspace-owner view", async () => {
    const otherOwnerId = "10000000-0000-4000-8000-000000000003";
    const otherWorkspaceId = "20000000-0000-4000-8000-000000000003";
    const otherMembershipId = "30000000-0000-4000-8000-000000000003";
    await client.exec(`
      insert into identity_workspaces(id,owner_user_id)
      values('${otherWorkspaceId}','${otherOwnerId}');
      insert into identity_memberships(id,workspace_id,user_id)
      values('${otherMembershipId}','${otherWorkspaceId}','${otherOwnerId}');
      insert into billing_workspace_links(account_id,workspace_id,ownership_version,state)
      select account_id,'${otherWorkspaceId}','${otherOwnerId}','active'
      from billing_workspace_links where workspace_id='${workspaceId}';
    `);
    actor = { userId: otherOwnerId } as Actor;
    const response = await readBilling(
      new Request(`https://app.test/api/billing/${otherWorkspaceId}/summary`),
      otherWorkspaceId,
      "summary",
    );
    expect(response.status).toBe(200);
    const summary = (await response.json()) as {
      data: { scope: string; credits: unknown };
    };
    expect(summary.data).toEqual(
      expect.objectContaining({ scope: "workspace", credits: null }),
    );
  });

  it("keeps referral commissions separated by currency", async () => {
    await client.exec(`
      insert into billing_referral_codes(referrer_actor_id,state)
      values('${actorId}','active');
      insert into billing_referral_attributions(referrer_actor_id,referred_customer_id,state)
      values('${actorId}','customer-a','qualified');
      insert into billing_referral_commissions(attribution_id,currency,state,commission_minor,reversed_minor)
      select id,'USD','accrued',500,50 from billing_referral_attributions where referred_customer_id='customer-a';
      insert into billing_referral_commissions(attribution_id,currency,state,commission_minor,reversed_minor)
      select id,'EUR','accrued',300,0 from billing_referral_attributions where referred_customer_id='customer-a';
    `);
    const summary = await readReferralSummary(
      rawDb as unknown as import("../application/queries").BillingQueryTx,
      actorId,
      true,
    );
    expect(summary.state).toBe("active");
    expect(summary.commissions).toEqual([
      {
        currency: "EUR",
        state: "accrued",
        commissionMinor: "300",
        reversedMinor: "0",
        count: 1,
      },
      {
        currency: "USD",
        state: "accrued",
        commissionMinor: "500",
        reversedMinor: "50",
        count: 1,
      },
    ]);
    expect("commissionsMinor" in summary).toBe(false);
  });

  it("keeps the provider effect runner unavailable until configured", async () => {
    await expect(runtime.runEffects(0)).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    await expect(runtime.runEffects(1)).rejects.toMatchObject({
      code: "CONFIGURATION_UNAVAILABLE",
    });
  });
});

it("never permits an unissued social reconciliation context to bypass membership", async () => {
  const { socialBillingIdentity } = await import("./identity-runtime");
  const execute = vi.fn();
  const id = {
    workspaceId,
    actorId,
    operationId: crypto.randomUUID(),
    reservationId: crypto.randomUUID(),
    evidenceId: crypto.randomUUID(),
  };
  await expect(
    socialBillingIdentity({ execute } as unknown as AppTx, {
      kind: "settle",
      id,
      proof:
        id as import("@/lib/jobs/social-reconciliation").SocialReconciliation,
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(execute).not.toHaveBeenCalled();
});
