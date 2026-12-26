import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import type { SocialRequestKey } from "@/modules/creative/social-posts/domain/contracts";
import { BillingError } from "../domain/contracts";
import {
  createResearchUsageBillingPort,
  createSocialBillingPort,
  issueConfiguredActionQuoteInTransaction,
  issueGenerationQuoteInTransaction,
  lookupGenerationReservationInTransaction,
  resolveAnalyticsEntitlementInTransaction,
  type SocialBillingEvidence,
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
  describe("social generation accounting", () => {
    const run = <T>(work: (tx: AppTx) => Promise<T>) =>
      rawDb.transaction((tx) => work(tx as unknown as AppTx));

    beforeAll(async () => {
      await client.exec(`create table social_receipts (
        id text primary key, reservation_id uuid not null, request_hash text not null, outcome text not null
      )`);
      const pricedActions = Object.fromEntries(
        ["prepare", "generate", "refine", "validate"].map((action) => [
          `creative.social.${action}`,
          {
            feature: "social",
            units: "5",
            inputSchema: {
              type: "object",
              additionalProperties: false,
              required: ["requestHash"],
              properties: {
                requestHash: { type: "string", minLength: 64, maxLength: 64 },
              },
            },
            outputPolicy: {
              mode: "fixed",
              outputCount: action === "generate" ? 3 : 1,
            },
          },
        ]),
      );
      await rawDb.execute(sql`
        insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at)
        values ('social-test',${JSON.stringify({ features: { social: true }, pricedActions })}::jsonb,'hash','reviewer',now(),now())
      `);
    });

    async function fixture() {
      const accountId = randomUUID();
      const workspaceId = randomUUID();
      const linkId = randomUUID();
      const key: SocialRequestKey = {
        actor: { userId: actorId } as SocialRequestKey["actor"],
        workspaceId,
        operationId: randomUUID(),
        purpose: "full",
        inputHash: "a".repeat(64),
        contextId: randomUUID(),
        use: "generation",
        target: null,
      };
      await rawDb.execute(
        sql`insert into billing_accounts(id,owner_actor_id) values(${accountId},${actorId})`,
      );
      await rawDb.execute(sql`
        insert into billing_workspace_links(id,account_id,workspace_id,ownership_version,state)
        values(${linkId},${accountId},${workspaceId},${context.ownershipVersion},'active')`);
      await rawDb.execute(sql`
        insert into billing_subscriptions(account_id,provider,status,catalog_version,paid_period_start,paid_period_end)
        values(${accountId},'test','active','social-test',now()-interval '1 day',now()+interval '1 day')`);
      await rawDb.execute(sql`
        insert into billing_credit_lots(account_id,origin_kind,origin_key,grant_period,units,available)
        values(${accountId},'plan','social','period',5,5)`);
      const port = createSocialBillingPort({
        resolveLookupContext: async () => ({ ...context, workspaceId }),
        authorization: {
          lockAuthorizedBillingScope: async () => ({
            accountId,
            linkId,
            linkVersion: context.ownershipVersion,
          }),
          authorizeOperation: async () => {},
          assertEntitled: async () => {},
          authorizeSettlement: async () => {
            throw new Error("Expected locked owner evidence");
          },
        },
        resolveEvidence: async (tx, id) =>
          rows<SocialBillingEvidence>(
            await tx.execute(sql`
          select id as "evidenceId",reservation_id as "reservationId",request_hash as "requestHash",outcome
          from social_receipts where id=${id} for update
        `),
          )[0] ?? null,
      });
      async function receipt(
        reservationId: string,
        requestHash: string,
        outcome: SocialBillingEvidence["outcome"],
      ) {
        const id = randomUUID();
        await rawDb.execute(
          sql`insert into social_receipts values(${id},${reservationId},${requestHash},${outcome})`,
        );
        return id;
      }
      async function balance() {
        return rows(
          await rawDb.execute(sql`
          select available::int,reserved::int,captured::int from billing_credit_lots where account_id=${accountId}
        `),
        )[0];
      }
      return { accountId, key, port, receipt, balance };
    }

    it.each([
      ["confirmed_failure", "released", "released"],
      ["delivered", "settled", "captured"],
    ] as const)(
      "reserves once and applies %s exactly once",
      async (outcome, state, event) => {
        const { key, port, receipt, balance } = await fixture();
        const quote = await run((tx) => port.quote(tx, key));
        const reserve = () => run((tx) => port.reserve(tx, key, quote.quoteId));
        const hold = await reserve();
        expect(await reserve()).toEqual(hold);
        expect(await balance()).toEqual({
          available: 0,
          reserved: 5,
          captured: 0,
        });
        expect(await run((tx) => port.lookup(tx, key))).toEqual({
          ...hold,
          state: "held",
        });
        const evidenceId = await receipt(
          hold.reservationId,
          quote.requestHash,
          outcome,
        );
        const finish = () =>
          run((tx) => port.finish(tx, key, hold, evidenceId));
        expect(await finish()).toBe(state);
        expect(await finish()).toBe(state);
        expect(await reserve()).toEqual(hold);
        expect(await run((tx) => port.lookup(tx, key))).toEqual({
          ...hold,
          state,
        });
        expect(await balance()).toEqual({
          available: state === "released" ? 5 : 0,
          reserved: 0,
          captured: state === "settled" ? 5 : 0,
        });
        expect(
          rows(
            await rawDb.execute(sql`
        select event_kind, units::int from billing_ledger where operation_id=${hold.reservationId} order by event_kind
      `),
          ),
        ).toEqual([
          { event_kind: event, units: 5 },
          { event_kind: "reserve", units: 5 },
        ]);
      },
    );

    it.each([
      ["inputSchema/properties/requestHash/enum", ["0".repeat(64)]],
      ["inputSchema/properties/requestHash/minLength", 0],
      ["inputSchema/properties/requestHash/maxLength", 65],
      ["inputSchema/required", []],
      ["inputSchema/additionalProperties", true],
      ["inputSchema/properties/extra", { type: "boolean" }],
      ["outputPolicy/outputCount", 1],
      ["outputPolicy/mode", "variable"],
    ] as const)(
      "rejects invalid social policy at %s in probe, quote and reserve",
      async (field, value) => {
        const { accountId, key, port, balance } = await fixture();
        const quote = await run((tx) => port.quote(tx, key));
        const version = randomUUID();
        const path = `pricedActions/creative.social.generate/${field}`;
        await rawDb.execute(sql`
        insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at)
        select ${version},jsonb_set(snapshot,string_to_array(${path},'/'),${JSON.stringify(value)}::jsonb),
          'test-hash','reviewer',now(),now()
        from billing_catalog_versions where version='social-test'
      `);
        await rawDb.execute(sql`
        update billing_subscriptions set catalog_version=${version} where account_id=${accountId}
      `);
        expect(await run((tx) => port.billing_social_actions(tx, key))).toEqual(
          [],
        );
        await expect(run((tx) => port.quote(tx, key))).rejects.toMatchObject({
          code: "CONFIGURATION_UNAVAILABLE",
        });
        await expect(
          run((tx) => port.reserve(tx, key, quote.quoteId)),
        ).rejects.toMatchObject({ code: "CONFIGURATION_UNAVAILABLE" });
        expect(await balance()).toEqual({
          available: 5,
          reserved: 0,
          captured: 0,
        });
      },
    );

    it.each([
      ["blank approver", "   ", false, "test-hash"],
      ["future approval", "reviewer", true, "test-hash"],
      ["blank source", "reviewer", false, "   "],
    ] as const)(
      "denies a catalog with %s before commercial admission",
      async (_name, reviewer, future, source) => {
        const { accountId, key, port, balance } = await fixture();
        const version = randomUUID();
        await rawDb.execute(sql`
        insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at)
        select ${version},snapshot,${source},${reviewer},now()+${future ? "1 day" : "0 days"}::interval,now()
        from billing_catalog_versions where version='social-test'`);
        await rawDb.execute(
          sql`update billing_subscriptions set catalog_version=${version} where account_id=${accountId}`,
        );
        expect(await run((tx) => port.billing_social_actions(tx, key))).toEqual(
          [],
        );
        await expect(run((tx) => port.quote(tx, key))).rejects.toMatchObject({
          code: "CONFIGURATION_UNAVAILABLE",
        });
        expect(await balance()).toMatchObject({
          available: 5,
          reserved: 0,
          captured: 0,
        });
      },
    );

    it.each([
      ["prepare", "prepare"],
      ["generate", "full"],
      ["refine", "refine"],
      ["validate", "validate"],
    ] as const)(
      "rejects missing or disabled %s pricing",
      async (action, purpose) => {
        const { accountId, key, port } = await fixture();
        const request: SocialRequestKey = { ...key, purpose };
        for (const disabled of [false, true]) {
          const version = randomUUID();
          const path = `pricedActions/creative.social.${action}`;
          await rawDb.execute(sql`
          insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at)
          select ${version},case when ${disabled} then jsonb_set(snapshot,'{features,social}','false'::jsonb)
          else snapshot #- string_to_array(${path},'/') end,
          'test-hash','reviewer',now(),now()
          from billing_catalog_versions where version='social-test'`);
          await rawDb.execute(
            sql`update billing_subscriptions set catalog_version=${version} where account_id=${accountId}`,
          );
          expect(
            await run((tx) => port.billing_social_actions(tx, request)),
          ).toEqual([]);
          await expect(
            run((tx) => port.quote(tx, request)),
          ).rejects.toMatchObject({
            code: disabled ? "ENTITLEMENT_DENIED" : "CONFIGURATION_UNAVAILABLE",
          });
        }
      },
    );

    it("rejects expired quotes but preserves existing holds after quote expiry", async () => {
      const { key, port } = await fixture();
      const first = await run((tx) => port.quote(tx, key));
      const other = { ...key, operationId: randomUUID() };
      const unused = await run((tx) => port.quote(tx, other));
      const hold = await run((tx) => port.reserve(tx, key, first.quoteId));
      await rawDb.execute(sql`
        update billing_quotes set expires_at=now()-interval '1 minute'
        where id in (${first.quoteId},${unused.quoteId})
      `);
      expect(await run((tx) => port.reserve(tx, key, first.quoteId))).toEqual(
        hold,
      );
      await expect(
        run((tx) => port.reserve(tx, key, unused.quoteId)),
      ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
      await expect(
        run((tx) => port.reserve(tx, other, unused.quoteId)),
      ).rejects.toMatchObject({ code: "RECONCILIATION_PENDING" });
    });

    it("never treats unclassified negative provider results as a financial decision", async () => {
      const { key, port, balance } = await fixture();
      const price = await run((tx) => port.quote(tx, key));
      const hold = await run((tx) => port.reserve(tx, key, price.quoteId));
      // Negative labels arriving at the resolver boundary carry no approved
      // decision. Only a vetted delivery or confirmed failure may move funds.
      for (const label of [
        "negative_preparation",
        "local_block",
        "exhausted_checker",
        "invalid_reply",
        "partial_set",
      ]) {
        const id = randomUUID();
        await rawDb.execute(
          sql`insert into social_receipts values(${id},${hold.reservationId},${price.requestHash},${label})`,
        );
        expect(await run((tx) => port.finish(tx, key, hold, id))).toBe(
          "reconciliation_pending",
        );
      }
      expect(await balance()).toEqual({
        available: 0,
        reserved: 5,
        captured: 0,
      });
      expect(
        rows(
          await rawDb.execute(
            sql`select event_kind from billing_ledger where operation_id=${hold.reservationId}`,
          ),
        ),
      ).toEqual([{ event_kind: "reserve" }]);
    });

    it("keeps missing, mismatched and uncertain receipts pending until verified delivery", async () => {
      const { key, port, receipt, balance } = await fixture();
      const quote = await run((tx) => port.quote(tx, key));
      const hold = await run((tx) => port.reserve(tx, key, quote.quoteId));
      const finish = (id: string) =>
        run((tx) => port.finish(tx, key, hold, id));
      for (const id of [
        "delivered",
        await receipt(randomUUID(), quote.requestHash, "confirmed_failure"),
        await receipt(hold.reservationId, "b".repeat(64), "delivered"),
        await receipt(hold.reservationId, quote.requestHash, "unknown"),
      ]) {
        expect(await finish(id)).toBe("reconciliation_pending");
        expect(await run((tx) => port.lookup(tx, key))).toEqual({
          ...hold,
          state: "reconciliation_pending",
        });
        expect(await balance()).toEqual({
          available: 0,
          reserved: 5,
          captured: 0,
        });
      }
      expect(
        await finish(
          await receipt(hold.reservationId, quote.requestHash, "delivered"),
        ),
      ).toBe("settled");
      expect(
        await finish(
          await receipt(
            hold.reservationId,
            quote.requestHash,
            "confirmed_failure",
          ),
        ),
      ).toBe("settled");
      expect(await balance()).toEqual({
        available: 0,
        reserved: 0,
        captured: 5,
      });
    });

    it("probes without quoting and blocks exhausted or unconfigured actions before dispatch", async () => {
      const { accountId, key, port } = await fixture();
      const probe = () => run((tx) => port.billing_social_actions(tx, key));
      expect(await probe()).toEqual(["brand_only", "rag"]);
      expect(
        rows(
          await rawDb.execute(
            sql`select id from billing_quotes where account_id=${accountId}`,
          ),
        ),
      ).toHaveLength(0);
      const second = { ...key, operationId: randomUUID() };
      const quote = await run((tx) => port.quote(tx, second));
      await run(async (tx) =>
        port.reserve(tx, key, (await port.quote(tx, key)).quoteId),
      );
      expect(await probe()).toEqual([]);
      const dispatch = vi.fn();
      const execute = () =>
        run((tx) => port.reserve(tx, second, quote.quoteId)).then(dispatch);
      await expect(execute()).rejects.toMatchObject({
        code: "INSUFFICIENT_CREDITS",
      });
      await rawDb.execute(
        sql`update billing_subscriptions set catalog_version='consumer-contract-approved' where account_id=${accountId}`,
      );
      await expect(execute()).rejects.toMatchObject({
        code: "CONFIGURATION_UNAVAILABLE",
      });
      expect(dispatch).not.toHaveBeenCalled();
      expect(await run((tx) => port.lookup(tx, second))).toBeNull();
    });

    it("binds every purpose, refuses recovery reuse and rolls back a failed enqueue", async () => {
      const { accountId, key, port, balance } = await fixture();
      const recovery = {
        ...key,
        purpose: "recovery_prepare" as const,
        use: "revision_recovery" as const,
        target: {
          variantId: randomUUID(),
          revisionId: randomUUID(),
          textHash: "c".repeat(64),
          selectionVersion: 1,
        },
      };
      for (const purpose of ["prepare", "full", "refine", "validate"] as const)
        await run((tx) => port.quote(tx, { ...key, purpose }));
      const quote = await run((tx) => port.quote(tx, recovery));
      expect(
        rows(
          await rawDb.execute(
            sql`select action from billing_quotes where account_id=${accountId} order by action`,
          ),
        ),
      ).toEqual(
        ["generate", "prepare", "prepare", "refine", "validate"].map(
          (action) => ({ action: `creative.social.${action}` }),
        ),
      );
      await expect(
        run((tx) => port.quote(tx, { ...recovery, purpose: "full" })),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      await expect(
        run((tx) =>
          port.reserve(tx, { ...key, purpose: "prepare" }, quote.quoteId),
        ),
      ).rejects.toMatchObject({ code: "RECONCILIATION_PENDING" });
      await expect(
        run(async (tx) => {
          await port.reserve(tx, recovery, quote.quoteId);
          throw new Error("enqueue failed");
        }),
      ).rejects.toThrow("enqueue failed");
      expect(await balance()).toEqual({
        available: 5,
        reserved: 0,
        captured: 0,
      });
      expect(await run((tx) => port.lookup(tx, recovery))).toBeNull();
      await run((tx) => port.reserve(tx, recovery, quote.quoteId));
      for (const changed of [
        key,
        { ...recovery, inputHash: "b".repeat(64) },
        { ...recovery, contextId: randomUUID() },
        { ...recovery, target: { ...recovery.target, selectionVersion: 2 } },
      ])
        await expect(
          run((tx) => port.reserve(tx, changed, quote.quoteId)),
        ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
      await expect(
        run((tx) =>
          port.lookup(tx, { ...key, workspaceId: foreignWorkspaceId }),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  });
});
