import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as cancelRoute } from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/cancel/route";
import { withWorkspaceMutationInDb } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import * as applicationSchema from "@/lib/db/schema";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import {
  claimAdvertisingOperation,
  claimAdvertisingReconciliationOperation,
  finishAdvertisingOperation,
  getAdvertisingOperationStatus,
  recordAdvertisingStepResult,
  renewAdvertisingLease,
  reserveAdvertisingStep,
} from "./operations-repository";
import { createAdvertisingCampaignWithPilotInTransaction } from "./pilot-campaign-lifecycle";
import { updateCampaign } from "./repository";
import { cancelLocalAdvertisingInTransaction } from "./stopping-repository";

const harness = vi.hoisted(() => ({
  database: null as AppDb | null,
  clerkId: "",
}));
vi.mock("@/lib/db", async (actual) => ({
  ...(await actual<object>()),
  getDb: () => {
    if (!harness.database) throw new Error("owned_database_required");
    return harness.database;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: harness.clerkId || null,
    sessionId: harness.clerkId ? "owned-cancel-session" : null,
  }),
}));
const url = process.env.ADVERTISING_STOP_TEST_DATABASE_URL;
if (process.env.ADVERTISING_STOP_NATIVE_REQUIRED === "true" && !url)
  throw new Error("ADVERTISING_STOP_TEST_DATABASE_URL_required");
type Owner = Awaited<ReturnType<ResearchFixture["ownerFixture"]>>;
describe.skipIf(!url)(
  "actual registered Advertising local cancellation and native dispatch barriers",
  () => {
    let h: ResearchFixture, other: ReturnType<typeof postgres>, dbB: AppDb;
    const outbound = vi.fn(() => {
      throw new Error("unmocked_provider_network_forbidden");
    });
    beforeAll(async () => {
      if (!url) throw new Error("owned_database_required");
      h = await openResearchFixture(url);
      harness.database = h.db;
      other = postgres(url, {
        max: 1,
        prepare: false,
        connection: {
          search_path: `${h.namespace},public`,
          application_name: "advertising-cancel-race-b",
        },
        onnotice: () => {},
      });
      dbB = drizzle(other, { schema: applicationSchema }) as unknown as AppDb;
      vi.stubEnv("APP_ORIGIN", "http://localhost:3107");
      vi.stubGlobal("fetch", outbound);
    }, 120000);
    afterAll(async () => {
      harness.database = null;
      if (other) await other.end();
      if (h) await h.close();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });
    const command = (revision = 1, generation = 1) => ({
      expectedRevision: revision,
      expectedIntentGeneration: generation,
      requestKey: randomUUID(),
    });
    const ownerTx = <T>(
      f: Owner,
      run: (tx: AppTx, current: Owner["owner"]) => Promise<T>,
      database = h.db,
    ) =>
      withWorkspaceMutationInDb(
        database,
        f.actor as Parameters<typeof withWorkspaceMutationInDb>[1],
        f.workspaceId,
        "owner",
        run,
      );
    async function draft(f: Owner) {
      return ownerTx(f, (tx, current) =>
        createAdvertisingCampaignWithPilotInTransaction(
          tx,
          current,
          randomUUID(),
          { name: "Cancellation fixture" },
        ),
      );
    }
    async function cancel(
      f: Owner,
      id: string,
      input = command(),
      database = h.db,
    ) {
      return ownerTx(
        f,
        (tx, current) =>
          cancelLocalAdvertisingInTransaction(tx, current, id, input),
        database,
      );
    }
    async function digest(f: Owner) {
      const [r] =
        await h.client`SELECT encode(digest(jsonb_build_object('usage',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.meter) FROM billing_pilot_usage t WHERE workspace_id=${f.workspaceId}),'reservations',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM billing_pilot_reservations t WHERE workspace_id=${f.workspaceId}),'lines',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.reservation_id,t.meter) FROM billing_pilot_reservation_lines t WHERE workspace_id=${f.workspaceId}),'allocations',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM billing_pilot_resource_allocations t WHERE workspace_id=${f.workspaceId}),'generations',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.allocation_id,t.generation) FROM billing_pilot_allocation_generations t WHERE workspace_id=${f.workspaceId}),'effects',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM billing_pilot_capacity_effects t WHERE workspace_id=${f.workspaceId}))::text,'sha256'),'hex') AS hash`;
      return r.hash;
    }
    async function state(f: Owner, id: string) {
      const [c] =
        await h.client`SELECT revision::text,intent_generation::text,cancellation_state,remote_stop_required,accepted_operation_id,activation_state FROM advertising_campaigns WHERE workspace_id=${f.workspaceId} AND id=${id}`;
      return c;
    }
    async function seedOperation(f: Owner) {
      const connection = randomUUID(),
        account = randomUUID(),
        review = randomUUID(),
        operation = randomUUID();
      // Controlled queued command facts, not a provider acceptance receipt. All
      // subsequent claim/reserve/result/cancel transitions use actual production code.
      await h.client`INSERT INTO advertising_connections(id,workspace_id,provider,provider_connection_subject,state) VALUES(${connection},${f.workspaceId},'meta',${randomUUID()},'connected')`;
      await h.client`INSERT INTO advertising_accounts(id,workspace_id,connection_id,provider,external_account_id,name,currency,minor_unit_exponent,provider_timezone,state,verified_at) VALUES(${account},${f.workspaceId},${connection},'meta',${`act_${randomUUID()}`},'Controlled account','USD',2,'UTC','connected',clock_timestamp())`;
      const { id: campaign } = await ownerTx(f, (tx, current) =>
        createAdvertisingCampaignWithPilotInTransaction(
          tx,
          current,
          randomUUID(),
          { name: "Controlled campaign", accountId: account },
        ),
      );
      await h.client`UPDATE advertising_campaigns SET lifecycle='submitting' WHERE workspace_id=${f.workspaceId} AND id=${campaign}`;
      await h.client`INSERT INTO advertising_reviews(id,workspace_id,campaign_id,actor_id,campaign_revision,canonical_snapshot,snapshot_hash,dependency_versions,expires_at,consumed_at) VALUES(${review},${f.workspaceId},${campaign},${f.actor.userId},1,'{}',${"a".repeat(64)},${JSON.stringify({ advertisingExecution: { accountRevision: 1, connectionRevision: 1 } })}::jsonb,clock_timestamp()+interval '10 minutes',clock_timestamp())`;
      await h.client`INSERT INTO advertising_operations(id,workspace_id,campaign_id,review_id,actor_id,request_key,request_hash,snapshot,snapshot_hash,account_revision,connection_revision,state) VALUES(${operation},${f.workspaceId},${campaign},${review},${f.actor.userId},${randomUUID()},${"b".repeat(64)},'{}',${"a".repeat(64)},1,1,'queued')`;
      await h.client`INSERT INTO advertising_operation_steps(workspace_id,operation_id,ordinal,kind,stable_provider_key,request_hash,request,state,fence) VALUES(${f.workspaceId},${operation},0,'campaign',${`campaign:${campaign}`},${"c".repeat(64)},'{}','prepared',1)`;
      return { connection, account, campaign, review, operation };
    }
    async function claim(f: Owner, operationId: string, database = h.db) {
      return ownerTx(
        f,
        (tx) =>
          claimAdvertisingOperation(tx, {
            workspaceId: f.workspaceId,
            operationId,
            workerId: "owned-worker",
            now: new Date(),
            leaseMs: 60000,
          }),
        database,
      );
    }
    async function waitBlocked() {
      for (let i = 0; i < 80; i++) {
        const [r] =
          await h.client`SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() AND application_name='advertising-cancel-race-b' AND wait_event_type='Lock'`;
        if (r.count === 1) return;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error("second_native_connection_did_not_block");
    }

    async function clockWait<T>(f: Owner, work: () => Promise<T>) {
      let release = () => {},
        locked = () => {};
      const gate = new Promise<void>((r) => {
          release = r;
        }),
        ready = new Promise<void>((r) => {
          locked = r;
        });
      const blocker = ownerTx(f, async () => {
        locked();
        await gate;
      });
      await ready;
      const waiting = work().then(
        (value) => ({ value, error: undefined as string | undefined }),
        (error) => ({ value: undefined, error: String(error) }),
      );
      let releasedAt = new Date(0);
      try {
        await waitBlocked();
        await h.client`SELECT pg_sleep(0.25)`;
        const [stamp] = await h.client`SELECT clock_timestamp() AS at`;
        releasedAt = new Date(String(stamp.at));
      } finally {
        release();
      }
      await blocker;
      return { ...(await waiting), releasedAt };
    }
    async function prepareClockOperation(f: Owner, phase: string) {
      const o = await seedOperation(f),
        c = await claim(f, o.operation);
      if (!c) throw new Error("clock_claim_required");
      const common = {
        workspaceId: f.workspaceId,
        operationId: o.operation,
        workerId: "owned-worker",
        fence: c.operation.fence,
        now: new Date(),
      };
      if (phase === "record" || phase === "finish")
        await ownerTx(f, (tx) =>
          reserveAdvertisingStep(tx, {
            ...common,
            actorId: f.actor.userId,
            ordinal: 0,
          }),
        );
      if (phase === "finish")
        await ownerTx(f, (tx) =>
          recordAdvertisingStepResult(tx, {
            ...common,
            ordinal: 0,
            result: {
              state: "confirmed",
              providerId: "original-controlled-id",
              providerStatus: "PAUSED",
            },
          }),
        );
      await h.client`UPDATE advertising_operations SET lease_expires_at=clock_timestamp()+interval '100 milliseconds' WHERE id=${o.operation}`;
      return { ...o, fence: c.operation.fence };
    }
    for (const phase of ["reserve", "renew", "record", "finish"]) {
      it(`post-lock database clock: ${phase} rejects a lease expired while blocked`, async () => {
        const f = await h.ownerFixture({ includeAdvertising: true }),
          o = await prepareClockOperation(f, phase),
          at = new Date();
        const result = await clockWait(f, () =>
          ownerTx(
            f,
            async (tx) => {
              const common = {
                workspaceId: f.workspaceId,
                operationId: o.operation,
                workerId: "owned-worker",
                fence: o.fence,
                now: at,
              };
              if (phase === "reserve")
                return reserveAdvertisingStep(tx, {
                  ...common,
                  actorId: f.actor.userId,
                  ordinal: 0,
                });
              if (phase === "renew") return renewAdvertisingLease(tx, common);
              if (phase === "record")
                return (
                  await recordAdvertisingStepResult(tx, {
                    ...common,
                    ordinal: 0,
                    result: {
                      state: "confirmed",
                      providerId: "clock-controlled-id",
                      providerStatus: "PAUSED",
                    },
                  })
                ).acceptedByFence;
              return finishAdvertisingOperation(tx, {
                ...common,
                state: "accepted",
                outcome: { clockProbe: true },
              });
            },
            dbB,
          ),
        );
        const [facts] =
          await h.client`SELECT state,lease_expires_at,clock_timestamp() AS observed_at FROM advertising_operations WHERE id=${o.operation}`;
        if (phase === "reserve")
          expect(result.error).toContain("lease is stale");
        else {
          expect(result.error).toBeUndefined();
          expect(result.value).toBe(false);
        }
        expect(facts.state).toBe("running");
        expect(new Date(String(facts.lease_expires_at)).getTime()).toBeLessThan(
          result.releasedAt.getTime(),
        );
        if (phase === "record") {
          const [audit] =
            await h.client`SELECT metadata FROM advertising_audit_events WHERE operation_id=${o.operation} AND event_type='worker.stale_result'`;
          expect(audit.metadata).toMatchObject({
            providerId: "clock-controlled-id",
            operationGeneration: 1,
            campaignGeneration: 1,
            locallyCancelled: false,
          });
          expect(Date.parse(audit.metadata.receivedAt)).toBeGreaterThanOrEqual(
            result.releasedAt.getTime(),
          );
        }
      });
    }
    it("post-lock database clock: claim gives a fresh lease after a blocked claim", async () => {
      const f = await h.ownerFixture({ includeAdvertising: true }),
        o = await seedOperation(f),
        at = new Date();
      const result = await clockWait(f, () =>
        ownerTx(
          f,
          (tx) =>
            claimAdvertisingOperation(tx, {
              workspaceId: f.workspaceId,
              operationId: o.operation,
              workerId: "owned-worker",
              now: at,
              leaseMs: 100,
            }),
          dbB,
        ),
      );
      const [facts] =
        await h.client`SELECT lease_expires_at,clock_timestamp() AS observed_at,lease_expires_at>clock_timestamp() AS live FROM advertising_operations WHERE id=${o.operation}`;
      expect(
        new Date(String(facts.lease_expires_at)).getTime(),
      ).toBeGreaterThan(new Date(result.releasedAt).getTime());
    });
    it("records mounted owner cancellation without eligibility/config and preserves a genuine held reservation and quota", async () => {
      const f = await h.ownerFixture({ includeAdvertising: true }),
        c = await draft(f);
      await h.reserve(f);
      const before = await digest(f);
      harness.clerkId = f.actor.clerkUserId;
      const input = command();
      const response = await cancelRoute(
        new Request(
          `http://localhost:3107/api/advertising/${f.workspaceId}/campaigns/${c.id}/cancel`,
          {
            method: "POST",
            headers: {
              origin: "http://localhost:3107",
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
            },
            body: JSON.stringify(input),
          },
        ),
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.data).toMatchObject({
        campaignId: c.id,
        revision: 2,
        intentGeneration: 2,
        cancellationState: "local_cancelled",
        remoteStop: "not_required",
        remotePaused: false,
      });
      expect(await digest(f)).toBe(before);
      expect(outbound).not.toHaveBeenCalled();
      const [audit] =
        await h.client`SELECT a.workspace_id,a.actor_user_id,a.actor_kind,a.action,a.target_type,a.target_id,a.metadata FROM advertising_local_cancellations c JOIN identity_audit_events a ON a.id=c.audit_id WHERE c.id=${body.data.cancellationId}`;
      expect(audit).toEqual({
        workspace_id: f.workspaceId,
        actor_user_id: f.actor.userId,
        actor_kind: "user",
        action: "advertising.campaign.local_cancelled",
        target_type: "campaign",
        target_id: c.id,
        metadata: { coalesced: false, remote_stop_required: false },
      });
      await expect(
        ownerTx(f, (tx) =>
          updateCampaign(tx, f.workspaceId, c.id, 2, {
            name: "Cannot restart",
          }),
        ),
      ).rejects.toThrow();
    });
    it("the mounted user route rejects cross-site, anonymous and authority-bearing bodies before cancellation", async () => {
      const f = await h.ownerFixture({ includeAdvertising: true }),
        c = await draft(f);
      const endpoint = `http://localhost:3107/api/advertising/${f.workspaceId}/campaigns/${c.id}/cancel`;
      function post(body: unknown, origin = "http://localhost:3107") {
        return cancelRoute(
          new Request(endpoint, {
            method: "POST",
            headers: {
              origin,
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          }),
        );
      }
      harness.clerkId = f.actor.clerkUserId;
      expect((await post(command(), "https://foreign.invalid")).status).toBe(
        403,
      );
      expect((await post({ ...command(), remotePaused: true })).status).toBe(
        400,
      );
      harness.clerkId = "";
      expect((await post(command())).status).toBe(401);
      expect(await state(f, c.id)).toMatchObject({
        revision: "1",
        intent_generation: "1",
        cancellation_state: "none",
      });
      expect(
        await h.client`SELECT id FROM advertising_local_cancellations WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(0);
    });
    it("replays exact keys and coalesces simultaneous distinct keys with one generation advance and immutable outcome", async () => {
      const f = await h.ownerFixture({ includeAdvertising: true }),
        c = await draft(f),
        a = command(),
        b = command();
      const [one, two] = await Promise.all([
        cancel(f, c.id, a),
        cancel(f, c.id, b, dbB),
      ]);
      expect(two.cancellationId).toBe(one.cancellationId);
      expect(await cancel(f, c.id, a)).toMatchObject({
        ...one,
        replayed: true,
      });
      expect(await state(f, c.id)).toMatchObject({
        revision: "2",
        intent_generation: "2",
        cancellation_state: "local_cancelled",
      });
      await expect(
        cancel(f, c.id, { ...a, expectedRevision: 2 }),
      ).rejects.toThrow("request key");
      const otherCampaign = await draft(f);
      await expect(cancel(f, otherCampaign.id, a)).rejects.toThrow(
        "request key",
      );
      const [count] =
        await h.client`SELECT count(*)::int AS count FROM advertising_local_cancellations WHERE workspace_id=${f.workspaceId}`;
      expect(count.count).toBe(1);
    });
    it("authorizes current owner before replay and allows a current successor after credential/eligibility loss", async () => {
      const f = await h.ownerFixture({ includeAdvertising: true }),
        successor = await h.ownerFixture({ includeAdvertising: true }),
        c = await draft(f),
        key = command();
      await cancel(f, c.id, key);
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${successor.actor.userId})`;
      await h.client`UPDATE identity_workspaces SET owner_user_id=${successor.actor.userId} WHERE id=${f.workspaceId}`;
      await expect(cancel(f, c.id, key)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      const result = await withWorkspaceMutationInDb(
        h.db,
        successor.actor as Parameters<typeof withWorkspaceMutationInDb>[1],
        f.workspaceId,
        "owner",
        (tx, current) =>
          cancelLocalAdvertisingInTransaction(tx, current, c.id, command(2, 2)),
      );
      expect(result).toMatchObject({
        intentGeneration: 2,
        remotePaused: false,
      });
    });
    it("rejects member and cross-tenant cancellation without mutation", async () => {
      const f = await h.ownerFixture({ includeAdvertising: true }),
        otherOwner = await h.ownerFixture({ includeAdvertising: true }),
        c = await draft(f);
      const before = await state(f, c.id);
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${otherOwner.actor.userId})`;
      await expect(
        withWorkspaceMutationInDb(
          h.db,
          otherOwner.actor as Parameters<typeof withWorkspaceMutationInDb>[1],
          f.workspaceId,
          "member",
          (tx, current) =>
            cancelLocalAdvertisingInTransaction(tx, current, c.id, command()),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(cancel(otherOwner, c.id)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      expect(await state(f, c.id)).toEqual(before);
    });
    it("rolls back generation, operational state, command and actual audit when the supplied transaction fails", async () => {
      const f = await h.ownerFixture({ includeAdvertising: true }),
        o = await seedOperation(f),
        before = await state(f, o.campaign);
      const [events] =
        await h.client`SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id=${f.workspaceId}`;
      await expect(
        ownerTx(f, async (tx, current) => {
          await cancelLocalAdvertisingInTransaction(
            tx,
            current,
            o.campaign,
            command(),
          );
          throw new Error("deliberate_outer_rollback");
        }),
      ).rejects.toThrow("outer_rollback");
      expect(await state(f, o.campaign)).toEqual(before);
      const [op] =
        await h.client`SELECT state FROM advertising_operations WHERE id=${o.operation}`;
      expect(op.state).toBe("queued");
      const [after] =
        await h.client`SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id=${f.workspaceId}`;
      expect(after.count).toBe(events.count);
      expect(
        await h.client`SELECT id FROM advertising_local_cancellations WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(0);
    });
    it("committed cancellation wins against a waiting second-client claim and forbids fresh execution", async () => {
      const f = await h.ownerFixture({ includeAdvertising: true }),
        o = await seedOperation(f);
      let release = () => {},
        locked = () => {};
      const gate = new Promise<void>((r) => {
          release = r;
        }),
        ready = new Promise<void>((r) => {
          locked = r;
        });
      const cancelling = ownerTx(f, async (tx, current) => {
        const result = await cancelLocalAdvertisingInTransaction(
          tx,
          current,
          o.campaign,
          command(),
        );
        locked();
        await gate;
        return result;
      });
      await ready;
      const claiming = claim(f, o.operation, dbB);
      try {
        await waitBlocked();
      } finally {
        release();
      }
      await cancelling;
      expect(await claiming).toBeNull();
      const [step] =
        await h.client`SELECT state FROM advertising_operation_steps WHERE operation_id=${o.operation}`;
      expect(step.state).toBe("prepared");
    });
    it("a claimed but unsent old generation cannot reserve or renew after local cancellation", async () => {
      const f = await h.ownerFixture({ includeAdvertising: true }),
        o = await seedOperation(f),
        claimed = await claim(f, o.operation);
      if (!claimed) throw new Error("claim_required");
      await cancel(f, o.campaign);
      await expect(
        ownerTx(f, (tx) =>
          reserveAdvertisingStep(tx, {
            workspaceId: f.workspaceId,
            operationId: o.operation,
            actorId: f.actor.userId,
            ordinal: 0,
            workerId: "owned-worker",
            fence: claimed.operation.fence,
            now: new Date(),
          }),
        ),
      ).rejects.toThrow();
      expect(
        await ownerTx(f, (tx) =>
          renewAdvertisingLease(tx, {
            workspaceId: f.workspaceId,
            operationId: o.operation,
            workerId: "owned-worker",
            fence: claimed.operation.fence,
            now: new Date(),
          }),
        ),
      ).toBe(false);
    });
    it("cancellation serializes against an already claimed second-client reserve before any provider boundary", async () => {
      const f = await h.ownerFixture({ includeAdvertising: true }),
        o = await seedOperation(f),
        claimed = await claim(f, o.operation);
      if (!claimed) throw new Error("claim_required");
      let release = () => {},
        locked = () => {};
      const gate = new Promise<void>((r) => {
          release = r;
        }),
        ready = new Promise<void>((r) => {
          locked = r;
        });
      const cancelling = ownerTx(f, async (tx, current) => {
        const result = await cancelLocalAdvertisingInTransaction(
          tx,
          current,
          o.campaign,
          command(),
        );
        locked();
        await gate;
        return result;
      });
      await ready;
      // Attach the rejection handler immediately while this actual transaction
      // waits for cancellation's workspace lock, avoiding an unhandled rejection.
      const reserving = ownerTx(
        f,
        (tx) =>
          reserveAdvertisingStep(tx, {
            workspaceId: f.workspaceId,
            operationId: o.operation,
            actorId: f.actor.userId,
            ordinal: 0,
            workerId: "owned-worker",
            fence: claimed.operation.fence,
            now: new Date(),
          }),
        dbB,
      ).then(
        () => ({ reserved: true }),
        () => ({ reserved: false }),
      );
      try {
        await waitBlocked();
      } finally {
        release();
      }
      expect(await cancelling).toMatchObject({
        remoteStop: "not_required",
        remotePaused: false,
      });
      expect(await reserving).toEqual({ reserved: false });
      const [step] =
        await h.client`SELECT state FROM advertising_operation_steps WHERE operation_id=${o.operation}`;
      expect(step.state).toBe("prepared");
    });
    it("a reserve that commits first is observed by a waiting cancellation without rewriting its review or command facts", async () => {
      const f = await h.ownerFixture({ includeAdvertising: true }),
        o = await seedOperation(f),
        claimed = await claim(f, o.operation);
      if (!claimed) throw new Error("claim_required");
      const [facts] =
        await h.client`SELECT row_to_json(r) AS review,jsonb_build_object('snapshot',p.snapshot,'snapshot_hash',p.snapshot_hash,'request_hash',p.request_hash,'intent_generation',p.intent_generation,'account_revision',p.account_revision,'connection_revision',p.connection_revision,'review_id',p.review_id) AS command FROM advertising_reviews r JOIN advertising_operations p ON p.review_id=r.id WHERE p.id=${o.operation}`;
      let release = () => {},
        locked = () => {};
      const gate = new Promise<void>((r) => {
          release = r;
        }),
        ready = new Promise<void>((r) => {
          locked = r;
        });
      const reserving = ownerTx(f, async (tx) => {
        const result = await reserveAdvertisingStep(tx, {
          workspaceId: f.workspaceId,
          operationId: o.operation,
          actorId: f.actor.userId,
          ordinal: 0,
          workerId: "owned-worker",
          fence: claimed.operation.fence,
          now: new Date(),
        });
        locked();
        await gate;
        return result;
      });
      await ready;
      const cancelling = cancel(f, o.campaign, command(), dbB);
      try {
        await waitBlocked();
      } finally {
        release();
      }
      await reserving;
      expect(await cancelling).toMatchObject({
        remoteStop: "required",
        remotePaused: false,
      });
      const [after] =
        await h.client`SELECT row_to_json(r) AS review,jsonb_build_object('snapshot',p.snapshot,'snapshot_hash',p.snapshot_hash,'request_hash',p.request_hash,'intent_generation',p.intent_generation,'account_revision',p.account_revision,'connection_revision',p.connection_revision,'review_id',p.review_id) AS command FROM advertising_reviews r JOIN advertising_operations p ON p.review_id=r.id WHERE p.id=${o.operation}`;
      expect(after).toEqual(facts);
      const [step] =
        await h.client`SELECT state FROM advertising_operation_steps WHERE operation_id=${o.operation}`;
      expect(step.state).toBe("dispatching");
    });
    it("reservation before cancellation preserves possible remote effects and all late IDs without accepted or stopped finality", async () => {
      const f = await h.ownerFixture({ includeAdvertising: true }),
        o = await seedOperation(f),
        claimed = await claim(f, o.operation);
      if (!claimed) throw new Error("claim_required");
      await ownerTx(f, (tx) =>
        reserveAdvertisingStep(tx, {
          workspaceId: f.workspaceId,
          operationId: o.operation,
          actorId: f.actor.userId,
          ordinal: 0,
          workerId: "owned-worker",
          fence: claimed.operation.fence,
          now: new Date(),
        }),
      );
      const before = await digest(f),
        cancelled = await cancel(f, o.campaign);
      expect(cancelled).toMatchObject({
        remoteStop: "required",
        remotePaused: false,
      });
      const late = await ownerTx(f, (tx) =>
        recordAdvertisingStepResult(tx, {
          workspaceId: f.workspaceId,
          operationId: o.operation,
          ordinal: 0,
          workerId: "owned-worker",
          fence: claimed.operation.fence,
          result: {
            state: "confirmed",
            providerId: "controlled-late-id",
            providerStatus: "ACTIVE",
          },
          now: new Date(),
        }),
      );
      expect(late.acceptedByFence).toBe(false);
      expect(
        await ownerTx(f, (tx) =>
          finishAdvertisingOperation(tx, {
            workspaceId: f.workspaceId,
            operationId: o.operation,
            workerId: "owned-worker",
            fence: claimed.operation.fence,
            state: "accepted",
            outcome: { controlled: true },
            now: new Date(),
          }),
        ),
      ).toBe(false);
      const [evidence] =
        await h.client`SELECT metadata FROM advertising_audit_events WHERE operation_id=${o.operation} AND event_type='worker.stale_result'`;
      expect(evidence.metadata).toMatchObject({
        providerId: "controlled-late-id",
        providerStatus: "ACTIVE",
        locallyCancelled: true,
        operationGeneration: 1,
        campaignGeneration: 2,
      });
      expect(await state(f, o.campaign)).toMatchObject({
        cancellation_state: "local_cancelled",
        remote_stop_required: true,
        accepted_operation_id: null,
      });
      expect(await digest(f)).toBe(before);
      const status = await ownerTx(f, (tx) =>
        getAdvertisingOperationStatus(tx, {
          workspaceId: f.workspaceId,
          operationId: o.operation,
        }),
      );
      expect(status.cancellation).toMatchObject({
        state: "local_cancelled",
        remoteStopRequired: true,
        remotePauseConfirmed: false,
      });
      expect(status.state).toBe("manual_resolution_required");
      expect(
        await ownerTx(f, (tx) =>
          claimAdvertisingReconciliationOperation(tx, {
            workspaceId: f.workspaceId,
            operationId: o.operation,
            workerId: "new-reconciler",
            now: new Date(Date.now() + 60000),
            leaseMs: 60000,
          }),
        ),
      ).toBeNull();
    });
    it("enforces both immutable tables against UPDATE, DELETE and TRUNCATE with native55000", async () => {
      const f = await h.ownerFixture({ includeAdvertising: true }),
        c = await draft(f);
      await cancel(f, c.id);
      for (const table of [
        "advertising_local_cancellations",
        "advertising_cancel_requests",
      ]) {
        for (const statement of [
          `UPDATE ${table} SET actor_id=actor_id`,
          `DELETE FROM ${table}`,
          `TRUNCATE ${table} CASCADE`,
        ])
          await expect(h.client.unsafe(statement)).rejects.toMatchObject({
            code: "55000",
          });
      }
    });
  },
);
