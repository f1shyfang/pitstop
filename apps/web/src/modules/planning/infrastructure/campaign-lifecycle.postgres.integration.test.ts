import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as recoverPlanning } from "@/app/api/billing/workspaces/[workspaceId]/pilot/planning-recovery/route";
import { GET as readPilot } from "@/app/api/billing/workspaces/[workspaceId]/pilot/route";
import { GET as readBrandProfile } from "@/app/api/brand/[workspaceId]/profile/route";
import { GET, PATCH, POST } from "@/app/api/planning/[...segments]/route";
import { POST as runJobs } from "@/app/api/planning/internal/run/route";
import { requireActor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  beginPilotEnrollmentInTransaction,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "@/modules/billing/application/pilot-service";
import { grantPilotWorkspaceInTransaction } from "@/modules/billing/infrastructure/pilot-repository";
import { createCreativePilotStorageOpeningCollector } from "@/modules/creative/infrastructure/media/pilot-storage-opening";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import { enrollWorkspaceOwnerInFreePilot } from "@/modules/identity/infrastructure/pilot-enrollment";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { performancePlanningHandoff } from "@/modules/performance/infrastructure/planning-adapter";
import {
  type PlanningBillingPort,
  runRelayBatch,
} from "../application/relay-worker";
import { connectManualPlanningYouTube } from "./manual-lifecycle-oauth.test-fixture";
import { createPlanningPilotCampaignOpeningCollector } from "./pilot-campaign-opening";
import openingSource from "./pilot-campaign-opening-source.json";
import { PostgresRelayJobStore } from "./postgres-relay-store";
import { createPlanningRelayRuntime } from "./relay-runtime";

const bound = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  clerkUserId: "",
  sessionId: "planning-test",
}));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  getDb() {
    if (!bound.db) throw new Error("Planning fixture is closed");
    return bound.db;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: bound.clerkUserId, sessionId: bound.sessionId }),
}));

const databaseUrl = process.env.PLANNING_CAMPAIGN_TEST_DATABASE_URL;
const origin = "https://planning-native.invalid";

describe.skipIf(!databaseUrl)(
  "Planning campaign lifecycle and opening inventory",
  () => {
    let fixture: ResearchFixture | undefined;
    let workspaceId: string;
    let actorId: string;

    beforeEach(async () => {
      if (!databaseUrl) throw new Error("Missing Planning test database URL");
      fixture = await openResearchFixture(databaseUrl);
      bound.db = fixture.db;
      workspaceId = randomUUID();
      actorId = randomUUID();
      bound.clerkUserId = `planning-campaign-${randomUUID()}`;
      await fixture.client`INSERT INTO users(id,clerk_user_id) VALUES(${actorId},${bound.clerkUserId})`;
      await fixture.client.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Planning lifecycle fixture',${actorId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${actorId})`;
      });
      bound.sessionId = "planning-test";
      vi.stubEnv("APP_ORIGIN", origin);
    }, 60_000);

    afterEach(async () => {
      bound.db = undefined;
      const current = fixture;
      fixture = undefined;
      await current?.close();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });

    async function post(path: string, body: object, key = randomUUID()) {
      const response = await POST(
        new Request(
          `${origin}/api/planning/${path}?workspaceId=${workspaceId}`,
          {
            method: "POST",
            headers: {
              origin,
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
              "idempotency-key": key,
            },
            body: JSON.stringify(body),
          },
        ),
      );
      return { status: response.status, body: await response.json() };
    }

    async function mounted(
      method: "GET" | "PATCH" | "POST",
      path: string,
      body?: object,
      key = randomUUID(),
      query: Record<string, string> = {},
    ) {
      const url = new URL(`${origin}/api/planning/${path}`);
      url.searchParams.set("workspaceId", workspaceId);
      for (const [name, value] of Object.entries(query))
        url.searchParams.set(name, value);
      const response = await { GET, PATCH, POST }[method](
        new Request(url, {
          method,
          headers: {
            origin,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "idempotency-key": key,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      );
      return { status: response.status, body: await response.json() };
    }

    async function data(result: ReturnType<typeof mounted>) {
      const response = await result;
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      return response.body.data;
    }

    async function recover(operationId = randomUUID()) {
      const request = new Request(
        `${origin}/api/billing/workspaces/${workspaceId}/pilot/planning-recovery`,
        {
          method: "POST",
          headers: {
            origin,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify({ operationId }),
        },
      );
      const response = await recoverPlanning(request, {
        params: Promise.resolve({ workspaceId }),
      });
      return { status: response.status, body: await response.json() };
    }

    async function auditRows() {
      if (!fixture) throw new Error("Missing Planning fixture");
      return fixture.client`
      SELECT action,target_id,actor_user_id FROM identity_audit_events
      WHERE workspace_id=${workspaceId} AND target_type='campaign'
      ORDER BY action,target_id
    `;
    }

    async function enrollWithPlanningOpening(includePlanning = true) {
      if (!fixture) throw new Error("Missing Planning fixture");
      const sourceBytes = readFileSync(
        new URL(`../../../../${openingSource.path}`, import.meta.url),
      );
      expect(createHash("sha256").update(sourceBytes).digest("hex")).toBe(
        openingSource.sha256,
      );
      const actor = await requireActor();
      const operationId = randomUUID();
      return fixture.db.transaction(async (tx) => {
        const lock = await beginPilotEnrollmentInTransaction(tx, actor);
        const owner = await requireWorkspaceInTransaction(
          tx,
          actor,
          workspaceId,
          "owner",
        );
        await recordPilotOwnerEnrollmentIntentInTransaction(
          tx,
          actor,
          workspaceId,
          operationId,
          {
            policyVersion: PILOT_POLICY_VERSION,
            policyHash: PILOT_POLICY_HASH,
            disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
          },
        );
        const decision = await grantPilotWorkspaceInTransaction(
          tx,
          owner,
          { source: "owner_enrollment", operationId },
          lock,
          {
            ...(includePlanning
              ? {
                  "planning.campaigns":
                    createPlanningPilotCampaignOpeningCollector(
                      openingSource.sha256,
                    ),
                }
              : {}),
            "storage.bytes": createCreativePilotStorageOpeningCollector(),
          },
        );
        return decision.meters["planning.campaigns"];
      });
    }

    async function enrollDefault() {
      const actor = await requireActor();
      const decision = await enrollWorkspaceOwnerInFreePilot(
        actor,
        workspaceId,
        randomUUID(),
      );
      return decision.meters["planning.campaigns"];
    }

    async function planningUsage() {
      if (!fixture) throw new Error("Missing Planning fixture");
      const [usage] = await fixture.client`
        SELECT used::text,held::text FROM billing_pilot_usage
        WHERE workspace_id=${workspaceId} AND meter='planning.campaigns'
      `;
      return usage;
    }

    async function angleSuggestionEffects() {
      if (!fixture) throw new Error("Missing Planning fixture");
      return fixture.client`
        SELECT
          (SELECT count(*)::int FROM planning_request_attempts WHERE workspace_id=${workspaceId}) AS attempts,
          (SELECT count(*)::int FROM planning_suggestion_results WHERE workspace_id=${workspaceId}) AS results,
          (SELECT count(*)::int FROM planning_suggestion_acceptances WHERE workspace_id=${workspaceId}) AS acceptances,
          (SELECT count(*)::int FROM planning_billing_settlement_outbox WHERE workspace_id=${workspaceId}) AS settlements,
          (SELECT count(*)::int FROM planning_campaigns WHERE workspace_id=${workspaceId}) AS campaigns,
          (SELECT count(*)::int FROM planning_angles WHERE workspace_id=${workspaceId}) AS angles,
          (SELECT jsonb_agg(to_jsonb(u) ORDER BY meter) FROM billing_pilot_usage u WHERE workspace_id=${workspaceId}) AS usage,
          (SELECT count(*)::int FROM billing_pilot_reservations WHERE workspace_id=${workspaceId}) AS reservations
      `;
    }

    it.each(["false", "true"])(
      "persists one scoped unavailable angle suggestion without producer effects with Pilot admission %s",
      async (enabled) => {
        if (!fixture) throw new Error("Missing Planning fixture");
        vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", enabled);
        await enrollDefault();
        const audience = await data(
          mounted("POST", "audiences", { label: "Retained P06 audience" }),
        );
        const before = await angleSuggestionEffects();
        const key = randomUUID();
        const created = await mounted(
          "POST",
          "angle-suggestions",
          { audienceId: audience.id },
          key,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(202);
        const status = created.body.data;
        expect(status).toMatchObject({
          id: expect.any(String),
          kind: "angle_suggestion",
          audienceId: audience.id,
          state: "unavailable",
          version: 1,
          attempt: expect.any(Number),
          errorCode: "BILLING_UNAVAILABLE",
          resultId: null,
          canRetry: false,
          canCancel: false,
          createdAt: expect.any(String),
        });
        expect(Object.keys(status).sort()).toEqual(
          [
            "id",
            "kind",
            "audienceId",
            "state",
            "version",
            "attempt",
            "errorCode",
            "resultId",
            "canRetry",
            "canCancel",
            "createdAt",
          ].sort(),
        );
        expect(
          (
            await mounted(
              "POST",
              "angle-suggestions",
              { audienceId: audience.id },
              key,
            )
          ).body.data,
        ).toEqual(status);
        const concurrent = await Promise.all([
          mounted(
            "POST",
            "angle-suggestions",
            { audienceId: audience.id },
            key,
          ),
          mounted(
            "POST",
            "angle-suggestions",
            { audienceId: audience.id },
            key,
          ),
        ]);
        for (const replay of concurrent) {
          expect(replay.status).toBe(202);
          expect(replay.body.data).toEqual(status);
        }
        expect(await data(mounted("GET", `requests/${status.id}`))).toEqual(
          status,
        );
        bound.sessionId = "reopened-angle-suggestions";
        expect(
          (
            await data(
              mounted("GET", "angle-suggestions", undefined, randomUUID(), {
                audienceId: audience.id,
              }),
            )
          ).items,
        ).toEqual([status]);
        expect(await angleSuggestionEffects()).toEqual(before);
        const rows =
          await fixture.client`SELECT id,state,audience_id,thread_id,pilot_protocol,pilot_operation_id FROM planning_requests WHERE workspace_id=${workspaceId}`;
        expect(rows).toEqual([
          {
            id: status.id,
            state: "unavailable",
            audience_id: audience.id,
            thread_id: null,
            pilot_protocol: null,
            pilot_operation_id: null,
          },
        ]);
        const audit =
          await fixture.client`SELECT action,target_id,metadata FROM identity_audit_events WHERE workspace_id=${workspaceId} AND action='planning.angle_suggestion.requested'`;
        expect(audit).toEqual([
          {
            action: "planning.angle_suggestion.requested",
            target_id: status.id,
            metadata: {},
          },
        ]);
        const other = await data(
          mounted("POST", "audiences", { label: "Other P06 audience" }),
        );
        expect(
          (
            await mounted(
              "POST",
              "angle-suggestions",
              { audienceId: other.id },
              key,
            )
          ).status,
        ).toBe(409);
        expect(await angleSuggestionEffects()).toEqual(before);
      },
    );

    it("lists only this actor's ten most recent suggestions for the exact audience and denies foreign/archived requests", async () => {
      if (!fixture) throw new Error("Missing Planning fixture");
      const audience = await data(
        mounted("POST", "audiences", { label: "Actor-scoped P06 audience" }),
      );
      const other = await data(
        mounted("POST", "audiences", { label: "Other scoped audience" }),
      );
      const ids: string[] = [];
      for (let i = 0; i < 11; i++) {
        const response = await mounted("POST", "angle-suggestions", {
          audienceId: audience.id,
        });
        expect(response.status).toBe(202);
        ids.push(response.body.data.id);
      }
      expect(
        (await mounted("POST", "angle-suggestions", { audienceId: other.id }))
          .status,
      ).toBe(202);
      const listed = await data(
        mounted("GET", "angle-suggestions", undefined, randomUUID(), {
          audienceId: audience.id,
        }),
      );
      expect(listed.items.map((r: { id: string }) => r.id)).toEqual(
        ids.slice(1).reverse(),
      );
      const owner = bound.clerkUserId;
      const memberId = randomUUID();
      bound.clerkUserId = `p06-member-${randomUUID()}`;
      await fixture.client`INSERT INTO users(id,clerk_user_id) VALUES(${memberId},${bound.clerkUserId})`;
      await fixture.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${memberId})`;
      expect(
        (
          await data(
            mounted("GET", "angle-suggestions", undefined, randomUUID(), {
              audienceId: audience.id,
            }),
          )
        ).items,
      ).toEqual([]);
      expect((await mounted("GET", `requests/${ids[0]}`)).status).toBe(404);
      const own = await mounted("POST", "angle-suggestions", {
        audienceId: audience.id,
      });
      expect(own.status).toBe(202);
      expect(
        (
          await data(
            mounted("GET", "angle-suggestions", undefined, randomUUID(), {
              audienceId: audience.id,
            }),
          )
        ).items.map((r: { id: string }) => r.id),
      ).toEqual([own.body.data.id]);
      await fixture.client`DELETE FROM identity_memberships WHERE workspace_id=${workspaceId} AND user_id=${memberId}`;
      expect([403, 404]).toContain(
        (await mounted("GET", `requests/${own.body.data.id}`)).status,
      );
      bound.clerkUserId = owner;
      expect(
        (
          await mounted("POST", `audiences/${audience.id}/archive`, {
            expectedVersion: audience.version,
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await mounted("POST", "angle-suggestions", {
            audienceId: audience.id,
          })
        ).status,
      ).toBe(404);
      expect((await mounted("GET", `requests/${ids[0]}`)).status).toBe(404);
      expect(
        (
          await mounted("POST", "angle-suggestions", {
            audienceId: randomUUID(),
          })
        ).status,
      ).toBe(404);
    });

    it("allows only an unclaimed pending suggestion to cancel, preserving a private terminal status on replay", async () => {
      if (!fixture) throw Error("Missing Planning fixture");
      const audience = await data(
        mounted("POST", "audiences", { label: "Before claim" }),
      );
      const created = await mounted("POST", "angle-suggestions", {
        audienceId: audience.id,
      });
      expect(created.status).toBe(202);
      const id: string = created.body.data.id;
      const path = `requests/${id}`;
      const cancelKey = randomUUID();
      const cancel = () => mounted("POST", `${path}/cancel`, {}, cancelKey);
      const before = await angleSuggestionEffects();
      expect((await mounted("POST", `${path}/retry`, {})).status).toBe(503);
      expect((await cancel()).status).toBe(409);
      expect(await data(mounted("GET", path))).toEqual(created.body.data);
      // Controlled pending legacy request prior to admission by a worker.
      await fixture.client`UPDATE planning_requests SET state='pending',error_code=NULL,version=version+1 WHERE workspace_id=${workspaceId} AND id=${id}`;
      expect(await data(mounted("GET", path))).toMatchObject({
        canCancel: true,
      });
      const replies = await Promise.all([cancel(), cancel()]);
      expect(replies.map((item) => item.status)).toEqual([200, 200]);
      const status = await data(mounted("GET", path));
      expect(status).toMatchObject({
        state: "cancelled",
        canCancel: false,
        canRetry: false,
        version: 3,
      });
      for (const reply of replies) expect(reply.body.data).toEqual(status);
      expect(
        await fixture.client`SELECT count(*)::int AS total FROM identity_audit_events WHERE workspace_id=${workspaceId} AND action='planning.request.cancelled' AND target_id=${id}`,
      ).toEqual([{ total: 1 }]);
      expect(await angleSuggestionEffects()).toEqual(before);
    });

    it("keeps in-flight and unknown suggestions reconcilable and withholds internal error details", async () => {
      if (!fixture) throw Error("Missing Planning fixture");
      const audience = await data(
        mounted("POST", "audiences", { label: "Controlled pending operation" }),
      );
      const created = await mounted("POST", "angle-suggestions", {
        audienceId: audience.id,
      });
      expect(created.status).toBe(202);
      const id: string = created.body.data.id;
      const path = `requests/${id}`;
      const cancel = () => mounted("POST", `${path}/cancel`, {});
      const internal = "controlled-private-code";
      await fixture.client`UPDATE planning_requests SET state='failed',error_code=${internal} WHERE workspace_id=${workspaceId} AND id=${id}`;
      expect(JSON.stringify(await data(mounted("GET", path)))).not.toContain(
        internal,
      );
      expect(
        JSON.stringify(
          await data(
            mounted("GET", "angle-suggestions", undefined, randomUUID(), {
              audienceId: audience.id,
            }),
          ),
        ),
      ).not.toContain(internal);
      await fixture.client`UPDATE planning_requests SET state='running',error_code=NULL,lease_token=${randomUUID()},lease_expires_at=clock_timestamp()+interval '90 seconds' WHERE workspace_id=${workspaceId} AND id=${id}`;
      expect(await data(mounted("GET", path))).toMatchObject({
        state: "running",
        canCancel: false,
      });
      expect((await cancel()).status).toBe(409);
      await fixture.client`UPDATE planning_requests SET state='failed',lease_token=NULL,lease_expires_at=NULL,error_code='OUTCOME_UNKNOWN',provider_operation_id='controlled-operation' WHERE workspace_id=${workspaceId} AND id=${id}`;
      const unknown = await data(mounted("GET", path));
      expect(unknown).toMatchObject({
        errorCode: "OUTCOME_UNKNOWN",
        state: "failed",
        canCancel: false,
        canRetry: false,
      });
      expect((await cancel()).status).toBe(409);
      expect((await mounted("POST", `${path}/retry`, {})).status).toBe(503);
      expect(await data(mounted("GET", path))).toEqual(unknown);
      expect(
        await fixture.client`SELECT state,cancel_requested_at,provider_operation_id FROM planning_requests WHERE workspace_id=${workspaceId} AND id=${id}`,
      ).toEqual([
        {
          state: "failed",
          cancel_requested_at: null,
          provider_operation_id: "controlled-operation",
        },
      ]);
    });

    async function completeControlledRequest(
      requestId: string,
      output: object,
    ) {
      if (!fixture) throw new Error("Missing Planning fixture");
      vi.stubEnv("INTERNAL_JOB_SCOPES", "planning.jobs.run");
      vi.stubEnv(
        "INTERNAL_JOB_TOKEN",
        "controlled-native-planning-token-000000000000",
      );
      vi.stubEnv("PLANNING_RELAY_GATEWAY_URL", "");
      vi.stubEnv("PLANNING_RELAY_GATEWAY_TOKEN", "");
      // Controlled legacy producer fixture ONLY. Production never queues this
      // unavailable command. This represents an already-admitted non-Pilot
      // legacy request; actual store/worker below create all completion proof.
      await fixture.client`UPDATE planning_requests SET state='pending',error_code=NULL,next_attempt_at=clock_timestamp()-interval '1 second',version=version+1 WHERE workspace_id=${workspaceId} AND id=${requestId}`;
      const operationId = `controlled-operation-${randomUUID()}`;
      const reservationId = `controlled-reservation-${randomUUID()}`;
      const deliveryReference = `controlled-delivery-${randomUUID()}`;
      const runtime = createPlanningRelayRuntime(
        serviceCapabilityForCli("planning.jobs.run"),
      );
      const store = new PostgresRelayJobStore(
        runtime.database,
        runtime.authorize,
      );
      const billing: PlanningBillingPort = {
        reserve: vi.fn(async () => ({ reservationId })),
        capture: vi.fn(async () => {}),
        release: vi.fn(async () => {}),
        retainForReconciliation: vi.fn(async () => {}),
      };
      const producer = "suggestions" in output ? "angle" : "campaign";
      const dispatch = vi.fn(async () => ({
        operationId,
        adapterId: `controlled-native-${producer}-adapter`,
        modelId: `controlled-native-${producer}-model`,
        state: "completed" as const,
        output,
        billableDelivery: { reference: deliveryReference, units: 1 },
      }));
      const gateway = {
        dispatch,
        reconcile: vi.fn(async () => {
          throw Error("Unexpected controlled reconciliation");
        }),
      };
      const outcome = await runRelayBatch({
        store,
        billing,
        gateway,
        maxJobs: 1,
      });
      expect(outcome).toMatchObject({
        claimed: 1,
        completed: 1,
        unavailable: 0,
        failed: 0,
      });
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(billing.reserve).toHaveBeenCalledTimes(1);
      return { operationId, reservationId, deliveryReference };
    }

    async function campaignProposal(draft: object) {
      const thread = await data(
        mounted("POST", "threads", { title: "Controlled campaign" }),
      );
      const result = await mounted("POST", `threads/${thread.id}/messages`, {
        intent: "campaign",
        text: "Propose a campaign",
      });
      expect(result.status, JSON.stringify(result.body)).toBe(202);
      const { id: requestId, state } = result.body.data.request;
      expect(state).toBe("unavailable");
      await completeControlledRequest(requestId, {
        text: "Proposed campaign",
        proposal: draft,
      });
      const path = `requests/${requestId}`;
      const { proposal } = await data(mounted("GET", path));
      expect(proposal).toEqual({
        id: expect.any(String),
        state: "proposed",
        version: 1,
        draft,
        acceptedCampaignId: null,
      });
      return {
        path,
        requestId,
        proposalId: proposal.id,
        accept: `proposals/${proposal.id}/accept`,
        reject: `proposals/${proposal.id}/reject`,
      };
    }

    it("accepts a campaign proposal once across concurrent keys and replay into an editable metered draft", async () => {
      if (!fixture) throw Error("Missing Planning fixture");
      const audience = await data(
        mounted("POST", "audiences", { label: "Launch audience" }),
      );
      const angle = await data(
        mounted("POST", "angles", {
          audienceId: audience.id,
          name: "Launch angle",
          description: "Show the new launch",
        }),
      );
      const draft = {
        objectiveText: "Launch a new product",
        audienceId: audience.id,
        angleIds: [angle.id],
      };
      const { path, accept, reject } = await campaignProposal(draft);
      await enrollWithPlanningOpening();
      const key = randomUUID();
      const body = { expectedVersion: 1 };
      expect(
        (await mounted("POST", accept, { expectedVersion: 2 })).status,
      ).toBe(409);
      const [first, second] = await Promise.all([
        data(mounted("POST", accept, body, key)),
        data(mounted("POST", accept, body)),
      ]);
      expect(first).toMatchObject({
        state: "accepted",
        version: 2,
        acceptedCampaignId: expect.any(String),
      });
      expect(second).toEqual(first);
      expect(await data(mounted("POST", accept, body, key))).toEqual(first);
      expect(
        (await mounted("POST", accept, { expectedVersion: 2 }, key)).status,
      ).toBe(409);
      expect(
        (await mounted("POST", reject, { expectedVersion: 2 })).status,
      ).toBe(409);
      bound.sessionId = "proposal-reload";
      expect((await data(mounted("GET", path))).proposal).toEqual(first);
      const campaignPath = `campaigns/${first.acceptedCampaignId}`;
      expect(await data(mounted("GET", campaignPath))).toMatchObject({
        ...draft,
        state: "draft",
        version: 1,
      });
      await data(
        mounted("PATCH", campaignPath, {
          expectedVersion: 1,
          objectiveText: "Edited launch goal",
        }),
      );
      expect(await data(mounted("POST", accept, body))).toEqual(first);
      expect(
        await fixture.client`SELECT id,state,objective_text,review_brief_id FROM planning_campaigns WHERE workspace_id=${workspaceId}`,
      ).toEqual([
        {
          id: first.acceptedCampaignId,
          state: "draft",
          objective_text: "Edited launch goal",
          review_brief_id: null,
        },
      ]);
      expect(
        (await auditRows()).filter(
          (row) => row.action === "planning.campaign.created",
        ),
      ).toHaveLength(1);
      expect(await planningUsage()).toEqual({ used: "1", held: "0" });
    });

    it.each(["accepted", "proposed", "captured"])(
      "recovers campaign proposal state %s after processing pending capture once",
      async (phase) => {
        if (!fixture) throw Error("Missing Planning fixture");
        const { client } = fixture;
        const { path, accept, requestId } = await campaignProposal({
          objectiveText: "Launch a show",
        });
        const key = randomUUID();
        const decide = () =>
          data(mounted("POST", accept, { expectedVersion: 1 }, key));
        const committed = phase === "accepted" ? await decide() : null;
        const settlement =
          () => client`SELECT a.phase,a.settlement_state,o.state,o.attempts FROM planning_request_attempts a
            JOIN planning_billing_settlement_outbox o ON o.workspace_id=a.workspace_id AND o.attempt_id=a.id
            WHERE a.workspace_id=${workspaceId} AND a.request_id=${requestId} AND o.action='capture'`;
        expect(await settlement()).toEqual([
          {
            phase: "completed",
            settlement_state: "capture_pending",
            state: "pending",
            attempts: 0,
          },
        ]);
        await client`UPDATE planning_billing_settlement_outbox SET updated_at=clock_timestamp()-interval '10 seconds'
        WHERE workspace_id=${workspaceId} AND request_id=${requestId} AND action='capture'`;
        const run = async () => {
          const result = await runJobs(
            new Request(`${origin}/api/planning/internal/run`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${process.env.INTERNAL_JOB_TOKEN}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ maxJobs: 1 }),
            }),
          );
          expect(result.status).toBe(200);
        };
        if (phase === "captured") {
          const runtime = createPlanningRelayRuntime(
            serviceCapabilityForCli("planning.jobs.run"),
          );
          const capture = vi.fn(async () => {});
          await runRelayBatch({
            store: new PostgresRelayJobStore(
              runtime.database,
              runtime.authorize,
            ),
            billing: { ...runtime.billing, capture },
            gateway: null,
            maxJobs: 1,
          });
          expect(capture).toHaveBeenCalledTimes(1);
        } else await run();
        const after = await settlement();
        expect(after).toEqual([
          {
            phase: "completed",
            settlement_state: phase === "captured" ? "captured" : "unknown",
            state: phase === "captured" ? "succeeded" : "unknown",
            attempts: 1,
          },
        ]);
        const reloaded = await data(mounted("GET", path));
        expect(reloaded.proposal).toMatchObject(
          committed ?? { state: "proposed" },
        );
        const accepted = await decide();
        expect(accepted).toMatchObject({
          state: "accepted",
          acceptedCampaignId: expect.any(String),
        });
        if (committed) expect(accepted).toEqual(committed);
        expect((await data(mounted("GET", path))).proposal).toEqual(accepted);
        await run();
        expect(await settlement()).toEqual(after);
        expect(
          await client`SELECT id FROM planning_campaigns WHERE workspace_id=${workspaceId}`,
        ).toEqual([{ id: accepted.acceptedCampaignId }]);
        await client`UPDATE planning_billing_settlement_outbox SET delivery_reference='wrong' WHERE workspace_id=${workspaceId} AND request_id=${requestId}`;
        expect((await data(mounted("GET", path))).proposal).toBeUndefined();
      },
    );

    it("rolls back the campaign proposal, campaign and audit when capacity is full", async () => {
      if (!fixture) throw Error("Missing Planning fixture");
      const { path, accept, reject } = await campaignProposal({
        objectiveText: "Launch on Friday",
      });
      await fixture.client`INSERT INTO planning_campaigns(workspace_id,created_by)
        SELECT ${workspaceId}::uuid,${actorId}::uuid FROM generate_series(1,10)`;
      await enrollDefault();
      expect(
        (await mounted("POST", accept, { expectedVersion: 1 })).status,
      ).toBe(429);
      expect((await data(mounted("GET", path))).proposal).toMatchObject({
        state: "proposed",
        version: 1,
      });
      expect(await planningUsage()).toEqual({ used: "10", held: "0" });
      expect(await auditRows()).toHaveLength(0);
      expect(
        await data(mounted("POST", reject, { expectedVersion: 1 })),
      ).toMatchObject({ state: "rejected" });
    });

    it("leaves stale campaign proposal references proposed and rejection final", async () => {
      if (!fixture) throw Error("Missing Planning fixture");
      const audience = await data(
        mounted("POST", "audiences", { label: "Launch audience" }),
      );
      const angle = await data(
        mounted("POST", "angles", {
          audienceId: audience.id,
          name: "Old angle",
          description: "Show the old launch",
        }),
      );
      const { path, accept, reject } = await campaignProposal({
        audienceId: audience.id,
        angleIds: [angle.id],
      });
      const selection = async () =>
        (await data(mounted("GET", path))).proposalSelection;
      expect(await selection()).toEqual({
        audienceName: "Launch audience",
        angleNames: ["Old angle"],
      });
      const body = { expectedVersion: 1 };
      await data(
        mounted("POST", `angles/${angle.id}/archive`, {
          expectedVersion: angle.version,
        }),
      );
      expect(await selection()).toEqual({
        audienceName: "Launch audience",
        angleNames: [null],
      });
      expect((await mounted("POST", accept, body)).status).toBe(422);
      await data(
        mounted("POST", `audiences/${audience.id}/archive`, {
          expectedVersion: audience.version,
        }),
      );
      expect((await mounted("POST", accept, body)).status).toBe(422);
      expect(await selection()).toEqual({
        audienceName: null,
        angleNames: [null],
      });
      expect((await data(mounted("GET", path))).proposal.state).toBe(
        "proposed",
      );
      const rejected = await data(mounted("POST", reject, body));
      expect(rejected).toMatchObject({
        state: "rejected",
        version: 2,
        acceptedCampaignId: null,
      });
      expect(await data(mounted("POST", reject, body))).toEqual(rejected);
      expect(
        (await mounted("POST", accept, { expectedVersion: 2 })).status,
      ).toBe(409);
      expect(
        await fixture.client`SELECT id FROM planning_campaigns WHERE workspace_id=${workspaceId}`,
      ).toEqual([]);
    });

    it("refuses a campaign proposal without exact requester, workspace and completion evidence, even on replay", async () => {
      if (!fixture) throw Error("Missing Planning fixture");
      const { path, requestId, accept, reject } = await campaignProposal({
        objectiveText: "Private launch",
      });
      const key = randomUUID();
      const body = { expectedVersion: 1 };
      const foreignWorkspace = randomUUID();
      await fixture.client.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${foreignWorkspace},'Other P19 workspace',${actorId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${foreignWorkspace},${actorId})`;
      });
      expect(
        (
          await mounted("POST", accept, body, key, {
            workspaceId: foreignWorkspace,
          })
        ).status,
      ).toBe(404);
      const owner = bound.clerkUserId;
      const memberId = randomUUID();
      bound.clerkUserId = `p19-member-${randomUUID()}`;
      await fixture.client`INSERT INTO users(id,clerk_user_id) VALUES(${memberId},${bound.clerkUserId})`;
      await fixture.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${memberId})`;
      expect((await data(mounted("GET", path))).proposal).toBeUndefined();
      expect((await mounted("POST", accept, body)).status).toBe(404);
      bound.clerkUserId = owner;
      await data(mounted("POST", reject, body, key));
      await fixture.client`UPDATE identity_workspaces SET owner_user_id=${memberId} WHERE id=${workspaceId}`;
      await fixture.client`DELETE FROM identity_memberships WHERE workspace_id=${workspaceId} AND user_id=${actorId}`;
      expect([403, 404]).toContain(
        (await mounted("POST", reject, body, key)).status,
      );
      await fixture.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${actorId})`;
      await fixture.client`UPDATE identity_workspaces SET owner_user_id=${actorId} WHERE id=${workspaceId}`;
      await fixture.client`UPDATE planning_proposals SET draft_payload='{"objectiveText":"Other launch"}' WHERE workspace_id=${workspaceId} AND request_id=${requestId}`;
      expect((await data(mounted("GET", path))).proposal).toBeUndefined();
      expect((await mounted("POST", reject, body, key)).status).toBe(404);
      expect(await auditRows()).toHaveLength(0);
    });

    async function completedAngleSuggestions(
      label = "Controlled completed P06 audience",
    ) {
      if (!fixture) throw new Error("Missing Planning fixture");
      const audience = await data(mounted("POST", "audiences", { label }));
      const created = await mounted("POST", "angle-suggestions", {
        audienceId: audience.id,
      });
      expect(created.status, JSON.stringify(created.body)).toBe(202);
      expect(created.body.data.state).toBe("unavailable");
      const requestId: string = created.body.data.id;
      const suggestions = Array.from({ length: 5 }, (_, index) => ({
        name: `${label} angle ${index + 1}`,
        description: `Controlled original description ${index + 1}`,
      }));
      const { operationId, reservationId, deliveryReference } =
        await completeControlledRequest(requestId, { suggestions });
      const [proof] =
        await fixture.client`SELECT r.state,r.provider_operation_id,a.ordinal,a.phase,a.remote_operation_id,a.billing_reservation_id,a.delivery_reference,a.validated_output,a.settlement_state,a.dispatch_marked_at,a.completed_at,a.ended_at FROM planning_requests r JOIN planning_request_attempts a ON a.workspace_id=r.workspace_id AND a.request_id=r.id AND a.ordinal=r.attempt WHERE r.workspace_id=${workspaceId} AND r.id=${requestId}`;
      expect(proof).toMatchObject({
        state: "succeeded",
        provider_operation_id: operationId,
        ordinal: 1,
        phase: "completed",
        remote_operation_id: operationId,
        billing_reservation_id: reservationId,
        delivery_reference: deliveryReference,
        validated_output: { kind: "angle_suggestion", suggestions },
      });
      expect(proof.dispatch_marked_at).not.toBeNull();
      expect(proof.completed_at).not.toBeNull();
      expect(proof.ended_at).not.toBeNull();
      expect(["capture_pending", "captured"]).toContain(proof.settlement_state);
      const [result] =
        await fixture.client`SELECT id FROM planning_suggestion_results WHERE workspace_id=${workspaceId} AND request_id=${requestId}`;
      expect(result?.id).toEqual(expect.any(String));
      return {
        audience,
        requestId,
        resultId: result.id as string,
        suggestions,
        operationId,
      };
    }

    it("reads real worker provenance and partially accepts exact ordered suggestions once across reload, edit and archive", async () => {
      if (!fixture) throw Error("Missing Planning fixture");
      const completed = await completedAngleSuggestions();
      const status = await data(
        mounted("GET", `requests/${completed.requestId}`),
      );
      expect(status).toMatchObject({
        kind: "angle_suggestion",
        state: "succeeded",
        audienceId: completed.audience.id,
        resultId: completed.resultId,
        canRetry: false,
        canCancel: false,
      });
      const result = await data(
        mounted("GET", `suggestion-results/${completed.resultId}`),
      );
      expect(result).toEqual({
        id: completed.resultId,
        requestId: completed.requestId,
        audienceId: completed.audience.id,
        adapterId: "controlled-native-angle-adapter",
        modelId: "controlled-native-angle-model",
        suggestions: completed.suggestions.map((row, index) => ({
          index,
          ...row,
          acceptedAngle: null,
        })),
      });
      const key = randomUUID();
      const command = { indices: [4, 1] };
      const accepted = await data(
        mounted(
          "POST",
          `suggestion-results/${completed.resultId}/accept`,
          command,
          key,
        ),
      );
      expect(accepted).toEqual({
        resultId: completed.resultId,
        audienceId: completed.audience.id,
        angleIds: [expect.any(String), expect.any(String)],
      });
      expect(new Set(accepted.angleIds).size).toBe(2);
      bound.sessionId = "reopened-accepted-suggestions";
      expect(
        await data(
          mounted(
            "POST",
            `suggestion-results/${completed.resultId}/accept`,
            command,
            key,
          ),
        ),
      ).toEqual(accepted);
      expect(
        (
          await mounted(
            "POST",
            `suggestion-results/${completed.resultId}/accept`,
            { indices: [1, 4] },
            key,
          )
        ).status,
      ).toBe(409);
      const angles = await data(
        mounted("GET", "angles", undefined, randomUUID(), {
          audienceId: completed.audience.id,
        }),
      );
      for (const [offset, index] of command.indices.entries())
        expect(
          angles.items.find(
            (a: { id: string }) => a.id === accepted.angleIds[offset],
          ),
        ).toMatchObject({
          ...completed.suggestions[index],
          provenance: "provider",
          version: 1,
          active: true,
        });
      const readback = await data(
        mounted("GET", `suggestion-results/${completed.resultId}`),
      );
      expect(
        readback.suggestions.map(
          (r: { acceptedAngle: { id: string } | null }) =>
            r.acceptedAngle?.id ?? null,
        ),
      ).toEqual([null, accepted.angleIds[1], null, null, accepted.angleIds[0]]);
      const edited = await data(
        mounted("PATCH", `angles/${accepted.angleIds[0]}`, {
          expectedVersion: 1,
          name: "Reviewed provider angle",
          description: "Explicit edited description",
        }),
      );
      expect(edited).toMatchObject({ provenance: "provider", version: 2 });
      expect(
        (
          await mounted("POST", `angles/${edited.id}/archive`, {
            expectedVersion: 2,
          })
        ).status,
      ).toBe(200);
      expect(
        await data(
          mounted(
            "POST",
            `suggestion-results/${completed.resultId}/accept`,
            command,
            key,
          ),
        ),
      ).toEqual(accepted);
      const mappings =
        await fixture.client`SELECT suggestion_index,angle_id,actor_id FROM planning_suggestion_acceptances WHERE workspace_id=${workspaceId} AND result_id=${completed.resultId} ORDER BY suggestion_index`;
      expect(mappings).toEqual([
        {
          suggestion_index: 1,
          angle_id: accepted.angleIds[1],
          actor_id: actorId,
        },
        {
          suggestion_index: 4,
          angle_id: accepted.angleIds[0],
          actor_id: actorId,
        },
      ]);
      expect(
        await fixture.client`SELECT count(*)::int AS total FROM planning_angles WHERE workspace_id=${workspaceId}`,
      ).toEqual([{ total: 2 }]);
      expect(
        await fixture.client`SELECT count(*)::int AS total FROM identity_audit_events WHERE workspace_id=${workspaceId} AND action='planning.angle_suggestion.accepted'`,
      ).toEqual([{ total: 1 }]);
      expect(
        await fixture.client`SELECT count(*)::int AS total FROM identity_audit_events WHERE workspace_id=${workspaceId} AND action='planning.angle.created'`,
      ).toEqual([{ total: 2 }]);
    });

    it("serializes overlapping acceptance commands and exact concurrent replay without duplicate angles", async () => {
      if (!fixture) throw Error("Missing Planning fixture");
      const completed = await completedAngleSuggestions(
        "Concurrent P06 audience",
      );
      const path = `suggestion-results/${completed.resultId}/accept`;
      const results = await Promise.all([
        mounted("POST", path, { indices: [0, 2] }),
        mounted("POST", path, { indices: [2, 3] }),
      ]);
      for (const result of results)
        expect(result.status, JSON.stringify(result.body)).toBe(200);
      expect(results[0].body.data.angleIds[1]).toBe(
        results[1].body.data.angleIds[0],
      );
      const key = randomUUID();
      const replay = await Promise.all([
        mounted("POST", path, { indices: [4] }, key),
        mounted("POST", path, { indices: [4] }, key),
      ]);
      expect(replay.map((r) => r.status)).toEqual([200, 200]);
      expect(replay[0].body.data).toEqual(replay[1].body.data);
      const selected = [
        ...results[0].body.data.angleIds,
        results[1].body.data.angleIds[1],
        replay[0].body.data.angleIds[0],
      ];
      expect(new Set(selected).size).toBe(4);
      expect(
        await fixture.client`SELECT count(*)::int AS total FROM planning_angles WHERE workspace_id=${workspaceId}`,
      ).toEqual([{ total: 4 }]);
      expect(
        await fixture.client`SELECT suggestion_index,angle_id FROM planning_suggestion_acceptances WHERE workspace_id=${workspaceId} AND result_id=${completed.resultId} ORDER BY suggestion_index`,
      ).toEqual(
        [0, 2, 3, 4].map((index, i) => ({
          suggestion_index: index,
          angle_id: selected[i],
        })),
      );
      for (const indices of [[], [0, 0], [-1], [5], [1.5]])
        expect((await mounted("POST", path, { indices })).status).toBe(422);
      expect(
        (
          await mounted("POST", path, {
            indices: [1],
            suggestions: [{ name: "Injected replacement" }],
          })
        ).status,
      ).toBe(422);
    });

    it("rolls back the entire acceptance, receipt and angles when the final safe audit fails, then retries the exact command", async () => {
      if (!fixture) throw Error("Missing Planning fixture");
      const completed = await completedAngleSuggestions(
        "Rollback P06 audience",
      );
      const before = await angleSuggestionEffects();
      const key = randomUUID();
      const path = `suggestion-results/${completed.resultId}/accept`;
      await fixture.client`ALTER TABLE identity_audit_events ADD CONSTRAINT fixture_reject_suggestion_accept CHECK(action<>'planning.angle_suggestion.accepted')`;
      try {
        expect(
          await mounted("POST", path, { indices: [0, 3] }, key),
        ).toMatchObject({
          status: 503,
          body: { error: { code: "FOUNDATION_UNAVAILABLE" } },
        });
        expect(await angleSuggestionEffects()).toEqual(before);
        expect(
          await fixture.client`SELECT count(*)::int AS total FROM planning_idempotency WHERE workspace_id=${workspaceId} AND key=${key}`,
        ).toEqual([{ total: 0 }]);
      } finally {
        await fixture.client`ALTER TABLE identity_audit_events DROP CONSTRAINT fixture_reject_suggestion_accept`;
      }
      const retried = await data(
        mounted("POST", path, { indices: [0, 3] }, key),
      );
      expect(retried.angleIds).toHaveLength(2);
      expect(
        await data(mounted("POST", path, { indices: [0, 3] }, key)),
      ).toEqual(retried);
      expect(
        await fixture.client`SELECT count(*)::int AS total FROM identity_audit_events WHERE workspace_id=${workspaceId} AND action='planning.angle_suggestion.accepted'`,
      ).toEqual([{ total: 1 }]);
    });

    it("links an identical manual angle without rewriting provenance and rejects a conflicting name atomically", async () => {
      if (!fixture) throw Error("Missing Planning fixture");
      const completed = await completedAngleSuggestions(
        "Collision P06 audience",
      );
      const identical = await data(
        mounted("POST", "angles", {
          audienceId: completed.audience.id,
          ...completed.suggestions[0],
        }),
      );
      const reused = await data(
        mounted("POST", `suggestion-results/${completed.resultId}/accept`, {
          indices: [0],
        }),
      );
      expect(reused.angleIds).toEqual([identical.id]);
      const page = await data(
        mounted("GET", "angles", undefined, randomUUID(), {
          audienceId: completed.audience.id,
        }),
      );
      expect(page.items).toEqual([
        expect.objectContaining({
          id: identical.id,
          provenance: "manual",
          version: 1,
          ...completed.suggestions[0],
        }),
      ]);
      expect(
        await fixture.client`SELECT request_id,provenance FROM planning_angles WHERE workspace_id=${workspaceId} AND id=${identical.id}`,
      ).toEqual([{ request_id: null, provenance: "manual" }]);
      await data(
        mounted("POST", "angles", {
          audienceId: completed.audience.id,
          name: completed.suggestions[2].name,
          description: "A conflicting manual description",
        }),
      );
      const before = await angleSuggestionEffects();
      expect(
        (
          await mounted(
            "POST",
            `suggestion-results/${completed.resultId}/accept`,
            { indices: [1, 2] },
          )
        ).status,
      ).toBe(409);
      expect(await angleSuggestionEffects()).toEqual(before);
      const readback = await data(
        mounted("GET", `suggestion-results/${completed.resultId}`),
      );
      expect(readback.suggestions[0].acceptedAngle).toMatchObject({
        id: identical.id,
        provenance: "manual",
      });
      expect(readback.suggestions[1].acceptedAngle).toBeNull();
      expect(readback.suggestions[2].acceptedAngle).toBeNull();
    });

    it("withholds status pointers, result content and acceptance when any real producer proof is missing or mismatched", async () => {
      if (!fixture) throw Error("Missing Planning fixture");
      const completed = await completedAngleSuggestions(
        "Proof-bound P06 audience",
      );
      const client = fixture.client;
      const before = await angleSuggestionEffects();
      const resultPath = `suggestion-results/${completed.resultId}`;
      const other = await data(
        mounted("POST", "audiences", { label: "Other current proof audience" }),
      );
      const [original] =
        await client`SELECT input_hash FROM planning_requests WHERE workspace_id=${workspaceId} AND id=${completed.requestId}`;
      // Each mutation is deliberately invalid historical evidence, not a new
      // supported producer. Restore the proof and recheck valid readback after
      // each probe, so a preceding failure cannot mask a later missing check.
      const probes: Array<[string, string, string, string, string?, string?]> =
        [
          [
            "request audience",
            "planning_requests",
            "audience_id=$3",
            "audience_id=$3",
            other.id,
            completed.audience.id,
          ],
          [
            "input audience",
            "planning_requests",
            "input=jsonb_build_object('audienceId',$3::text)",
            "input=jsonb_build_object('audienceId',$3::text)",
            other.id,
            completed.audience.id,
          ],
          [
            "input digest",
            "planning_requests",
            "input_hash=repeat('0',64)",
            "input_hash=$3",
            undefined,
            original.input_hash,
          ],
          [
            "blank adapter",
            "planning_suggestion_results",
            "adapter_id=E'\\t\\n'",
            "adapter_id='controlled-native-angle-adapter'",
          ],
          [
            "blank model",
            "planning_suggestion_results",
            "model_id=E'\\t'",
            "model_id='controlled-native-angle-model'",
          ],
          [
            "request operation",
            "planning_requests",
            "provider_operation_id='other-controlled-operation'",
            "provider_operation_id=$3",
          ],
          [
            "request state",
            "planning_requests",
            "state='failed'",
            "state='succeeded'",
          ],
          [
            "request cancellation",
            "planning_requests",
            "cancel_requested_at=clock_timestamp()",
            "cancel_requested_at=NULL",
          ],
          ["request attempt", "planning_requests", "attempt=2", "attempt=1"],
          [
            "request lease",
            "planning_requests",
            "lease_token=gen_random_uuid(),lease_expires_at=clock_timestamp()+interval '1 minute'",
            "lease_token=NULL,lease_expires_at=NULL",
          ],
          [
            "attempt phase",
            "planning_request_attempts",
            "phase='unknown'",
            "phase='completed'",
          ],
          [
            "attempt operation",
            "planning_request_attempts",
            "remote_operation_id='other-controlled-operation'",
            "remote_operation_id=$3",
          ],
          [
            "attempt reservation",
            "planning_request_attempts",
            "billing_reservation_id=NULL",
            "billing_reservation_id=(SELECT reservation_id FROM planning_billing_settlement_outbox WHERE workspace_id=$1 AND request_id=$2 AND action='capture')",
          ],
          [
            "dispatch stamp",
            "planning_request_attempts",
            "dispatch_marked_at=NULL",
            "dispatch_marked_at=started_at",
          ],
          [
            "completion stamp",
            "planning_request_attempts",
            "completed_at=NULL",
            "completed_at=ended_at",
          ],
          [
            "ended stamp",
            "planning_request_attempts",
            "ended_at=NULL",
            "ended_at=completed_at",
          ],
          [
            "attempt delivery",
            "planning_request_attempts",
            "delivery_reference='different-delivery'",
            "delivery_reference=(SELECT delivery_reference FROM planning_billing_settlement_outbox WHERE workspace_id=$1 AND request_id=$2 AND action='capture')",
          ],
          [
            "capture units",
            "planning_request_attempts",
            "billable_units=2",
            "billable_units=1",
          ],
          [
            "validated output",
            "planning_request_attempts",
            'validated_output=\'{"kind":"angle_suggestion","suggestions":[]}\'::jsonb',
            "validated_output=jsonb_build_object('kind','angle_suggestion','suggestions',(SELECT suggestions FROM planning_suggestion_results WHERE workspace_id=$1 AND request_id=$2))",
          ],
          [
            "result count",
            "planning_suggestion_results",
            "suggestions='[]'::jsonb",
            "suggestions=(SELECT validated_output->'suggestions' FROM planning_request_attempts WHERE workspace_id=$1 AND request_id=$2 AND ordinal=1)",
          ],
          [
            "adapter identity",
            "planning_suggestion_results",
            "adapter_id=''",
            "adapter_id='controlled-native-angle-adapter'",
          ],
          [
            "model identity",
            "planning_suggestion_results",
            "model_id=''",
            "model_id='controlled-native-angle-model'",
          ],
          [
            "capture binding",
            "planning_billing_settlement_outbox",
            "delivery_reference='different-capture-delivery'",
            "delivery_reference=(SELECT delivery_reference FROM planning_request_attempts WHERE workspace_id=$1 AND request_id=$2 AND ordinal=1)",
          ],
          [
            "capture action",
            "planning_billing_settlement_outbox",
            "action='retain'",
            "action='capture'",
          ],
        ];
      for (const [
        name,
        table,
        change,
        restore,
        invalidValue,
        originalValue,
      ] of probes) {
        const column = table === "planning_requests" ? "id" : "request_id";
        // Only fixed names/clauses from the table above. Bind values separately.
        const mutate = (clause: string, value = completed.operationId) =>
          client.unsafe(
            `UPDATE ${table} SET ${clause} WHERE workspace_id=$1 AND ${column}=$2`,
            [
              workspaceId,
              completed.requestId,
              ...(clause.includes("$3") ? [value] : []),
            ],
          );
        await mutate(change, invalidValue);
        try {
          const status = await data(
            mounted("GET", `requests/${completed.requestId}`),
          );
          expect(status.resultId, name).toBeNull();
          expect((await mounted("GET", resultPath)).status, name).toBe(404);
          expect(
            (await mounted("POST", `${resultPath}/accept`, { indices: [0] }))
              .status,
            name,
          ).toBe(404);
          expect(await angleSuggestionEffects(), name).toEqual(before);
        } finally {
          await mutate(restore, originalValue);
        }
        expect(
          (await mounted("GET", resultPath)).status,
          `restored ${name}`,
        ).toBe(200);
      }
    });

    it("denies completed results to another actor, foreign workspaces, archived audiences and revoked members without accepting", async () => {
      if (!fixture) throw Error("Missing Planning fixture");
      const completed = await completedAngleSuggestions(
        "Private P06 result audience",
      );
      const path = `suggestion-results/${completed.resultId}`;
      const owner = bound.clerkUserId;
      const memberId = randomUUID();
      bound.clerkUserId = `p06-result-member-${randomUUID()}`;
      await fixture.client`INSERT INTO users(id,clerk_user_id) VALUES(${memberId},${bound.clerkUserId})`;
      await fixture.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${memberId})`;
      expect((await mounted("GET", path)).status).toBe(404);
      expect(
        (await mounted("POST", `${path}/accept`, { indices: [0] })).status,
      ).toBe(404);
      bound.clerkUserId = owner;
      const foreignWorkspace = randomUUID();
      await fixture.client.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${foreignWorkspace},'Other P06 workspace',${actorId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${foreignWorkspace},${actorId})`;
      });
      const foreignAudience = await data(
        mounted(
          "POST",
          "audiences",
          { label: "Foreign active P06 audience" },
          randomUUID(),
          { workspaceId: foreignWorkspace },
        ),
      );
      expect(
        (
          await mounted("POST", "angle-suggestions", {
            audienceId: foreignAudience.id,
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await mounted("GET", path, undefined, randomUUID(), {
            workspaceId: foreignWorkspace,
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await mounted(
            "POST",
            `${path}/accept`,
            { indices: [0] },
            randomUUID(),
            { workspaceId: foreignWorkspace },
          )
        ).status,
      ).toBe(404);
      // Revoke before archiving so a missing audience cannot explain denial.
      await fixture.client`UPDATE identity_workspaces SET owner_user_id=${memberId} WHERE id=${workspaceId}`;
      await fixture.client`DELETE FROM identity_memberships WHERE workspace_id=${workspaceId} AND user_id=${actorId}`;
      expect([403, 404]).toContain((await mounted("GET", path)).status);
      expect([403, 404]).toContain(
        (await mounted("POST", `${path}/accept`, { indices: [0] })).status,
      );
      await fixture.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${actorId})`;
      await fixture.client`UPDATE identity_workspaces SET owner_user_id=${actorId} WHERE id=${workspaceId}`;
      expect((await mounted("GET", path)).status).toBe(200);
      expect(
        (
          await mounted("POST", `audiences/${completed.audience.id}/archive`, {
            expectedVersion: completed.audience.version,
          })
        ).status,
      ).toBe(200);
      expect((await mounted("GET", path)).status).toBe(404);
      expect(
        (await mounted("POST", `${path}/accept`, { indices: [0] })).status,
      ).toBe(404);
      expect(
        await fixture.client`SELECT count(*)::int AS total FROM planning_suggestion_acceptances WHERE workspace_id=${workspaceId}`,
      ).toEqual([{ total: 0 }]);
      expect(
        await fixture.client`SELECT count(*)::int AS total FROM planning_angles WHERE workspace_id=${workspaceId}`,
      ).toEqual([{ total: 0 }]);
    });

    async function readyManualDraft() {
      if (!fixture) throw new Error("Missing Planning fixture");
      expect(await enrollDefault()).toMatchObject({
        mutationBindingReady: true,
      });
      const goalKey = randomUUID();
      const goalInput = {
        text: "Grow local awareness through useful product stories",
        expectedVersion: null,
      };
      const goal = await data(
        mounted("PATCH", "objective", goalInput, goalKey),
      );
      expect(
        await data(mounted("PATCH", "objective", goalInput, goalKey)),
      ).toEqual(goal);
      bound.sessionId = "planning-reopened-session";
      expect(await data(mounted("GET", "objective"))).toMatchObject({
        text: goalInput.text,
        version: goal.version,
      });
      expect(
        (
          await mounted("PATCH", "objective", {
            text: "Stale write",
            expectedVersion: goal.version + 1,
          })
        ).status,
      ).toBe(409);
      const audience = await data(
        mounted("POST", "audiences", { label: "Local founders" }),
      );
      const angles: Array<{
        id: string;
        version: number;
        name: string;
        description: string;
      }> = [];
      for (let index = 0; index < 6; index++) {
        angles.push(
          await data(
            mounted("POST", "angles", {
              audienceId: audience.id,
              name: `Manual angle ${index + 1}`,
              description: `Useful product story ${index + 1}`,
            }),
          ),
        );
      }
      const anglePage = await data(
        mounted("GET", "angles", undefined, randomUUID(), {
          audienceId: audience.id,
        }),
      );
      expect(
        anglePage.items.map((item: { id: string }) => item.id).sort(),
      ).toEqual(angles.map((item) => item.id).sort());
      const connection = await connectManualPlanningYouTube(workspaceId);
      const accounts = await data(
        mounted("GET", "accounts", undefined, randomUUID(), {
          kind: "organic",
        }),
      );
      const account = accounts.items.find(
        (item: { id: string }) => item.id === connection.accountId,
      );
      expect(account).toMatchObject({ connected: true, usable: true });
      expect(typeof account.version).toBe("string");
      const campaign = await data(
        mounted("POST", "campaigns", { audienceId: audience.id }),
      );
      const selected = angles.slice(0, 5).map((angle) => angle.id);
      const draft = await data(
        mounted("PATCH", `campaigns/${campaign.id}`, {
          expectedVersion: campaign.version,
          objectiveText: goal.text,
          angleIds: selected,
          accountRefs: [
            { kind: "organic", id: account.id, sourceVersion: account.version },
          ],
          channel: "organic",
          format: "video",
          pace: "three_weekly",
          spokenCaptions: true,
          currentStep: 5,
        }),
      );
      expect(
        await data(mounted("GET", `campaigns/${campaign.id}`)),
      ).toMatchObject({
        angleIds: selected,
        state: "draft",
        version: draft.version,
      });
      const profileResponse = await readBrandProfile(
        new Request(`${origin}/api/brand/${workspaceId}/profile`),
        { params: Promise.resolve({ workspaceId }) },
      );
      const profileBody = await profileResponse.json();
      expect(profileResponse.status, JSON.stringify(profileBody)).toBe(200);
      const brandRef = {
        kind: "current",
        expectedKnowledgeRevision: profileBody.data.revision,
      };
      expect(Number.isSafeInteger(brandRef.expectedKnowledgeRevision)).toBe(
        true,
      );
      return {
        campaign,
        goal,
        draft,
        angles,
        selected,
        brandRef,
        audience,
        connection,
      };
    }

    it("removes a second account without advancing a stale selection or admitting unverified additions", async () => {
      if (!fixture) throw new Error("Missing Planning fixture");
      const { campaign, draft, brandRef } = await readyManualDraft();
      const path = `campaigns/${campaign.id}`;
      const detail = async () => data(mounted("GET", path));
      const { accountRefs } = await detail();
      const removedId = randomUUID();
      // A second historical selection no longer exists in Publishing.
      await fixture.client`INSERT INTO planning_campaign_accounts
        (workspace_id,campaign_id,kind,account_id,source_version)
        VALUES (${workspaceId},${campaign.id},'organic',${removedId},'historical')`;
      expect((await detail()).accountRefs).toHaveLength(2);
      vi.stubEnv("GOOGLE_CLIENT_ID", "");
      const edited = await data(
        mounted("PATCH", path, {
          expectedVersion: draft.version,
          accountRefs,
        }),
      );
      expect(await detail()).toMatchObject({
        version: edited.version,
        accountRefs,
      });
      expect(
        (
          await mounted("PATCH", path, {
            expectedVersion: edited.version,
            accountRefs: [
              ...accountRefs,
              { kind: "organic", id: removedId, sourceVersion: "historical" },
            ],
          })
        ).status,
      ).toBe(422);
      expect(
        (
          await mounted("POST", `${path}/review`, {
            expectedVersion: edited.version,
            brandRef,
          })
        ).status,
      ).toBe(409);
      expect(await detail()).toMatchObject({
        state: "draft",
        version: edited.version,
        accountRefs,
      });
    }, 30000);

    it("retains exact organic references on draft edits while paid or stale choices block review", async () => {
      const { campaign, draft, brandRef, connection } =
        await readyManualDraft();
      const path = `campaigns/${campaign.id}`;
      const detail = async () => data(mounted("GET", path));
      const { accountRefs } = await detail();
      expect(accountRefs).toEqual([
        {
          kind: "organic",
          id: connection.accountId,
          sourceVersion: expect.any(String),
        },
      ]);
      const calls = connection.calls.length;
      const both = await data(
        mounted("PATCH", path, {
          expectedVersion: draft.version,
          accountRefs,
          channel: "both",
          currentStep: 3,
        }),
      );
      expect(await detail()).toMatchObject({
        channel: "both",
        currentStep: 3,
        accountRefs,
      });
      expect(
        (
          await mounted("GET", "accounts", undefined, randomUUID(), {
            kind: "paid",
          })
        ).status,
      ).toBe(503);
      expect(
        (
          await mounted("POST", `${path}/review`, {
            expectedVersion: both.version,
            brandRef,
          })
        ).status,
      ).toBe(503);
      // Remove provider configuration to invalidate the live capability while
      // retaining the exact workspace, connection and saved account ID.
      vi.stubEnv("GOOGLE_CLIENT_ID", "");
      const choices = await data(
        mounted("GET", "accounts", undefined, randomUUID(), {
          kind: "organic",
        }),
      );
      const current = choices.items.find(
        (item: { id: string }) => item.id === connection.accountId,
      );
      expect(current.usable).toBe(false);
      expect(current.version).not.toBe(accountRefs[0].sourceVersion);
      const edited = await data(
        mounted("PATCH", path, {
          expectedVersion: both.version,
          accountRefs,
          channel: "organic",
          currentStep: 5,
        }),
      );
      expect(await detail()).toMatchObject({
        state: "draft",
        channel: "organic",
        version: edited.version,
        accountRefs,
      });
      expect(
        (
          await mounted("POST", `${path}/review`, {
            expectedVersion: edited.version,
            brandRef,
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await mounted("PATCH", path, {
            expectedVersion: edited.version,
            accountRefs: [
              { ...accountRefs[0], sourceVersion: current.version },
            ],
          })
        ).status,
      ).toBe(422);
      expect(await detail()).toMatchObject({
        state: "draft",
        version: edited.version,
        accountRefs,
      });
      await data(
        mounted("PATCH", path, {
          expectedVersion: edited.version,
          accountRefs: [],
          currentStep: 3,
        }),
      );
      expect(await detail()).toMatchObject({
        state: "draft",
        accountRefs: [],
        currentStep: 3,
      });
      expect(connection.calls).toHaveLength(calls);
    }, 30000);

    it("persists the mounted manual goal, angles and exact brief lifecycle through owner approval and revision", async () => {
      if (!fixture) throw new Error("Missing Planning fixture");
      const {
        campaign,
        goal,
        draft,
        angles,
        selected,
        brandRef,
        audience,
        connection,
      } = await readyManualDraft();
      const reviewKey = randomUUID();
      const reviewInput = { expectedVersion: draft.version, brandRef };
      const reviewed = await data(
        mounted(
          "POST",
          `campaigns/${campaign.id}/review`,
          reviewInput,
          reviewKey,
        ),
      );
      expect(
        await data(
          mounted(
            "POST",
            `campaigns/${campaign.id}/review`,
            reviewInput,
            reviewKey,
          ),
        ),
      ).toEqual(reviewed);
      const originalBrief = await data(
        mounted("GET", `briefs/${reviewed.briefId}`),
      );
      const frozenBriefBytes = JSON.stringify(originalBrief);
      expect(originalBrief).toMatchObject({
        campaignId: campaign.id,
        brandKnowledgeRevision: brandRef.expectedKnowledgeRevision,
        snapshot: {
          objective: { text: goal.text },
          angles: angles.slice(0, 5).map(({ id, name, description }) => ({
            id,
            name,
            description,
            provenance: "manual",
          })),
        },
      });
      expect(
        await data(mounted("GET", `campaigns/${campaign.id}/briefs`)),
      ).toEqual(originalBrief);
      expect((await data(mounted("GET", "review-queue"))).items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ campaignId: campaign.id }),
        ]),
      );
      const approved = await data(
        mounted("POST", `campaigns/${campaign.id}/approve`, {
          expectedVersion: reviewed.campaign.version,
          briefId: reviewed.briefId,
        }),
      );
      expect(
        await data(mounted("GET", `campaigns/${campaign.id}`)),
      ).toMatchObject({
        state: "approved",
        version: approved.campaign.version,
        reviewBriefId: reviewed.briefId,
      });
      const revised = await data(
        mounted("POST", `campaigns/${campaign.id}/revise`, {
          expectedVersion: approved.campaign.version,
        }),
      );
      expect(revised.campaign.state).toBe("draft");
      expect(
        await mounted("POST", `campaigns/${campaign.id}/approve`, {
          expectedVersion: revised.campaign.version,
          briefId: reviewed.briefId,
        }),
      ).toMatchObject({ status: 403, body: { error: { code: "FORBIDDEN" } } });
      expect(
        await data(mounted("GET", `campaigns/${campaign.id}`)),
      ).toMatchObject({ state: "draft", version: revised.campaign.version });
      // Reusing an angle in a second draft must not couple their selections.
      const other = await data(
        mounted("POST", "campaigns", { audienceId: audience.id }),
      );
      await data(
        mounted("PATCH", `campaigns/${other.id}`, {
          expectedVersion: other.version,
          angleIds: selected,
        }),
      );
      const renamed = await data(
        mounted("PATCH", `angles/${angles[0].id}`, {
          expectedVersion: angles[0].version,
          name: "Renamed manual angle",
        }),
      );
      expect(renamed.description).toBe(angles[0].description);
      const editedAngle = await data(
        mounted("PATCH", `angles/${angles[0].id}`, {
          expectedVersion: renamed.version,
          description: "Edited after immutable review",
        }),
      );
      expect(editedAngle.name).toBe("Renamed manual angle");
      const incomplete = await data(
        mounted("PATCH", `campaigns/${campaign.id}`, {
          expectedVersion: revised.campaign.version,
          angleIds: selected.slice(1),
          currentStep: 1,
        }),
      );
      bound.sessionId = "reopen-partial-selection";
      expect(
        await data(mounted("GET", `campaigns/${campaign.id}`)),
      ).toMatchObject({
        angleIds: selected.slice(1),
        currentStep: 1,
      });
      const activeAngles = () =>
        data(
          mounted("GET", "angles", undefined, randomUUID(), {
            audienceId: audience.id,
          }),
        );
      expect((await activeAngles()).items).toContainEqual(editedAngle);
      expect(await data(mounted("GET", `campaigns/${other.id}`))).toMatchObject(
        { angleIds: selected },
      );
      expect(await data(mounted("GET", `briefs/${reviewed.briefId}`))).toEqual(
        originalBrief,
      );
      expect(
        (
          await mounted("PATCH", `angles/${angles[0].id}`, {
            expectedVersion: angles[0].version,
            name: "Stale rename",
          })
        ).status,
      ).toBe(409);
      await data(
        mounted("POST", `angles/${angles[0].id}/archive`, {
          expectedVersion: editedAngle.version,
        }),
      );
      bound.sessionId = "reopen-after-archive";
      expect((await activeAngles()).items).not.toContainEqual(
        expect.objectContaining({ id: editedAngle.id }),
      );
      const retained = await data(mounted("GET", `campaigns/${other.id}`));
      expect(retained.angleIds).toEqual(selected);
      expect(
        await mounted("PATCH", `campaigns/${other.id}`, {
          expectedVersion: retained.version,
          currentStep: 2,
        }),
      ).toMatchObject({
        status: 422,
        body: { error: { code: "VALIDATION_ERROR" } },
      });
      await data(
        mounted("POST", `campaigns/${other.id}/archive`, {
          expectedVersion: retained.version,
        }),
      );
      const successorAngles = angles.slice(1, 6).map((angle) => angle.id);
      const changed = await data(
        mounted("PATCH", `campaigns/${campaign.id}`, {
          expectedVersion: incomplete.version,
          angleIds: successorAngles,
          currentStep: 5,
        }),
      );
      expect(
        JSON.stringify(
          await data(mounted("GET", `briefs/${reviewed.briefId}`)),
        ),
      ).toBe(frozenBriefBytes);
      const nextReview = await data(
        mounted("POST", `campaigns/${campaign.id}/review`, {
          expectedVersion: changed.version,
          brandRef,
        }),
      );
      expect(nextReview.briefId).not.toBe(reviewed.briefId);
      const successor = await data(
        mounted("GET", `briefs/${nextReview.briefId}`),
      );
      expect(
        successor.snapshot.angles.map((angle: { id: string }) => angle.id),
      ).toEqual(successorAngles);
      expect(
        await mounted("POST", `campaigns/${campaign.id}/approve`, {
          expectedVersion: nextReview.campaign.version,
          briefId: reviewed.briefId,
        }),
      ).toMatchObject({ status: 403, body: { error: { code: "FORBIDDEN" } } });
      expect(
        await data(mounted("GET", `campaigns/${campaign.id}`)),
      ).toMatchObject({
        state: "review",
        version: nextReview.campaign.version,
        reviewBriefId: nextReview.briefId,
      });
      const nextApproved = await data(
        mounted("POST", `campaigns/${campaign.id}/approve`, {
          expectedVersion: nextReview.campaign.version,
          briefId: nextReview.briefId,
        }),
      );
      const archived = await data(
        mounted("POST", `campaigns/${campaign.id}/archive`, {
          expectedVersion: nextApproved.campaign.version,
        }),
      );
      expect(
        await data(mounted("GET", `campaigns/${campaign.id}`)),
      ).toMatchObject({
        state: "archived",
        version: archived.campaign.version,
      });
      expect(
        (
          await mounted("PATCH", `campaigns/${campaign.id}`, {
            expectedVersion: archived.campaign.version,
            objectiveText: "Archived edit",
          })
        ).status,
      ).toBe(409);
      expect(
        JSON.stringify(
          await data(mounted("GET", `briefs/${reviewed.briefId}`)),
        ),
      ).toBe(frozenBriefBytes);
      expect(connection.calls).toHaveLength(2);
      const [usage] =
        await fixture.client`SELECT used::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='planning.campaigns'`;
      expect(usage.used).toBe("0");
    }, 60_000);

    // Hold the selected angle while the first request reaches it. Observe
    // the second request blocked on the first before releasing either.
    async function raceAngleCommands(
      angleId: string,
      first: () => ReturnType<typeof mounted>,
      second: () => ReturnType<typeof mounted>,
    ) {
      if (!fixture) throw new Error("Missing Planning fixture");
      const { client } = fixture;
      const waiter = async (blocker: number) => {
        const deadline = Date.now() + 2_000;
        while (Date.now() < deadline) {
          const [row] = await client`
            SELECT pid FROM pg_stat_activity
            WHERE datname=current_database() AND ${blocker}::int=ANY(pg_blocking_pids(pid))
          `;
          if (row) return Number(row.pid);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error("Did not observe the expected Planning lock wait");
      };
      const pending: ReturnType<typeof mounted>[] = [];
      try {
        await client.begin(async (tx) => {
          const [lock] =
            await tx`SELECT pg_backend_pid() AS pid FROM planning_angles
            WHERE workspace_id=${workspaceId} AND id=${angleId} FOR UPDATE`;
          pending.push(first());
          const firstPid = await waiter(lock.pid);
          pending.push(second());
          await waiter(firstPid);
        });
        return await Promise.all(pending);
      } finally {
        await Promise.allSettled(pending);
      }
    }

    for (const action of ["review", "approve"] as const)
      for (const mutation of ["edit", "archive"] as const)
        it.each(["campaign", "angle"] as const)(
          `serializes ${action} against angle ${mutation} with %s first`,
          async (first) => {
            if (!fixture) throw new Error("Missing Planning fixture");
            const { draft, campaign, angles, brandRef } =
              await readyManualDraft();
            const path = `campaigns/${campaign.id}`;
            const reviewInput = { expectedVersion: draft.version, brandRef };
            const reviewed =
              action === "approve"
                ? await data(mounted("POST", `${path}/review`, reviewInput))
                : null;
            const key = randomUUID();
            const transition = () =>
              mounted(
                "POST",
                `${path}/${action}`,
                reviewed
                  ? {
                      expectedVersion: reviewed.campaign.version,
                      briefId: reviewed.briefId,
                    }
                  : reviewInput,
                key,
              );
            const angle = angles[0];
            const edit = {
              name: "Revised story",
              description: "Complete replacement description",
            };
            const mutate = () =>
              mutation === "edit"
                ? mounted("PATCH", `angles/${angle.id}`, {
                    expectedVersion: angle.version,
                    ...edit,
                  })
                : mounted("POST", `angles/${angle.id}/archive`, {
                    expectedVersion: angle.version,
                  });
            const [outcome, change] =
              first === "campaign"
                ? await raceAngleCommands(angle.id, transition, mutate)
                : (
                    await raceAngleCommands(angle.id, mutate, transition)
                  ).reverse();
            expect(change.status, JSON.stringify(change.body)).toBe(200);
            expect(change.body.data).toMatchObject({
              id: angle.id,
              version: angle.version + 1,
              ...(mutation === "edit" ? edit : { active: false }),
            });
            bound.sessionId = "reopened-after-race";
            const current = await data(mounted("GET", path));
            if (first === "campaign") {
              expect(outcome.status, JSON.stringify(outcome.body)).toBe(200);
              expect(current.state).toBe(reviewed ? "approved" : "review");
            } else {
              expect(outcome.status, JSON.stringify(outcome.body)).toBe(
                reviewed ? 403 : 409,
              );
              expect(current.state).toBe(reviewed ? "review" : "draft");
              if (!reviewed) {
                expect(outcome.body.error.code).toBe("CONFLICT");
                expect(
                  await fixture.client`SELECT id FROM planning_briefs WHERE workspace_id=${workspaceId} AND campaign_id=${campaign.id}`,
                ).toHaveLength(0);
                const retry = await transition();
                expect(retry.status, JSON.stringify(retry.body)).toBe(
                  mutation === "edit" ? 200 : 422,
                );
                if (mutation === "archive") {
                  expect((await data(mounted("GET", path))).state).toBe(
                    "draft",
                  );
                  expect(
                    await fixture.client`SELECT id FROM planning_briefs WHERE workspace_id=${workspaceId} AND campaign_id=${campaign.id}`,
                  ).toHaveLength(0);
                  return;
                }
              }
            }
            const brief = await data(mounted("GET", `${path}/briefs`));
            if (reviewed) expect(brief.id).toBe(reviewed.briefId);
            const expected = angles
              .slice(0, 5)
              .map(({ id, name, description }) => ({
                id,
                name,
                description,
                provenance: "manual",
              }));
            if (first === "angle" && !reviewed)
              Object.assign(expected[0], edit);
            expect(brief.snapshot.angles).toEqual(expected);
            const events =
              await fixture.client`SELECT kind FROM planning_brief_events WHERE workspace_id=${workspaceId} AND brief_id=${brief.id} ORDER BY campaign_version`;
            expect(events.map((row) => row.kind)).toEqual(
              current.state === "approved"
                ? ["submitted", "approved"]
                : ["submitted"],
            );
          },
          60_000,
        );

    it("records one creation and one archive for repeated requests", async () => {
      const createKey = randomUUID();
      const created = await post("campaigns", {}, createKey);
      expect(created.status).toBe(200);
      const campaign = created.body.data;
      expect(campaign).toMatchObject({ state: "draft", version: 1 });
      const archiveKey = randomUUID();
      const path = `campaigns/${campaign.id}/archive`;
      const archived = await post(path, { expectedVersion: 1 }, archiveKey);
      expect(archived.status).toBe(200);
      expect(archived.body.data.campaign).toMatchObject({
        id: campaign.id,
        state: "archived",
        version: 2,
      });
      const replays = await Promise.all([
        post("campaigns", {}, createKey),
        post(path, { expectedVersion: 1 }, archiveKey),
      ]);
      expect(replays.map(({ status }) => status)).toEqual([200, 200]);
      expect(replays.map(({ body }) => body.data)).toEqual([
        campaign,
        archived.body.data,
      ]);
      expect(await auditRows()).toEqual(
        ["planning.campaign.archived", "planning.campaign.created"].map(
          (action) => ({
            action,
            target_id: campaign.id,
            actor_user_id: actorId,
          }),
        ),
      );
    });

    it("limits member audience access to reading the current workspace", async () => {
      if (!fixture) throw new Error("Missing Planning fixture");
      const created = await data(
        mounted("POST", "audiences", { label: "Local readers" }),
      );
      const audience = await data(mounted("GET", "audiences"));
      const memberId = randomUUID();
      bound.clerkUserId = `planning-audience-${memberId}`;
      await fixture.client`INSERT INTO users(id,clerk_user_id) VALUES(${memberId},${bound.clerkUserId})`;
      expect((await mounted("GET", "audiences")).status).toBe(404);
      await fixture.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${memberId})`;
      expect(await data(mounted("GET", "audiences"))).toEqual(audience);
      expect(
        (await mounted("POST", "audiences", { label: "New audience" })).status,
      ).toBe(403);
      expect(
        (
          await mounted("PATCH", `audiences/${created.id}`, {
            label: "Changed",
            expectedVersion: created.version,
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await mounted("POST", `audiences/${created.id}/archive`, {
            expectedVersion: created.version,
          })
        ).status,
      ).toBe(403);
      expect(await data(mounted("GET", "audiences"))).toEqual(audience);
      await fixture.client`DELETE FROM identity_memberships WHERE workspace_id=${workspaceId} AND user_id=${memberId}`;
      expect((await mounted("GET", "audiences")).status).toBe(404);
    });

    it("retains complete workspace chat titles through create, exact rename replay, conflict and a second session", async () => {
      if (!fixture) throw Error("Missing Planning fixture");
      const title = "🚲".repeat(120);
      const key = randomUUID();
      const thread = await data(mounted("POST", "threads", { title }, key));
      expect(thread.title).toBe(title);
      expect(
        await data(mounted("POST", "threads", { title }, key)),
      ).toMatchObject({ id: thread.id, title });
      const path = `threads/${thread.id}`;
      const input = {
        title: `x${"🎤".repeat(119)}`,
        expectedVersion: thread.version,
      };
      const renameKey = randomUUID();
      const renamed = await data(mounted("PATCH", path, input, renameKey));
      expect(renamed).toEqual({
        id: thread.id,
        title: input.title,
        version: 2,
      });
      expect(await data(mounted("PATCH", path, input, renameKey))).toEqual(
        renamed,
      );
      expect(
        (await mounted("PATCH", path, { ...input, title: "Other" }, renameKey))
          .status,
      ).toBe(409);
      expect(
        (await mounted("PATCH", path, { ...input, title: "Newer" })).status,
      ).toBe(409);
      expect(
        (
          await mounted("PATCH", path, {
            title: `${title}x`,
            expectedVersion: 2,
          })
        ).status,
      ).toBe(422);
      bound.sessionId = "workspace-chat-reload";
      expect(await data(mounted("GET", path))).toMatchObject(renamed);
      expect((await data(mounted("GET", "threads"))).items).toMatchObject([
        renamed,
      ]);
      expect(
        await fixture.client`SELECT action FROM identity_audit_events WHERE workspace_id=${workspaceId} AND target_id=${thread.id} ORDER BY action`,
      ).toEqual([
        { action: "planning.thread.created" },
        { action: "planning.thread.renamed" },
      ]);
    });

    it("pages all five workspace chat intents in both directions and protects history after revocation", async () => {
      if (!fixture) throw Error("Missing Planning fixture");
      vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", "false");
      const thread = await data(
        mounted("POST", "threads", { title: "Workspace chat" }),
      );
      const path = `threads/${thread.id}`,
        messages = `${path}/messages`;
      const intents = ["general", "image", "video", "script", "campaign"];
      for (const intent of intents) {
        const command = { intent, text: `Saved ${intent}` };
        const key = randomUUID();
        const sent = await mounted("POST", messages, command, key);
        expect(sent.status, JSON.stringify(sent.body)).toBe(202);
        expect(sent.body.data.request).toMatchObject({
          state: "unavailable",
          error_code: ["general", "campaign"].includes(intent)
            ? "RUNNER_UNAVAILABLE"
            : "CREATIVE_HANDOFF_UNAVAILABLE",
        });
        const replay = await mounted("POST", messages, command, key);
        expect(replay.body.data.message.id).toBe(sent.body.data.message.id);
      }
      bound.sessionId = "workspace-chat-paging";
      const page = (query: Record<string, string>) =>
        data(
          mounted("GET", messages, undefined, randomUUID(), {
            pageSize: "2",
            ...query,
          }),
        );
      const latest = await page({});
      expect(latest.nextBeforeSequence).toBe(4);
      const previous = await page({
        beforeSequence: String(latest.nextBeforeSequence),
      });
      expect(previous.nextBeforeSequence).toBe(2);
      const first = await page({
        beforeSequence: String(previous.nextBeforeSequence),
      });
      expect(first.nextBeforeSequence).toBeNull();
      const all = [...first.items, ...previous.items, ...latest.items];
      expect(
        all.map((row) => [
          Number(row.sequence),
          row.intent,
          row.text,
          row.role,
        ]),
      ).toEqual(
        intents.map((intent, i) => [i + 1, intent, `Saved ${intent}`, "user"]),
      );
      const forward = await page({ afterSequence: "0" });
      expect(forward.items).toEqual(all.slice(0, 2));
      expect(forward.nextAfterSequence).toBe(2);
      expect((await page({ afterSequence: "2" })).items).toEqual(
        all.slice(2, 4),
      );
      const invalidPages: Record<string, string>[] = [
        { pageSize: "101" },
        { beforeSequence: "NaN" },
        { beforeSequence: "-1" },
        { afterSequence: "1", beforeSequence: "4" },
      ];
      for (const query of invalidPages) {
        expect(
          (await mounted("GET", messages, undefined, randomUUID(), query))
            .status,
        ).toBe(422);
      }
      const foreignWorkspace = randomUUID();
      const other = randomUUID();
      await fixture.client.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${foreignWorkspace},'Other chat workspace',${actorId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${foreignWorkspace},${actorId})`;
        await tx`INSERT INTO users(id,clerk_user_id) VALUES(${other},${`p16-other-${randomUUID()}`})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${other})`;
      });
      const rename = { title: "Foreign edit", expectedVersion: 6 };
      for (const query of [
        { workspaceId: foreignWorkspace },
        { workspaceId },
      ]) {
        if (query.workspaceId === workspaceId) {
          await fixture.client`UPDATE identity_workspaces SET owner_user_id=${other} WHERE id=${workspaceId}`;
          await fixture.client`DELETE FROM identity_memberships WHERE workspace_id=${workspaceId} AND user_id=${actorId}`;
        }
        expect(
          (await mounted("GET", path, undefined, randomUUID(), query)).status,
        ).toBe(404);
        expect(
          (
            await mounted("GET", messages, undefined, randomUUID(), {
              ...query,
              beforeSequence: "4",
            })
          ).status,
        ).toBe(404);
        expect(
          (await mounted("PATCH", path, rename, randomUUID(), query)).status,
        ).toBe(404);
      }
    });

    it("records one creation per selected-audience or Performance draft by a current member", async () => {
      if (!fixture) throw new Error("Missing Planning fixture");
      const audience = await post("audiences", {
        label: "Returning customers",
      });
      expect(audience.status).toBe(200);
      await fixture.client`
        INSERT INTO planning_campaigns(workspace_id,created_by)
        SELECT ${workspaceId}::uuid,${actorId}::uuid FROM generate_series(1,8)
      `;
      expect(await enrollDefault()).toMatchObject({
        remaining: "2",
        mutationBindingReady: true,
      });
      const memberId = randomUUID();
      bound.clerkUserId = `planning-member-${randomUUID()}`;
      await fixture.client.begin(async (tx) => {
        await tx`INSERT INTO users(id,clerk_user_id) VALUES(${memberId},${bound.clerkUserId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${memberId})`;
      });

      const selectedKey = randomUUID();
      const input = { audienceId: audience.body.data.id };
      const selected = await post("campaigns", input, selectedKey);
      expect(selected.status).toBe(200);
      expect(selected.body.data).toMatchObject(input);
      const selectedReplay = await post("campaigns", input, selectedKey);
      expect(selectedReplay.body.data).toEqual(selected.body.data);

      const actor = await requireActor();
      const command = {
        requestKey: randomUUID(),
        payload: {
          recommendationId: randomUUID(),
          sourceVersion: "1",
          draft: input,
        },
        evidenceHash: "a".repeat(64),
        authorizationVersion: 1,
      };
      const handoff = (inputCommand = command) => {
        if (!fixture) throw new Error("Missing Planning fixture");
        return fixture.db.transaction(async (tx) =>
          performancePlanningHandoff.acceptRecommendation({
            transaction: tx,
            context: await requireWorkspaceInTransaction(
              tx,
              actor,
              workspaceId,
              "member",
            ),
            command: inputCommand,
          }),
        );
      };
      const accepted = await handoff();
      expect(accepted.replayed).toBe(false);
      expect(await handoff()).toEqual({
        acknowledgmentId: accepted.acknowledgmentId,
        replayed: true,
      });
      const [receipt] = await fixture.client`
      SELECT campaign_id FROM planning_recommendation_receipts
      WHERE workspace_id=${workspaceId} AND id=${accepted.acknowledgmentId}
    `;
      await expect(
        handoff({ ...command, requestKey: randomUUID() }),
      ).rejects.toMatchObject({
        code: "RATE_LIMITED",
        status: 429,
      });
      expect(await planningUsage()).toEqual({ used: "10", held: "0" });
      const audits = await auditRows();
      expect(audits).toHaveLength(2);
      expect(audits).toEqual(
        [selected.body.data.id, receipt.campaign_id].sort().map((id) => ({
          action: "planning.campaign.created",
          target_id: id,
          actor_user_id: memberId,
        })),
      );
    });

    it("rolls back the draft and idempotency record when its audit cannot be written", async () => {
      if (!fixture) throw new Error("Missing Planning fixture");
      const key = randomUUID();
      await fixture.client`
        ALTER TABLE identity_audit_events ADD CONSTRAINT fixture_reject_campaign_creation
          CHECK (action <> 'planning.campaign.created')
      `;
      expect(await post("campaigns", {}, key)).toMatchObject({
        status: 503,
        body: { error: { code: "FOUNDATION_UNAVAILABLE" } },
      });
      const [counts] = await fixture.client`
        SELECT
          (SELECT count(*)::int FROM planning_campaigns WHERE workspace_id=${workspaceId}) AS drafts,
          (SELECT count(*)::int FROM planning_idempotency WHERE workspace_id=${workspaceId}) AS commands
      `;
      expect(counts).toEqual({ drafts: 0, commands: 0 });
      await fixture.client`
        ALTER TABLE identity_audit_events DROP CONSTRAINT fixture_reject_campaign_creation
      `;
      expect((await post("campaigns", {}, key)).status).toBe(200);
      expect(await auditRows()).toHaveLength(1);
    });

    it("admits one last-slot request, releases an opening slot, and prevents unmetered writes", async () => {
      if (!fixture) throw new Error("Missing Planning fixture");
      const opening = await fixture.client`
        INSERT INTO planning_campaigns(workspace_id,created_by)
        SELECT ${workspaceId}::uuid,${actorId}::uuid FROM generate_series(1,9)
        RETURNING id
      `;
      expect(await enrollDefault()).toMatchObject({
        remaining: "1",
        mutationBindingReady: true,
      });
      const keys = [randomUUID(), randomUUID()];
      const requests = await Promise.all(
        keys.map((key) => post("campaigns", {}, key)),
      );
      expect(requests.map(({ status }) => status).sort()).toEqual([200, 429]);
      const winner = requests.findIndex(({ status }) => status === 200);
      const blocked = requests.find(({ status }) => status === 429);
      expect(blocked?.body.error.code).toBe("RATE_LIMITED");
      expect(await planningUsage()).toEqual({ used: "10", held: "0" });
      await expect(
        fixture.client`
          INSERT INTO planning_campaigns(workspace_id,created_by) VALUES(${workspaceId},${actorId})
        `,
      ).rejects.toThrow(/lacks its original capacity effect/u);

      expect((await post("campaigns", {}, keys[winner])).body.data).toEqual(
        requests[winner].body.data,
      );
      const path = `campaigns/${opening[0].id}/archive`;
      const archiveKey = randomUUID();
      const first = await post(path, { expectedVersion: 1 }, archiveKey);
      expect(first.status).toBe(200);
      expect(await planningUsage()).toEqual({ used: "9", held: "0" });
      expect(
        (await post(path, { expectedVersion: 1 }, archiveKey)).body.data,
      ).toEqual(first.body.data);
      expect(await planningUsage()).toEqual({ used: "9", held: "0" });
      const archived = await post(
        `campaigns/${requests[winner].body.data.id}/archive`,
        { expectedVersion: 1 },
      );
      expect(archived.status).toBe(200);
      expect(await planningUsage()).toEqual({ used: "8", held: "0" });
      expect((await post("campaigns", {}, keys[1 - winner])).status).toBe(200);
      expect(await planningUsage()).toEqual({ used: "9", held: "0" });
    });

    it("preserves the original archive after grant revocation", async () => {
      if (!fixture) throw new Error("Missing Planning fixture");
      await enrollDefault();
      const key = randomUUID();
      const original = await post("campaigns", {}, key);
      expect(original.status).toBe(200);
      await fixture.client`
        UPDATE billing_pilot_grants SET state='revoked',revoked_at=clock_timestamp()
        WHERE workspace_id=${workspaceId} AND state='active'
      `;
      expect((await post("campaigns", {})).status).toBe(503);
      expect((await post("campaigns", {}, key)).body.data).toEqual(
        original.body.data,
      );
      expect(
        (
          await post(`campaigns/${original.body.data.id}/archive`, {
            expectedVersion: 1,
          })
        ).status,
      ).toBe(200);
      expect(await planningUsage()).toEqual({ used: "0", held: "0" });
    });

    it("preserves legacy archive with no falsely credited slot when baseline recovery is required", async () => {
      if (!fixture) throw new Error("Missing Planning fixture");
      const draft = await post("campaigns", {});
      expect(draft.status).toBe(200);
      expect(await enrollWithPlanningOpening(false)).toMatchObject({
        mutationBindingReady: false,
        totals: { state: "unavailable", reason: "missing_source_binding" },
      });
      expect((await post("campaigns", {})).status).toBe(503);
      expect(
        (
          await post(`campaigns/${draft.body.data.id}/archive`, {
            expectedVersion: 1,
          })
        ).status,
      ).toBe(200);
      expect(await planningUsage()).toEqual({ used: null, held: null });
      expect(await auditRows()).toHaveLength(2);
    });

    it("recovers an existing owner grant once and preserves occupied slots above the limit", async () => {
      if (!fixture) throw new Error("Missing Planning fixture");
      const initial = await fixture.client`
        INSERT INTO planning_campaigns(workspace_id,created_by,state,archived_at)
        SELECT ${workspaceId}::uuid,${actorId}::uuid,
          CASE WHEN n<=11 THEN 'draft' ELSE 'archived' END,
          CASE WHEN n<=11 THEN NULL ELSE clock_timestamp() END
        FROM generate_series(1,12) AS numbers(n) RETURNING id,state
      `;
      const original = await enrollWithPlanningOpening(false);
      expect(original.totals.state).toBe("unavailable");
      const ledger = async () => {
        if (!fixture) throw new Error("Missing Planning fixture");
        return fixture.client`
          SELECT
            (SELECT to_jsonb(g) FROM billing_pilot_grants g WHERE workspace_id=${workspaceId}) AS grant,
            (SELECT jsonb_agg(to_jsonb(u) ORDER BY meter) FROM billing_pilot_usage u
              WHERE workspace_id=${workspaceId} AND meter<>'planning.campaigns') AS other_usage,
            (SELECT to_jsonb(h) FROM billing_pilot_opening_headers h WHERE id=${original.openingHeaderId}) AS original_header
        `;
      };
      const unchanged = await ledger();
      const owner = bound.clerkUserId;
      bound.clerkUserId = `planning-member-${randomUUID()}`;
      const member = randomUUID();
      await fixture.client.begin(async (tx) => {
        await tx`INSERT INTO users(id,clerk_user_id) VALUES(${member},${bound.clerkUserId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${member})`;
      });
      expect((await recover()).status).toBe(403);
      expect(await planningUsage()).toEqual({ used: null, held: null });
      bound.clerkUserId = owner;

      const key = randomUUID();
      const results = await Promise.all([recover(key), recover(key)]);
      expect(results.map(({ status }) => status)).toEqual([200, 200]);
      expect(results.map(({ body }) => body.data.replayed).sort()).toEqual([
        false,
        true,
      ]);
      const receipt = results[0].body.data;
      expect(receipt).toMatchObject({
        occupied: "11",
        archived: 1,
        snapshotSequence: "2",
      });
      expect(results[1].body.data.openingHeaderId).toBe(
        receipt.openingHeaderId,
      );
      expect((await recover()).status).toBe(409);
      expect(await ledger()).toEqual(unchanged);
      expect(await planningUsage()).toEqual({ used: "11", held: "0" });
      const summary = await readPilot(
        new Request(`${origin}/api/billing/workspaces/${workspaceId}/pilot`),
        { params: Promise.resolve({ workspaceId }) },
      );
      expect(summary.status).toBe(200);
      expect(
        (await summary.json()).data.meters["planning.campaigns"],
      ).toMatchObject({
        totals: { state: "verified", used: "11", held: "0" },
        openingHeaderId: receipt.openingHeaderId,
        overLimit: true,
        remaining: "0",
        mutationBindingReady: true,
      });
      expect((await post("campaigns", {})).status).toBe(429);
      const [first, second] = initial.filter(({ state }) => state === "draft");
      for (const campaign of [first, second]) {
        expect(
          (
            await post(`campaigns/${campaign.id}/archive`, {
              expectedVersion: 1,
            })
          ).status,
        ).toBe(200);
      }
      expect(await planningUsage()).toEqual({ used: "9", held: "0" });
      expect((await post("campaigns", {})).status).toBe(200);
      expect(await planningUsage()).toEqual({ used: "10", held: "0" });
      expect(await ledger()).toEqual(unchanged);
      expect((await recover(key)).body.data).toEqual({
        ...receipt,
        replayed: true,
      });
    });

    it("recovers an empty grant and reopens draft admission", async () => {
      await enrollWithPlanningOpening(false);
      expect(await recover()).toMatchObject({
        status: 200,
        body: { data: { occupied: "0", archived: 0, replayed: false } },
      });
      expect(await planningUsage()).toEqual({ used: "0", held: "0" });
      expect((await post("campaigns", {})).status).toBe(200);
      expect(await planningUsage()).toEqual({ used: "1", held: "0" });
    });

    it("serializes recovery and legacy archive on the same workspace", async () => {
      const draft = await post("campaigns", {});
      expect(draft.status).toBe(200);
      await enrollWithPlanningOpening(false);
      const [recovered, archived] = await Promise.all([
        recover(),
        post(`campaigns/${draft.body.data.id}/archive`, { expectedVersion: 1 }),
      ]);
      expect([recovered.status, archived.status]).toEqual([200, 200]);
      expect(await planningUsage()).toEqual({ used: "0", held: "0" });
    });

    it("keeps an ambiguous legacy recovery attempt out of the ledger", async () => {
      if (!fixture) throw new Error("Missing Planning fixture");
      await fixture.client`
        INSERT INTO planning_campaigns(workspace_id,created_by,state)
        VALUES(${workspaceId},${actorId},'archived')
      `;
      await enrollWithPlanningOpening(false);
      expect(await recover()).toMatchObject({
        status: 503,
        body: { error: { code: "PROVIDER_UNAVAILABLE" } },
      });
      expect(await planningUsage()).toEqual({ used: null, held: null });
      const [counts] = await fixture.client`
        SELECT
          (SELECT count(*)::integer FROM billing_pilot_opening_headers WHERE workspace_id=${workspaceId}) AS headers,
          (SELECT count(*)::integer FROM billing_pilot_resource_allocations WHERE workspace_id=${workspaceId} AND meter='planning.campaigns') AS allocations,
          (SELECT count(*)::integer FROM identity_audit_events
            WHERE workspace_id=${workspaceId} AND action='billing.pilot.opening_recorded') AS audits
      `;
      expect(counts).toEqual({ headers: 1, allocations: 0, audits: 1 });
    });

    it("preserves an over-limit opening inventory across pages without counting archived or other workspace campaigns", async () => {
      if (!fixture) throw new Error("Missing Planning fixture");
      const otherWorkspace = randomUUID();
      await fixture.client.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${otherWorkspace},'Other Planning workspace',${actorId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${otherWorkspace},${actorId})`;
      });
      await fixture.client`
      INSERT INTO planning_campaigns(workspace_id,created_by)
      VALUES(${otherWorkspace},${actorId})
    `;
      await fixture.client`
      INSERT INTO planning_campaigns(workspace_id,created_by,state,archived_at)
      SELECT ${workspaceId}::uuid,${actorId}::uuid,
        CASE WHEN n<=11 THEN 'draft' ELSE 'archived' END,
        CASE WHEN n<=11 THEN NULL ELSE clock_timestamp() END
      FROM generate_series(1,205) AS numbers(n)
    `;
      const meter = await enrollWithPlanningOpening();
      expect(meter).toMatchObject({
        totals: { state: "verified", used: "11", held: "0" },
        overLimit: true,
        remaining: "0",
        mutationBindingReady: false,
      });
      const entries = await fixture.client`
      SELECT classification,count(*)::int AS total
      FROM billing_pilot_opening_entries
      WHERE header_id=${meter.openingHeaderId} AND meter='planning.campaigns'
      GROUP BY classification ORDER BY classification
    `;
      expect(entries).toEqual([
        { classification: "released", total: 194 },
        { classification: "used", total: 11 },
      ]);
      const allocations = await fixture.client`
      SELECT count(*)::int AS total
      FROM billing_pilot_resource_allocations
      WHERE workspace_id=${workspaceId} AND meter='planning.campaigns'
    `;
      expect(allocations).toEqual([{ total: 11 }]);
    });

    it("keeps an inconsistent legacy archive unresolved", async () => {
      if (!fixture) throw new Error("Missing Planning fixture");
      await fixture.client`
      INSERT INTO planning_campaigns(workspace_id,created_by,state)
      VALUES(${workspaceId},${actorId},'draft'),(${workspaceId},${actorId},'archived')
    `;
      expect(await enrollWithPlanningOpening()).toMatchObject({
        totals: {
          state: "unavailable",
          used: null,
          held: null,
          reason: "reconciliation_required",
          knownUsedLowerBound: "1",
        },
        remaining: null,
        mutationBindingReady: false,
      });
    });
  },
);
