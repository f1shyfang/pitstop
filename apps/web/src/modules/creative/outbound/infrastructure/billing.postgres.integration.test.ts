import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { withWorkspaceMutationInDb } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import * as sharedSchema from "@/lib/db/schema";
import {
  type OutboundBillingRecoveryCapability,
  outboundBillingRecoveryCapabilityForCli,
  type ServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { userId } from "@/modules/identity/domain/ids";
import { createBillingIdentityRuntime } from "../../../billing/infrastructure/identity-runtime";
import {
  createExistingOutboundObligationReconciler,
  createOutboundBillingPort,
  loadOutboundBillingObligation,
} from "./billing";
import { createOutboundWorkerBillingPort } from "./runtime";
import * as outboundSchema from "./schema";

const connectionString = process.env.OUTBOUND_TEST_DATABASE_URL;
const suite = describe.skipIf(!connectionString);
const action = "creative.outbound_generation";
const amount = "7";

suite("outbound Billing adapter on isolated native PostgreSQL", () => {
  const namespace = `outbound_billing_${randomUUID().replaceAll("-", "")}`;
  const ownerId = randomUUID();
  const replacementOwnerId = randomUUID();
  const workspace = randomUUID();
  const accountId = randomUUID();
  const lotId = randomUUID();
  const actor = {
    userId: userId(ownerId),
    clerkUserId: "outbound_billing_owner_fixture",
    sessionId: "outbound_billing_session_fixture",
  } as Actor;
  const scope = { actorId: ownerId, workspaceId: workspace };
  let admin: ReturnType<typeof postgres>;
  let client: ReturnType<typeof postgres>;
  let app: AppDb;
  let identity: ReturnType<typeof createBillingIdentityRuntime>;
  let billing: ReturnType<typeof createOutboundBillingPort<AppTx>>;
  let recoveryCapability: OutboundBillingRecoveryCapability;
  const previousToken = process.env.INTERNAL_JOB_TOKEN;
  const previousScopes = process.env.INTERNAL_JOB_SCOPES;
  const migrations = new URL("../../../../../drizzle/", import.meta.url);

  beforeAll(async () => {
    if (!connectionString)
      throw new Error("OUTBOUND_TEST_DATABASE_URL is required");
    const url = new URL(connectionString);
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      !/^\/outbound_test[a-z0-9_]*$/i.test(url.pathname)
    )
      throw new Error(
        "Refusing database: use an explicit localhost outbound_test* database only.",
      );
    admin = postgres(connectionString, {
      max: 1,
      prepare: false,
      connect_timeout: 5,
    });
    await admin.unsafe(`create schema "${namespace}"`);
    client = postgres(connectionString, {
      max: 2,
      prepare: false,
      connect_timeout: 5,
      connection: {
        search_path: `${namespace},public`,
        statement_timeout: 10_000,
        lock_timeout: 5_000,
      },
    });
    const journal = JSON.parse(
      await readFile(new URL("meta/_journal.json", migrations), "utf8"),
    ) as { entries: { tag: string }[] };
    const migrationNames = journal.entries
      .filter((entry) => entry.tag !== "0022_linkedin_outbound")
      .map((entry) => `${entry.tag}.sql`);
    expect(migrationNames).toContain("0013_brand_demo_refresh_admission.sql");
    for (const name of migrationNames)
      await migrate(await readFile(new URL(name, migrations), "utf8"));
    await client.begin(async (tx) => {
      await tx`insert into users (id,clerk_user_id,email) values (${ownerId},'outbound_billing_owner_fixture','owner@outbound-billing.invalid')`;
      await tx`insert into users (id,clerk_user_id,email) values (${replacementOwnerId},'outbound_billing_replacement_fixture','replacement@outbound-billing.invalid')`;
      await tx`insert into identity_workspaces (id,name,owner_user_id) values (${workspace},'Outbound Billing test',${ownerId})`;
      await tx`insert into identity_memberships (workspace_id,user_id) values (${workspace},${ownerId})`;
      await tx`insert into identity_memberships (workspace_id,user_id) values (${workspace},${replacementOwnerId})`;
      await tx`insert into billing_accounts(id,owner_actor_id) values (${accountId},${ownerId})`;
      const [link] =
        await tx`insert into billing_workspace_links(account_id,workspace_id,ownership_version,state) values (${accountId},${workspace},${ownerId},'active') returning id`;
      await tx`insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at)
        values ('outbound_billing_test',${tx.json({
          features: { outbound_generation: true },
          pricedActions: {
            [action]: {
              feature: "outbound_generation",
              units: amount,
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
            },
          },
        })},'outbound-test-source','fixture-reviewer',now(),now())`;
      await tx`insert into billing_subscriptions(account_id,provider,status,catalog_version,paid_period_start,paid_period_end)
        values (${accountId},'test','active','outbound_billing_test',now()-interval '1 day',now()+interval '30 days')`;
      await tx`insert into billing_credit_lots(id,account_id,origin_kind,origin_key,grant_period,units,available,reserved,captured,expired,revoked)
        values (${lotId},${accountId},'subscription','outbound-billing-fixture','2026-10',100,100,0,0,0,0)`;
      expect(link.id).toBeTruthy();
    });
    await migrate(
      await readFile(new URL("0022_linkedin_outbound.sql", migrations), "utf8"),
    );
    app = drizzle(client, {
      schema: { ...sharedSchema, ...outboundSchema },
    }) as AppDb;
    identity = createBillingIdentityRuntime({
      database: () => app,
      actor: async () => actor,
      withWorkspaceMutation: async (currentActor, workspaceId, required, run) =>
        withWorkspaceMutationInDb(
          app,
          currentActor,
          workspaceId,
          required,
          run,
        ),
      effects: {
        runOnce: async () => ({ claimed: 0, completed: 0, retried: 0 }),
      },
    });
    billing = createOutboundBillingPort<AppTx>({
      authorization: identity.consumer.authorization,
      resolveAuthorizedContext: (tx, subject) =>
        identity.consumer.resolveAuthorizedContext(tx, subject),
    });
    process.env.INTERNAL_JOB_TOKEN =
      "outbound-billing-recovery-fixture-token-0123456789";
    process.env.INTERNAL_JOB_SCOPES =
      "creative.outbound.billing.reconcile,creative.jobs.run,billing.jobs.run";
    recoveryCapability = outboundBillingRecoveryCapabilityForCli();
  }, 60_000);

  async function migrate(source: string) {
    await client.begin(async (tx) => {
      for (const statement of source
        .replaceAll(
          "CREATE EXTENSION IF NOT EXISTS pgcrypto;",
          "CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;",
        )
        .replaceAll('"public".', `"${namespace}".`)
        .replaceAll("public.", `"${namespace}".`)
        .split(/-->\s*statement-breakpoint/g)
        .map((part) => part.trim())
        .filter(Boolean))
        await tx.unsafe(statement);
    });
  }

  afterAll(async () => {
    if (client) await client.end({ timeout: 3 });
    if (admin) {
      await admin.unsafe(`drop schema if exists "${namespace}" cascade`);
      await admin.end({ timeout: 3 });
    }
    if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
    else process.env.INTERNAL_JOB_TOKEN = previousToken;
    if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
    else process.env.INTERNAL_JOB_SCOPES = previousScopes;
  });

  async function createReservation() {
    const requestId = randomUUID();
    const jobId = randomUUID();
    const prospectId = randomUUID();
    await client`insert into outbound_prospects(id,workspace_id,actor_id) values (${prospectId},${workspace},${ownerId})`;
    return app.transaction(async (rawTx) => {
      const tx = rawTx as AppTx;
      await tx.execute(sql`insert into outbound_jobs(id,workspace_id,actor_id,prospect_id,request_id,kind,state,fence,deadline)
        values (${jobId},${workspace},${ownerId},${prospectId},${requestId},'generation','queued',1,now()+interval '2 minutes')`);
      const issued = await billing.quote(
        tx,
        scope,
        "existing_connection",
        "whole_set",
      );
      const quote = await billing.readQuote(tx, scope, issued.token);
      expect(quote).toMatchObject({
        quoteId: issued.quoteId,
        amount,
        mode: "existing_connection",
        operation: "whole_set",
        policyVersion: "outbound_billing_test",
        entitled: true,
      });
      const obligation = await billing.reserve(
        tx,
        scope,
        quote,
        requestId,
        `${requestId}:reserve`,
      );
      return { jobId, prospectId, requestId, quote, obligation };
    });
  }

  async function restoreOwnerMembership() {
    await client.begin(async (tx) => {
      await tx`insert into identity_memberships (workspace_id,user_id) values (${workspace},${ownerId}) on conflict (workspace_id,user_id) do nothing`;
      await tx`update identity_workspaces set owner_user_id=${ownerId} where id=${workspace}`;
      await tx`delete from identity_memberships where workspace_id=${workspace} and user_id=${replacementOwnerId}`;
    });
  }

  async function attachSuccessfulAttempt(
    value: Awaited<ReturnType<typeof createReservation>>,
    options: { jobId?: string; fence?: number } = {},
  ) {
    const attemptId = randomUUID();
    await client.begin(async (tx) => {
      await tx`insert into outbound_attempts(id,workspace_id,actor_id,job_id,ordinal,fence,attempt_key,provider_evidence,state,deadline)
        values (${attemptId},${workspace},${ownerId},${options.jobId ?? value.jobId},1,${options.fence ?? 1},${randomUUID()},
          ${JSON.stringify({ requestKey: randomUUID(), providerRequestId: `provider-${randomUUID()}`, modelVersion: "test-model", settingsVersion: "test-settings" })}::jsonb,
          'succeeded',now()+interval '1 minute')`;
      await tx`update outbound_jobs set state='settling',fence=1 where workspace_id=${workspace} and id=${value.jobId}`;
      await tx`update outbound_billing_obligations set provider_evidence_id=${attemptId} where workspace_id=${workspace} and id=${value.obligation.id}`;
    });
    return attemptId;
  }

  it("quotes and reserves on caller AppTx, then settles only persisted fenced provider evidence and replays once", async () => {
    const value = await createReservation();
    expect(value.quote).toMatchObject({
      quoteId: expect.any(String),
      amount,
      policyVersion: "outbound_billing_test",
      workspaceId: workspace,
      entitled: true,
    });
    expect(value.obligation.reservationId).toBeTruthy();
    await expect(
      app.transaction((tx) =>
        billing.settle(
          tx as AppTx,
          value.obligation,
          `${value.obligation.id}:settle`,
        ),
      ),
    ).rejects.toMatchObject({ code: "RECONCILIATION_PENDING" });
    const foreign = await createReservation();
    const foreignAttemptId = await attachSuccessfulAttempt(foreign);
    await client.begin(async (tx) => {
      await tx`update outbound_jobs set state='settling',fence=1 where id=${value.jobId}`;
      await tx`update outbound_billing_obligations set provider_evidence_id=${foreignAttemptId} where id=${value.obligation.id}`;
    });
    await expect(
      app.transaction((tx) =>
        billing.settle(
          tx as AppTx,
          value.obligation,
          `${value.obligation.id}:settle`,
        ),
      ),
    ).rejects.toMatchObject({ code: "RECONCILIATION_PENDING" });
    await client`delete from outbound_attempts where id=${foreignAttemptId}`;
    await attachSuccessfulAttempt(value);
    expect(
      await app.transaction((tx) =>
        billing.settle(
          tx as AppTx,
          value.obligation,
          `${value.obligation.id}:settle`,
        ),
      ),
    ).toBe("debited");
    expect(
      await app.transaction((tx) =>
        billing.settle(
          tx as AppTx,
          value.obligation,
          `${value.obligation.id}:settle`,
        ),
      ),
    ).toBe("debited");
    const [operation] =
      await client`select state,units::text from billing_operations where id=${value.obligation.reservationId}`;
    expect(operation).toEqual({ state: "captured", units: amount });
    await client`update outbound_billing_obligations set published_at=now() where id=${value.obligation.id}`;
    await expect(
      app.transaction((tx) =>
        billing.reverse(
          tx as AppTx,
          value.obligation,
          `${value.obligation.id}:reverse`,
        ),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const beforeCleanup = await app.transaction((tx) =>
      loadOutboundBillingObligation(tx as AppTx, workspace, foreign.jobId),
    );
    if (!beforeCleanup)
      throw new Error("Foreign-evidence fixture obligation was not persisted");
    await client.begin(async (tx) => {
      await tx`update outbound_jobs set state='cancelled',disposition='failed' where id=${foreign.jobId}`;
      await tx`update outbound_billing_obligations set disposition='failed' where id=${beforeCleanup.id}`;
    });
    const foreignObligation = await app.transaction((tx) =>
      loadOutboundBillingObligation(tx as AppTx, workspace, foreign.jobId),
    );
    if (!foreignObligation)
      throw new Error("Foreign-evidence fixture obligation disappeared");
    expect(
      await app.transaction((tx) =>
        billing.release(
          tx as AppTx,
          foreignObligation,
          `${foreignObligation.id}:release`,
        ),
      ),
    ).toBe("released");
  });

  it("settles through service capability without Clerk and denies revoked membership before content-blind cleanup", async () => {
    const workerIdentity = createBillingIdentityRuntime({
      database: () => app,
      actor: async () => {
        throw new Error("Internal worker must not require a Clerk session");
      },
    });
    const serviceCapability = serviceCapabilityForCli("creative.jobs.run");
    const workerBilling = createOutboundWorkerBillingPort(
      workerIdentity.consumer,
      serviceCapability,
    );

    const active = await createReservation();
    await attachSuccessfulAttempt(active);
    expect(
      await app.transaction((tx) =>
        workerBilling.settle(
          tx as AppTx,
          active.obligation,
          `${active.obligation.id}:settle`,
        ),
      ),
    ).toBe("debited");
    const [captured] = await client`
      select bo.state operation_state,ob.state obligation_state
      from outbound_billing_obligations ob
      join billing_operations bo on bo.id=ob.reservation_id
      where ob.id=${active.obligation.id}
    `;
    expect(captured).toEqual({
      operation_state: "captured",
      obligation_state: "debited",
    });
    await client`update outbound_billing_obligations set published_at=now() where id=${active.obligation.id}`;
    await client`update outbound_jobs set state='succeeded' where id=${active.jobId}`;

    const revoked = await createReservation();
    await attachSuccessfulAttempt(revoked);
    await client.begin(async (tx) => {
      await tx`insert into identity_memberships (workspace_id,user_id) values (${workspace},${replacementOwnerId}) on conflict (workspace_id,user_id) do nothing`;
      await tx`update identity_workspaces set owner_user_id=${replacementOwnerId} where id=${workspace}`;
      await tx`delete from identity_memberships where workspace_id=${workspace} and user_id=${ownerId}`;
    });
    await expect(
      app.transaction((tx) =>
        workerBilling.settle(
          tx as AppTx,
          revoked.obligation,
          `${revoked.obligation.id}:settle`,
        ),
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const result = await createExistingOutboundObligationReconciler(
      app,
      recoveryCapability,
      identity.consumer.authorization,
    ).run({ maxJobs: 1 });
    expect(result).toEqual({ examined: 1, unresolved: 0 });
    const [released] = await client`
      select bo.state operation_state,ob.state obligation_state,ob.disposition
      from outbound_billing_obligations ob
      join billing_operations bo on bo.id=ob.reservation_id
      where ob.id=${revoked.obligation.id}
    `;
    expect(released).toEqual({
      operation_state: "released",
      obligation_state: "released",
      disposition: "discard_access_revoked",
    });
    await client.begin(async (tx) => {
      await tx`insert into identity_memberships (workspace_id,user_id) values (${workspace},${ownerId}) on conflict (workspace_id,user_id) do nothing`;
      await tx`update identity_workspaces set owner_user_id=${ownerId} where id=${workspace}`;
    });
  });

  it("rejects forged or wrong-purpose capabilities when composing the worker Billing port", async () => {
    const workerIdentity = createBillingIdentityRuntime({
      database: () => app,
      actor: async () => {
        throw new Error("Capability validation must not require Clerk");
      },
    });
    expect(() =>
      createOutboundWorkerBillingPort(workerIdentity.consumer, {
        purpose: "creative.jobs.run",
      } as ServiceCapability),
    ).toThrow();
    const billingCapability = serviceCapabilityForCli("billing.jobs.run");
    expect(() =>
      createOutboundWorkerBillingPort(
        workerIdentity.consumer,
        billingCapability,
      ),
    ).toThrow();
  });

  it("releases only an existing discarded reservation and reverses only its exact unpublished debit", async () => {
    const [before] =
      await client`select available::text,reserved::text,captured::text from billing_credit_lots where id=${lotId}`;
    const released = await createReservation();
    await client.begin(async (tx) => {
      await tx`update outbound_jobs set state='cancelled',disposition='discard_obsolete_text' where id=${released.jobId}`;
      await tx`update outbound_billing_obligations set disposition='discard_obsolete_text' where id=${released.obligation.id}`;
    });
    const discarded = await app.transaction((tx) =>
      loadOutboundBillingObligation(tx as AppTx, workspace, released.jobId),
    );
    if (!discarded) throw new Error("Discarded obligation was not persisted");
    expect(
      await app.transaction((tx) =>
        billing.release(tx as AppTx, discarded, `${discarded.id}:release`),
      ),
    ).toBe("released");
    expect(
      await app.transaction((tx) =>
        billing.release(tx as AppTx, discarded, `${discarded.id}:release`),
      ),
    ).toBe("released");

    const reversed = await createReservation();
    await attachSuccessfulAttempt(reversed);
    expect(
      await app.transaction((tx) =>
        billing.settle(
          tx as AppTx,
          reversed.obligation,
          `${reversed.obligation.id}:settle`,
        ),
      ),
    ).toBe("debited");
    await client.begin(async (tx) => {
      await tx`update outbound_jobs set state='cancelled',disposition='discard_access_revoked' where id=${reversed.jobId}`;
      await tx`update outbound_billing_obligations set disposition='discard_access_revoked' where id=${reversed.obligation.id}`;
    });
    const reversedObligation = await app.transaction((tx) =>
      loadOutboundBillingObligation(tx as AppTx, workspace, reversed.jobId),
    );
    if (!reversedObligation)
      throw new Error("Reversible obligation was not persisted");
    expect(
      await app.transaction((tx) =>
        billing.reverse(
          tx as AppTx,
          reversedObligation,
          `${reversedObligation.id}:reverse`,
        ),
      ),
    ).toBe("reversed");
    expect(
      await app.transaction((tx) =>
        billing.reverse(
          tx as AppTx,
          reversedObligation,
          `${reversedObligation.id}:reverse`,
        ),
      ),
    ).toBe("reversed");
    await expect(
      app.transaction((tx) =>
        billing.reverse(
          tx as AppTx,
          { ...reversedObligation, quotedAmount: "8" },
          `${reversedObligation.id}:reverse`,
        ),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const [balances] =
      await client`select available::text,reserved::text,captured::text from billing_credit_lots where id=${lotId}`;
    expect(balances).toEqual(before);
  });

  it("recovers a content-deleted former member's existing obligation under the narrow bounded capability", async () => {
    const value = await createReservation();
    await client.begin(async (tx) => {
      await tx`update outbound_jobs set state='cancelled',disposition='discard_deleted' where id=${value.jobId}`;
      await tx`update outbound_billing_obligations set disposition='discard_deleted' where id=${value.obligation.id}`;
      await tx`delete from outbound_prospects where id=${value.prospectId}`;
      await tx`update identity_workspaces set owner_user_id=${replacementOwnerId} where id=${workspace}`;
      await tx`delete from identity_memberships where workspace_id=${workspace} and user_id=${ownerId}`;
    });
    const reconciler = createExistingOutboundObligationReconciler(
      app,
      recoveryCapability,
      identity.consumer.authorization,
    );
    await expect(reconciler.run({ maxJobs: 3 as 1 | 2 })).rejects.toMatchObject(
      {
        code: "INVALID_INPUT",
      },
    );
    await expect(
      app.transaction((tx) =>
        billing.release(
          tx as AppTx,
          value.obligation,
          `${value.obligation.id}:release`,
        ),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const unauthorized = createExistingOutboundObligationReconciler(
      app,
      {
        purpose: "creative.outbound.billing.reconcile",
      } as OutboundBillingRecoveryCapability,
      identity.consumer.authorization,
    );
    await expect(unauthorized.run({ maxJobs: 1 })).rejects.toThrow();
    await expect(reconciler.run({ maxJobs: 1 })).resolves.toEqual({
      examined: 1,
      unresolved: 0,
    });
    const [operation] =
      await client`select state from billing_operations where id=${value.obligation.reservationId}`;
    expect(operation.state).toBe("released");
    const [persisted] =
      await client`select state from outbound_billing_obligations where id=${value.obligation.id}`;
    expect(persisted.state).toBe("released");
    const [audit] =
      await client`select actor_kind,actor_user_id,action,target_id,metadata from identity_audit_events where target_id=${value.obligation.id}`;
    expect(audit).toMatchObject({
      actor_kind: "system",
      actor_user_id: null,
      action: "billing.outbound.reconciled",
      target_id: value.obligation.id,
      metadata: { outcome: "released" },
    });
  });

  it("detects a removed initiator before any disposition exists and frees the fenced job", async () => {
    await restoreOwnerMembership();
    const value = await createReservation();
    await client.begin(async (tx) => {
      await tx`insert into identity_memberships (workspace_id,user_id) values (${workspace},${replacementOwnerId}) on conflict (workspace_id,user_id) do nothing`;
      await tx`update identity_workspaces set owner_user_id=${replacementOwnerId} where id=${workspace}`;
      await tx`delete from identity_memberships where workspace_id=${workspace} and user_id=${ownerId}`;
    });
    const [before] =
      await client`select disposition,state from outbound_billing_obligations where id=${value.obligation.id}`;
    expect(before).toEqual({ disposition: "publish", state: "reserved" });
    const reconciler = createExistingOutboundObligationReconciler(
      app,
      recoveryCapability,
      identity.consumer.authorization,
    );
    await expect(reconciler.run({ maxJobs: 1 })).resolves.toEqual({
      examined: 1,
      unresolved: 0,
    });
    const [obligation] =
      await client`select disposition,state,published_at from outbound_billing_obligations where id=${value.obligation.id}`;
    expect(obligation).toEqual({
      disposition: "discard_access_revoked",
      state: "released",
      published_at: null,
    });
    const [job] =
      await client`select state,disposition,fence,lease_token from outbound_jobs where id=${value.jobId}`;
    expect(job).toMatchObject({
      state: "cancelled",
      disposition: "discard_access_revoked",
      fence: 2,
      lease_token: null,
    });
    const [operation] =
      await client`select state from billing_operations where id=${value.obligation.reservationId}`;
    expect(operation.state).toBe("released");
  });
});
