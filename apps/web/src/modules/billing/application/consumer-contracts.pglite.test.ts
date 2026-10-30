import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BillingError } from "../domain/contracts";
import {
  createResearchUsageBillingPort,
  issueConfiguredActionQuoteInTransaction,
  issueGenerationQuoteInTransaction,
  lookupGenerationReservationInTransaction,
  resolveAnalyticsEntitlementInTransaction,
} from "./consumer-contracts";
import type { BillingDatabase } from "./credit-ledger";

const accountId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "10000000-0000-4000-8000-000000000002";
const actorId = "10000000-0000-4000-8000-000000000003";
const foreignWorkspaceId = "10000000-0000-4000-8000-000000000004";
const context = {
  actorId,
  workspaceId,
  role: "owner" as const,
  membershipVersion: "membership:v1",
  ownershipVersion: "ownership:v1",
};

function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}

describe("transactional consumer billing contracts", () => {
  const client = new PGlite();
  const rawDb = drizzle(client);
  const db = rawDb as unknown as BillingDatabase;
  let authorized = true;
  let linkId = "";
  const authorization = {
    lockAuthorizedBillingScope: async (_tx: unknown, input: typeof context) => {
      if (!authorized)
        throw new BillingError("FORBIDDEN", "Membership fence rejected");
      return {
        accountId,
        linkId,
        linkVersion: input.ownershipVersion,
      };
    },
    authorizeOperation: async (_tx: unknown, input: typeof context) => {
      if (!authorized || input.workspaceId !== workspaceId)
        throw new BillingError("FORBIDDEN", "Membership fence rejected");
    },
    authorizeWorkspaceMemberForOperationLookup: async (
      _tx: unknown,
      input: typeof context,
    ) => {
      if (!authorized || input.workspaceId !== workspaceId)
        throw new BillingError("FORBIDDEN", "Membership fence rejected");
    },
  };

  beforeAll(async () => {
    await client.exec(await readFile("drizzle/0010_billing.sql", "utf8"));
    await rawDb.execute(
      sql`insert into billing_accounts(id,owner_actor_id) values(${accountId},${actorId})`,
    );
    const [link] = rows<{ id: string }>(
      await rawDb.execute(sql`
      insert into billing_workspace_links(account_id,workspace_id,ownership_version,state)
      values(${accountId},${workspaceId},'ownership:v1','active') returning id
    `),
    );
    linkId = link.id;
    await rawDb.execute(sql`
      insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at)
      values('consumer-contract-approved',${JSON.stringify({
        features: {
          generation_static: true,
          intelligence_research: true,
          planning_relay: true,
          analytics: true,
        },
        generationActions: {
          "creative.static": {
            feature: "generation_static",
            units: "17",
            inputSchema: {
              type: "object",
              properties: {
                prompt: { type: "string", minLength: 1, maxLength: 1000 },
              },
              required: ["prompt"],
              additionalProperties: false,
            },
            outputPolicy: { mode: "fixed", outputCount: 1 },
          },
        },
        pricedActions: {
          "intelligence.research": {
            feature: "intelligence_research",
            units: "29",
            inputSchema: {
              type: "object",
              properties: {
                actorId: { type: "string", minLength: 1, maxLength: 80 },
                jobId: { type: "string", minLength: 1, maxLength: 80 },
                provider: { type: "string", minLength: 1, maxLength: 80 },
                purpose: { type: "string", minLength: 1, maxLength: 128 },
                workspaceId: { type: "string", minLength: 1, maxLength: 80 },
              },
              required: [
                "actorId",
                "jobId",
                "provider",
                "purpose",
                "workspaceId",
              ],
              additionalProperties: false,
            },
            outputPolicy: { mode: "fixed", outputCount: 1 },
          },
          "planning.relay": {
            feature: "planning_relay",
            units: "13",
            inputSchema: {
              type: "object",
              properties: {
                prompt: { type: "string", minLength: 1, maxLength: 1000 },
              },
              required: ["prompt"],
              additionalProperties: false,
            },
            outputPolicy: { mode: "fixed", outputCount: 1 },
          },
        },
      })}::jsonb,'approved-source-hash','catalog-reviewer',now(),now())
    `);
    await rawDb.execute(sql`
      insert into billing_subscriptions(account_id,provider,status,catalog_version,paid_period_start,paid_period_end)
      values(${accountId},'test','active','consumer-contract-approved',now()-interval '1 day',now()+interval '30 days')
    `);
  });

  afterAll(async () => {
    await client.close();
  });

  it("persists the approved quote fields, normalized input hash, scope, and bounded expiry", async () => {
    const quote = await db.transaction((tx) =>
      issueGenerationQuoteInTransaction(tx, authorization, context, {
        action: "creative.static",
        inputs: { prompt: "A blue bird" },
      }),
    );
    const [stored] = rows<{
      account_id: string;
      workspace_id: string;
      link_id: string;
      actor_id: string;
      action: string;
      input_hash: string;
      catalog_version: string;
      units: string;
      expires_at: Date | string;
    }>(
      await rawDb.execute(sql`
        select account_id,workspace_id,link_id,actor_id,action,input_hash,catalog_version,units::text,expires_at
        from billing_quotes where id=${quote.quoteId}
      `),
    );
    expect(quote.canonicalInputs).toBe('{"prompt":"A blue bird"}');
    expect(quote.canonicalPayload).toBe(quote.canonicalInputs);
    expect(quote.inputHash).toMatch(/^[a-f0-9]{64}$/);
    expect(stored).toMatchObject({
      account_id: accountId,
      workspace_id: workspaceId,
      link_id: linkId,
      actor_id: actorId,
      action: "creative.static",
      input_hash: quote.inputHash,
      catalog_version: "consumer-contract-approved",
      units: "17",
    });
    expect(new Date(stored.expires_at).getTime()).toBeGreaterThan(Date.now());
    expect(new Date(stored.expires_at).getTime()).toBeLessThanOrEqual(
      Date.now() + 5 * 60 * 1000 + 1000,
    );
  });

  it("fails closed until outbound has an approved price and accepts only content-free quote inputs", async () => {
    const quoteInput = {
      action: "creative.outbound_generation" as const,
      inputs: { mode: "connection_request", operation: "whole_set" },
    };
    await expect(
      db.transaction((tx) =>
        issueConfiguredActionQuoteInTransaction(
          tx,
          authorization,
          context,
          quoteInput,
        ),
      ),
    ).rejects.toMatchObject({ code: "CONFIGURATION_UNAVAILABLE" });

    await rawDb.execute(sql`
      update billing_catalog_versions
      set snapshot=jsonb_set(
        jsonb_set(snapshot,'{pricedActions,creative.outbound_generation}',
        ${JSON.stringify({
          feature: "generation_outbound",
          units: "41",
          inputSchema: {
            type: "object",
            properties: {
              mode: {
                type: "string",
                minLength: 1,
                maxLength: 32,
                enum: ["connection_request", "existing_connection"],
              },
              operation: {
                type: "string",
                minLength: 1,
                maxLength: 16,
                enum: ["whole_set", "slot"],
              },
            },
            required: ["mode", "operation"],
            additionalProperties: false,
          },
          outputPolicy: { mode: "fixed", outputCount: 1 },
        })}::jsonb, true),
        '{features,generation_outbound}','true'::jsonb,true)
      where version='consumer-contract-approved'
    `);
    const quote = await db.transaction((tx) =>
      issueConfiguredActionQuoteInTransaction(
        tx,
        authorization,
        context,
        quoteInput,
      ),
    );
    expect(quote).toMatchObject({
      action: "creative.outbound_generation",
      units: "41",
    });
    await expect(
      db.transaction((tx) =>
        issueConfiguredActionQuoteInTransaction(tx, authorization, context, {
          ...quoteInput,
          inputs: {
            ...quoteInput.inputs,
            requestId: "20000000-0000-4000-8000-000000000099",
            message: "recipient copy must not enter Billing inputs",
          },
        }),
      ),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("fails closed when the approved catalog has no price for the action", async () => {
    await expect(
      db.transaction((tx) =>
        issueGenerationQuoteInTransaction(tx, authorization, context, {
          action: "creative.video",
          inputs: { prompt: "A blue bird" },
        }),
      ),
    ).rejects.toMatchObject({ code: "CONFIGURATION_UNAVAILABLE" });
    const [{ count }] = rows<{ count: string }>(
      await rawDb.execute(
        sql`select count(*)::text as count from billing_quotes where action='creative.static'`,
      ),
    );
    expect(count).toBe("1");
  });

  it("rejects variants outside the approved fixed-output input schema", async () => {
    await expect(
      db.transaction((tx) =>
        issueGenerationQuoteInTransaction(tx, authorization, context, {
          action: "creative.static",
          inputs: { prompt: "A blue bird", variants: 2 },
        }),
      ),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("issues configured Research and Planning quotes from the approved action registry", async () => {
    const [research, relay] = await db.transaction(async (tx) =>
      Promise.all([
        issueConfiguredActionQuoteInTransaction(tx, authorization, context, {
          action: "intelligence.research",
          inputs: {
            actorId,
            jobId: "30000000-0000-4000-8000-000000000002",
            provider: "tavily",
            purpose: "customer_sources",
            workspaceId,
          },
        }),
        issueConfiguredActionQuoteInTransaction(tx, authorization, context, {
          action: "planning.relay",
          inputs: { prompt: "Plan the work" },
        }),
      ]),
    );
    expect(research).toMatchObject({
      action: "intelligence.research",
      units: "29",
    });
    expect(relay).toMatchObject({ action: "planning.relay", units: "13" });
  });

  it("rejects prototype-named input keys against an empty approved property map", async () => {
    await rawDb.execute(sql`
      update billing_catalog_versions
      set snapshot=jsonb_set(snapshot,'{pricedActions,planning.relay,inputSchema}',
        '{"type":"object","properties":{},"required":[],"additionalProperties":false}'::jsonb)
      where version='consumer-contract-approved'
    `);
    for (const raw of [
      '{"toString":true}',
      '{"constructor":true}',
      '{"__proto__":true}',
    ]) {
      await expect(
        db.transaction((tx) =>
          issueConfiguredActionQuoteInTransaction(tx, authorization, context, {
            action: "planning.relay",
            inputs: JSON.parse(raw) as Record<string, unknown>,
          }),
        ),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }
  });

  it("binds Research job intent and uses the supplied transaction for reserve and trusted settlement", async () => {
    const jobId = "30000000-0000-4000-8000-000000000001";
    let evidenceOutcome: "usage" | "zero_capture" | "ambiguous" = "usage";
    let zeroCaptureReason: "stale" | "cancelled" = "cancelled";
    let capturedEvidence: unknown;
    let releasedEvidence: unknown;
    let reconciledReservationId: string | undefined;
    const researchPort = createResearchUsageBillingPort({
      authorization,
      resolveAuthorizedContext: async (_tx, identity) => ({
        ...context,
        workspaceId: identity.workspaceId,
        actorId: identity.actorId,
      }),
      reserveCredits: async (tx, command) => {
        const [inserted] = rows<{ id: string }>(
          await tx.execute(sql`
            insert into billing_operations(account_id,workspace_id,actor_id,action,idempotency_key,payload_hash,state,quote_id,units)
            values(${accountId},${command.workspaceId},${command.actorId},${command.action},${command.jobId},
              ${command.inputHash},'reserved',${command.quoteId},${command.units}) returning id
          `),
        );
        return { reservationId: inserted.id, billable: true };
      },
      settlement: {
        resolveUsageEvidence: async (_tx, reservationId, usageReference) => ({
          reservationId,
          operationId: reservationId,
          jobId,
          workspaceId,
          actorId,
          provider: "tavily",
          purpose: "customer_sources",
          usageReference,
          evidenceId: "evidence:research:1",
          authority: "provider-verifier",
          outcome: evidenceOutcome,
          zeroCaptureReason:
            evidenceOutcome === "zero_capture" ? zeroCaptureReason : undefined,
          actualUsage: "provider-metered",
          proof: { verified: true },
        }),
        capture: async (_tx, evidence) => {
          capturedEvidence = evidence;
        },
        resolveNonDispatchEvidence: async (_tx, reservationId) => ({
          reservationId,
          operationId: reservationId,
          jobId,
          workspaceId,
          actorId,
          provider: "tavily",
          purpose: "customer_sources",
          evidenceId: "evidence:research:no-dispatch",
          authority: "provider-verifier",
          outcome: "verified_not_dispatched" as const,
          proof: { verified: true },
        }),
        release: async (_tx, evidence, outcome) => {
          releasedEvidence = { evidence, outcome };
        },
        reconcile: async (_tx, reservationId) => {
          reconciledReservationId = reservationId;
          return "unknown";
        },
      },
    });
    const request = {
      jobId,
      workspaceId,
      actorId,
      provider: "tavily",
      purpose: "customer_sources" as const,
    };
    const first = await db.transaction((tx) =>
      researchPort.reserve(tx, request),
    );
    const countAfterFirst = rows<{ count: string }>(
      await rawDb.execute(
        sql`select count(*)::text as count from billing_quotes where action='intelligence.research'`,
      ),
    )[0].count;
    const replay = await db.transaction((tx) =>
      researchPort.reserve(tx, request),
    );
    const countAfterReplay = rows<{ count: string }>(
      await rawDb.execute(
        sql`select count(*)::text as count from billing_quotes where action='intelligence.research'`,
      ),
    )[0].count;
    expect(first).toMatchObject({
      billable: true,
    });
    expect(replay).toMatchObject({
      reservationId: first.reservationId,
      billable: true,
    });
    expect(Number(countAfterFirst)).toBeGreaterThan(0);
    expect(countAfterReplay).toBe(countAfterFirst);
    await rawDb.execute(sql`
      update billing_catalog_versions
      set snapshot=jsonb_set(snapshot,'{pricedActions,intelligence.research,units}','"31"'::jsonb)
      where version='consumer-contract-approved'
    `);
    const afterRateChange = await db.transaction((tx) =>
      researchPort.reserve(tx, request),
    );
    expect(afterRateChange).toMatchObject({
      reservationId: first.reservationId,
      billable: true,
    });
    await expect(
      db.transaction((tx) =>
        researchPort.reserve(tx, { ...request, purpose: "trends" }),
      ),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    await expect(
      db.transaction((tx) =>
        researchPort.reserve(tx, { ...request, provider: "meta" }),
      ),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    await expect(
      researchPort.capture(
        { execute: async () => [] },
        first.reservationId,
        "usage-ref-1",
      ),
    ).resolves.toBeUndefined();
    expect(capturedEvidence).toMatchObject({
      outcome: "usage",
      purpose: "customer_sources",
      proof: { verified: true },
    });
    evidenceOutcome = "zero_capture";
    await expect(
      researchPort.capture(
        { execute: async () => [] },
        first.reservationId,
        "usage-ref-cancelled",
      ),
    ).resolves.toBeUndefined();
    expect(capturedEvidence).toMatchObject({
      outcome: "zero_capture",
      zeroCaptureReason: "cancelled",
    });
    zeroCaptureReason = "stale";
    await expect(
      researchPort.capture(
        { execute: async () => [] },
        first.reservationId,
        "usage-ref-stale",
      ),
    ).resolves.toBeUndefined();
    expect(capturedEvidence).toMatchObject({ zeroCaptureReason: "stale" });
    evidenceOutcome = "ambiguous";
    await expect(
      researchPort.capture(
        { execute: async () => [] },
        first.reservationId,
        "usage-ref-ambiguous",
      ),
    ).resolves.toBeUndefined();
    expect(reconciledReservationId).toBe(first.reservationId);
    await expect(
      researchPort.release(
        { execute: async () => [] },
        first.reservationId,
        "verified_not_dispatched",
      ),
    ).resolves.toBeUndefined();
    expect(releasedEvidence).toMatchObject({
      outcome: "verified_not_dispatched",
      evidence: { proof: { verified: true } },
    });
    await expect(
      researchPort.reconcile({ execute: async () => [] }, first.reservationId),
    ).resolves.toBe("unknown");
  });

  it("keeps original-workspace lookup after unlink, hides foreign workspaces, and requires current membership", async () => {
    const operationId = "20000000-0000-4000-8000-000000000001";
    const sameWorkspaceOperationId = "20000000-0000-4000-8000-000000000002";
    await rawDb.execute(sql`
      insert into billing_operations(id,account_id,workspace_id,actor_id,action,idempotency_key,payload_hash,state,units)
      values(${operationId},${accountId},${foreignWorkspaceId},${actorId},'creative.static','consumer-lookup-0001','hash','captured',17)
    `);
    await rawDb.execute(sql`
      insert into billing_operations(id,account_id,workspace_id,actor_id,action,idempotency_key,payload_hash,state,units)
      values(${sameWorkspaceOperationId},${accountId},${workspaceId},${actorId},'creative.static','consumer-lookup-0002','hash','captured',17)
    `);
    await rawDb.execute(
      sql`update billing_workspace_links set state='closed' where id=${linkId}`,
    );
    await expect(
      db.transaction((tx) =>
        lookupGenerationReservationInTransaction(
          tx,
          authorization,
          context,
          sameWorkspaceOperationId,
        ),
      ),
    ).resolves.toMatchObject({
      operationId: sameWorkspaceOperationId,
      state: "captured",
    });
    await expect(
      db.transaction((tx) =>
        lookupGenerationReservationInTransaction(
          tx,
          authorization,
          context,
          operationId,
        ),
      ),
    ).resolves.toBeNull();
    authorized = false;
    await expect(
      db.transaction((tx) =>
        lookupGenerationReservationInTransaction(
          tx,
          authorization,
          context,
          operationId,
        ),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    authorized = true;
  });

  it("returns analytics policy version with the current paid period and preserves unknown as unavailable", async () => {
    const decision = await db.transaction((tx) =>
      resolveAnalyticsEntitlementInTransaction(tx, authorization, context),
    );
    expect(decision).toMatchObject({
      decision: "allowed",
      reason: "approved",
      policyVersion: expect.stringMatching(/^consumer-contract-approved@/),
    });
    expect(decision.effectiveAt).toBeTruthy();

    await rawDb.execute(sql`
      update billing_catalog_versions set snapshot=${JSON.stringify({ features: {} })}::jsonb
      where version='consumer-contract-approved'
    `);
    const unavailable = await db.transaction((tx) =>
      resolveAnalyticsEntitlementInTransaction(tx, authorization, context),
    );
    expect(unavailable).toMatchObject({
      decision: "unavailable",
      reason: "approved_analytics_mapping_missing",
      policyVersion: expect.stringMatching(/^consumer-contract-approved@/),
    });
  });
});
