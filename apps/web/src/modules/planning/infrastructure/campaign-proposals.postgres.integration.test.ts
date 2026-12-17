import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as readBrandProfile } from "@/app/api/brand/[workspaceId]/profile/route";
import { GET, PATCH, POST } from "@/app/api/planning/[...segments]/route";
import { requireActor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { enrollWorkspaceOwnerInFreePilot } from "@/modules/identity/infrastructure/pilot-enrollment";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import {
  type PlanningBillingPort,
  runRelayBatch,
} from "../application/relay-worker";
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
  "Review of worker-produced campaign proposals",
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
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Proposal review fixture',${actorId})`;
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

    async function produce(
      draft: {
        objectiveText?: string;
        audienceId?: string;
        angleIds?: string[];
      } = { objectiveText: "An original idea" },
      brandRef?: { kind: "current"; expectedKnowledgeRevision: number },
    ) {
      if (!fixture) throw Error("Missing proposal fixture");
      vi.stubEnv("INTERNAL_JOB_SCOPES", "planning.jobs.run");
      vi.stubEnv(
        "INTERNAL_JOB_TOKEN",
        "controlled-native-planning-token-000000000000",
      );
      vi.stubEnv("PLANNING_RELAY_GATEWAY_URL", "");
      vi.stubEnv("PLANNING_RELAY_GATEWAY_TOKEN", "");

      vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", "false");
      const thread = await data(
        mounted("POST", "threads", { title: "Campaign review" }),
      );
      const messages = `threads/${thread.id}/messages`;
      const sent = await mounted("POST", messages, {
        text: "Suggest a campaign",
        ...(brandRef ? { brandRef } : {}),
        intent: "campaign",
      });
      expect(sent.status, JSON.stringify(sent.body)).toBe(202);
      const request = sent.body.data.request;
      expect(request.state).toBe("unavailable");
      const requestId: string = request.id;
      // Simulate a previously admitted legacy request. Only the worker
      // produces its assistant response, proposal and delivery evidence.
      const admitted = await fixture.client`UPDATE planning_requests
        SET state='pending',error_code=NULL,next_attempt_at=now()-interval '1 second',version=version+1
        WHERE workspace_id=${workspaceId} AND id=${requestId} AND pilot_protocol IS NULL AND state='unavailable'
        RETURNING id`;
      expect(admitted).toHaveLength(1);
      const text = "Review this idea before making a draft.";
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
      const dispatch = vi.fn(async () => ({
        operationId,
        adapterId: "controlled-native-chat-adapter",
        modelId: "controlled-native-chat-model",
        state: "completed" as const,
        output: { text, proposal: draft },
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
      if (brandRef)
        expect(dispatch).toHaveBeenCalledWith(
          expect.objectContaining({
            requestId,
            input: expect.objectContaining({
              brandSnapshot: expect.objectContaining({
                schemaVersion: 2,
                workspaceId,
                knowledgeRevision: brandRef.expectedKnowledgeRevision,
                contentHash: expect.stringMatching(/^[0-9a-f]{64}$/),
              }),
            }),
          }),
        );
      expect(billing.reserve).toHaveBeenCalledTimes(1);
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
        validated_output: { kind: "chat", text, proposal: draft },
      });
      expect(proof.dispatch_marked_at).not.toBeNull();
      expect(proof.completed_at).not.toBeNull();
      expect(proof.ended_at).not.toBeNull();
      expect(["capture_pending", "captured"]).toContain(proof.settlement_state);

      const [row] =
        await fixture.client`SELECT id,message_id,draft_payload FROM planning_proposals
        WHERE workspace_id=${workspaceId} AND request_id=${requestId}`;
      expect(row.draft_payload).toEqual(draft);
      const id: string = row.id,
        path = `proposals/${id}`;
      return {
        id,
        path,
        messages,
        threadId: thread.id,
        requestId,
        messageId: row.message_id as string,
        draft,
        text,
        accept: `${path}/accept`,
        reject: `${path}/reject`,
      };
    }

    async function counts(key: string) {
      if (!fixture) throw Error("Missing proposal fixture");
      const [r] = await fixture.client`SELECT
        (SELECT count(*)::int FROM planning_campaigns WHERE workspace_id=${workspaceId}) AS campaigns,
        (SELECT count(*)::int FROM planning_campaign_angles WHERE workspace_id=${workspaceId}) AS angles,
        (SELECT count(*)::int FROM planning_briefs WHERE workspace_id=${workspaceId}) AS briefs,
        (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${workspaceId} AND target_type='proposal') AS decisions,
        (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${workspaceId} AND action='planning.campaign.created') AS creations,
        (SELECT count(*)::int FROM planning_idempotency WHERE workspace_id=${workspaceId} AND key=${key}) AS receipts`;
      return r;
    }
    const none = {
      campaigns: 0,
      angles: 0,
      briefs: 0,
      decisions: 0,
      creations: 0,
      receipts: 0,
    };
    const expected = { expectedVersion: 1 };

    it("uses the current Brand snapshot delivered by the worker and withholds inconsistent originals", async () => {
      if (!fixture) throw Error("Missing proposal fixture");
      const profile = await readBrandProfile(
        new Request(`${origin}/api/brand/${workspaceId}/profile`),
        { params: Promise.resolve({ workspaceId }) },
      );
      const body = await profile.json();
      expect(profile.status, JSON.stringify(body)).toBe(200);
      const revision: number = body.data.revision;
      expect(Number.isSafeInteger(revision)).toBe(true);
      const p = await produce(undefined, {
        kind: "current",
        expectedKnowledgeRevision: revision,
      });
      const key = randomUUID();
      const client = fixture.client;
      const [original] =
        await client`SELECT brand_snapshot AS snapshot, brand_snapshot_hash AS hash, brand_knowledge_revision AS revision
        FROM planning_requests WHERE workspace_id=${workspaceId} AND id=${p.requestId}`;
      expect(original).toMatchObject({
        revision,
        hash: expect.stringMatching(/^[0-9a-f]{64}$/),
        snapshot: {
          schemaVersion: 2,
          workspaceId,
          knowledgeRevision: revision,
          contentHash: original.hash,
        },
      });
      const available = async () => {
        const page = await data(mounted("GET", p.messages));
        expect(page.items[1]).toMatchObject({ proposalId: p.id });
        const detail = await data(mounted("GET", p.path));
        expect(detail).toMatchObject({
          id: p.id,
          draft: p.draft,
          state: "proposed",
        });
        expect(JSON.stringify(detail)).not.toContain(original.hash);
      };
      await available();
      const replace = async (snapshot: unknown) => {
        const value = JSON.stringify(snapshot);
        await client.begin(async (tx) => {
          await tx`UPDATE planning_requests SET brand_snapshot=${value}::text::jsonb WHERE workspace_id=${workspaceId} AND id=${p.requestId}`;
          await tx`UPDATE planning_request_attempts SET brand_snapshot=${value}::text::jsonb WHERE workspace_id=${workspaceId} AND request_id=${p.requestId}`;
        });
      };
      for (const change of [
        { workspaceId: randomUUID() },
        { knowledgeRevision: revision + 1 },
        { contentHash: "0".repeat(64) },
        { promotion: { text: "Inconsistent stored context", lastDay: null } },
      ]) {
        // The two stored copies agree with each other but disagree with the
        // scope or content digest of the original delivery.
        await replace({ ...original.snapshot, ...change });
        const page = await data(mounted("GET", p.messages));
        expect(page.items[1]).not.toHaveProperty("proposalId");
        expect((await mounted("GET", p.path)).status).toBe(404);
        expect((await mounted("POST", p.accept, expected, key)).status).toBe(
          404,
        );
        expect((await mounted("POST", p.reject, expected, key)).status).toBe(
          404,
        );
        expect(await counts(key)).toEqual(none);
      }
      await replace(original.snapshot);
      await available();
      expect(
        await data(mounted("POST", p.accept, expected, key)),
      ).toMatchObject({
        proposalId: p.id,
        state: "accepted",
        campaignId: expect.any(String),
      });
      expect(await counts(key)).toEqual({
        ...none,
        campaigns: 1,
        decisions: 1,
        creations: 1,
        receipts: 1,
      });
    });

    it("links only the actual assistant reply to the author's immutable proposal and rejects without a draft", async () => {
      const p = await produce();
      const key = randomUUID();
      const page = await data(mounted("GET", p.messages));
      expect(page.items).toMatchObject([
        { role: "user" },
        { id: p.messageId, role: "assistant", text: p.text, proposalId: p.id },
      ]);
      expect(page.items[0]).not.toHaveProperty("proposalId");
      expect(await data(mounted("GET", p.path))).toEqual({
        id: p.id,
        version: 1,
        state: "proposed",
        threadId: p.threadId,
        requestId: p.requestId,
        messageId: p.messageId,
        draft: p.draft,
        acceptedCampaignId: null,
      });
      const reject = () => data(mounted("POST", p.reject, expected, key));
      const receipt = await reject();
      expect(receipt).toEqual({
        proposalId: p.id,
        state: "rejected",
        version: 2,
        campaignId: null,
      });
      expect(await reject()).toEqual(receipt);
      expect((await mounted("POST", p.accept, expected)).status).toBe(409);
      expect(await counts(key)).toEqual({ ...none, receipts: 1, decisions: 1 });
    });

    it("accepts one reviewed draft, uses one capacity slot and replays the original IDs after edit and archive", async () => {
      if (!fixture) throw Error("Missing proposal fixture");
      const a = await data(
        mounted("POST", "audiences", { label: "Local designers" }),
      );
      const createAngle = (name: string) =>
        data(
          mounted("POST", "angles", {
            audienceId: a.id,
            name,
            description: "A distinctive story",
          }),
        );
      const first = await createAngle("Process");
      const second = await createAngle("Materials");
      const p = await produce({
        objectiveText: "Inspect the original",
        audienceId: a.id,
        angleIds: [first.id],
      });
      expect(await enrollDefault()).toMatchObject({
        mutationBindingReady: true,
      });
      const key = randomUUID();
      const body = {
        ...expected,
        reviewedDraft: {
          objectiveText: "Chosen goal",
          audienceId: a.id,
          angleIds: [second.id, first.id],
        },
      };
      const accept = () => data(mounted("POST", p.accept, body, key));
      const [receipt, again] = await Promise.all([accept(), accept()]);
      expect(receipt).toEqual({
        proposalId: p.id,
        state: "accepted",
        campaignId: expect.any(String),
        version: 2,
      });
      expect(again).toEqual(receipt);
      // Manual creation and proposal acceptance share a single HTTP creation
      // key namespace. Neither command may replay the other one's response.
      expect((await mounted("POST", "campaigns", {}, key)).status).toBe(409);
      expect(
        (await mounted("POST", "campaigns", { audienceId: a.id }, key)).status,
      ).toBe(409);
      const campaign = `campaigns/${receipt.campaignId}`;
      expect(await data(mounted("GET", campaign))).toMatchObject({
        state: "draft",
        version: 1,
        angleIds: body.reviewedDraft.angleIds,
      });
      expect(
        await fixture.client`SELECT objective_text,objective_version,audience_id,review_brief_id FROM planning_campaigns WHERE workspace_id=${workspaceId} AND id=${receipt.campaignId}`,
      ).toEqual([
        {
          objective_text: "Chosen goal",
          objective_version: null,
          audience_id: a.id,
          review_brief_id: null,
        },
      ]);
      expect(await data(mounted("GET", p.path))).toMatchObject({
        version: 2,
        state: "accepted",
        draft: p.draft,
        acceptedCampaignId: receipt.campaignId,
      });
      expect(await counts(key)).toEqual({
        campaigns: 1,
        angles: 2,
        briefs: 0,
        decisions: 1,
        creations: 1,
        receipts: 1,
      });
      expect(await planningUsage()).toEqual({ used: "1", held: "0" });
      expect((await mounted("POST", p.accept, expected, key)).status).toBe(409);
      expect((await mounted("POST", p.reject, expected)).status).toBe(409);
      const edit = await data(
        mounted("PATCH", campaign, {
          expectedVersion: 1,
          objectiveText: "Later change",
        }),
      );
      await data(
        mounted("POST", `${campaign}/archive`, {
          expectedVersion: edit.version,
        }),
      );
      bound.sessionId = "reopened-proposal-session";
      expect(await accept()).toEqual(receipt);
      expect(await data(mounted("GET", campaign))).toMatchObject({
        state: "archived",
      });
      expect(await planningUsage()).toEqual({ used: "0", held: "0" });
      expect(await counts(key)).toMatchObject({
        campaigns: 1,
        briefs: 0,
        decisions: 1,
        creations: 1,
        receipts: 1,
      });
    });

    it("binds an unedited decision to the proposal version and original command", async () => {
      const p = await produce();
      const key = randomUUID();
      expect(
        (await mounted("POST", p.accept, { expectedVersion: 2 }, key)).status,
      ).toBe(409);
      expect(await counts(key)).toEqual(none);
      const accept = () => data(mounted("POST", p.accept, expected, key));
      const receipt = await accept();
      expect(receipt.campaignId).toEqual(expect.any(String));
      expect(
        (
          await mounted(
            "POST",
            p.accept,
            { ...expected, reviewedDraft: {} },
            key,
          )
        ).status,
      ).toBe(409);
      expect(await accept()).toEqual(receipt);
      expect(await counts(key)).toEqual({
        ...none,
        campaigns: 1,
        decisions: 1,
        creations: 1,
        receipts: 1,
      });
    });

    it("commits only one decision during a competing accept and reject", async () => {
      const p = await produce();
      const keys = [randomUUID(), randomUUID()];
      const requests = [p.accept, p.reject];
      const decide = (i: number) =>
        mounted("POST", requests[i], expected, keys[i]);
      const results = await Promise.all([decide(0), decide(1)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const winner = results.findIndex((r) => r.status === 200);
      const count = winner === 0 ? 1 : 0;
      const decision = results[winner].body.data;
      expect(decision.state).toBe(winner === 0 ? "accepted" : "rejected");
      expect((await decide(winner)).body.data).toEqual(decision);
      expect((await decide(1 - winner)).status).toBe(409);
      expect(await counts(keys[winner])).toEqual({
        ...none,
        decisions: 1,
        receipts: 1,
        campaigns: count,
        creations: count,
      });
      expect((await counts(keys[1 - winner])).receipts).toBe(0);
    });

    it("keeps a proposal available if the final audit fails and uses the released slot on retry", async () => {
      if (!fixture) throw Error("Missing proposal fixture");
      const p = await produce();
      const initial =
        await fixture.client`INSERT INTO planning_campaigns(workspace_id,created_by)
        SELECT ${workspaceId}::uuid,${actorId}::uuid FROM generate_series(1,10) RETURNING id`;
      expect(await enrollDefault()).toMatchObject({
        remaining: "0",
        mutationBindingReady: true,
      });
      const key = randomUUID();
      const decide = () => mounted("POST", p.accept, expected, key);
      const unchanged = async (usage: string) => {
        expect(await counts(key)).toEqual({ ...none, campaigns: 10 });
        expect(await planningUsage()).toEqual({ used: usage, held: "0" });
        expect(await data(mounted("GET", p.path))).toMatchObject({
          state: "proposed",
          version: 1,
          acceptedCampaignId: null,
        });
      };
      expect((await decide()).status).toBe(429);
      await unchanged("10");
      await data(
        mounted("POST", `campaigns/${initial[0].id}/archive`, expected),
      );
      await fixture.client`ALTER TABLE identity_audit_events ADD CONSTRAINT fixture_block_decision CHECK (target_type <> 'proposal')`;
      expect((await decide()).status).toBe(503);
      await unchanged("9");
      await fixture.client`ALTER TABLE identity_audit_events DROP CONSTRAINT fixture_block_decision`;
      expect((await decide()).status).toBe(200);
      expect(await planningUsage()).toEqual({ used: "10", held: "0" });
      expect(await counts(key)).toEqual({
        ...none,
        campaigns: 11,
        decisions: 1,
        receipts: 1,
        creations: 1,
      });
    });

    it("requires the original actor and a current membership even on a saved command", async () => {
      if (!fixture) throw Error("Missing proposal fixture");
      const owner = bound.clerkUserId;
      const member = randomUUID(),
        clerk = `proposal-member-${member}`;
      await fixture.client`INSERT INTO users(id,clerk_user_id) VALUES(${member},${clerk})`;
      await fixture.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${member})`;
      bound.clerkUserId = clerk;
      const p = await produce();
      const key = randomUUID();
      const accept = () => mounted("POST", p.accept, expected, key);
      bound.clerkUserId = owner;
      expect((await mounted("GET", p.path)).status).toBe(404);
      expect((await accept()).status).toBe(404);
      const history = await mounted("GET", p.messages);
      expect([200, 404]).toContain(history.status);
      expect(JSON.stringify(history.body)).not.toContain(p.id);
      expect(await counts(key)).toEqual(none);
      bound.clerkUserId = clerk;
      const receipt = await accept();
      expect(receipt.status, JSON.stringify(receipt.body)).toBe(200);
      expect((await accept()).body.data).toEqual(receipt.body.data);
      const before = await counts(key);
      await fixture.client`DELETE FROM identity_memberships WHERE workspace_id=${workspaceId} AND user_id=${member}`;
      expect([403, 404]).toContain((await mounted("GET", p.path)).status);
      const denied = await accept();
      expect([403, 404]).toContain(denied.status);
      expect(JSON.stringify(denied.body)).not.toContain(
        receipt.body.data.campaignId,
      );
      expect(await counts(key)).toEqual(before);
    });

    it("refuses stale, mismatched and foreign references without consuming the proposal or a slot", async () => {
      if (!fixture) throw Error("Missing proposal fixture");
      const a = await data(mounted("POST", "audiences", { label: "Builders" }));
      const b = await data(
        mounted("POST", "audiences", { label: "Musicians" }),
      );
      const angle = await data(
        mounted("POST", "angles", {
          audienceId: a.id,
          name: "Craft",
          description: "How the work happens",
        }),
      );
      const p = await produce({ audienceId: a.id, angleIds: [angle.id] });
      const key = randomUUID();
      const other = randomUUID();
      await fixture.client.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${other},'Other workspace',${actorId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${other},${actorId})`;
      });
      const foreign = await data(
        mounted("POST", "audiences", { label: "Other" }, randomUUID(), {
          workspaceId: other,
        }),
      );
      expect(
        (
          await mounted("GET", p.path, undefined, randomUUID(), {
            workspaceId: other,
          })
        ).status,
      ).toBe(404);
      const accept = (reviewedDraft?: object) =>
        mounted("POST", p.accept, { ...expected, reviewedDraft }, key);
      expect((await accept({ audienceId: foreign.id })).status).toBe(404);
      expect(
        (await accept({ audienceId: b.id, angleIds: [angle.id] })).status,
      ).toBe(409);
      expect(
        (await accept({ audienceId: a.id, angleIds: [angle.id, angle.id] }))
          .status,
      ).toBe(422);
      await data(
        mounted("POST", `angles/${angle.id}/archive`, {
          expectedVersion: angle.version,
        }),
      );
      expect((await accept()).status).toBe(409);
      expect(await counts(key)).toEqual(none);
      const ok = await accept({ objectiveText: "Keep only the revised goal" });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(
        await fixture.client`SELECT objective_text,audience_id FROM planning_campaigns WHERE id=${ok.body.data.campaignId}`,
      ).toEqual([
        { objective_text: "Keep only the revised goal", audience_id: null },
      ]);
      expect(await counts(key)).toEqual({
        ...none,
        campaigns: 1,
        decisions: 1,
        creations: 1,
        receipts: 1,
      });
    });

    it("withdraws the pointer, private detail and decisions when delivery or source proof no longer matches", async () => {
      if (!fixture) throw Error("Missing proposal fixture");
      const p = await produce();
      const key = randomUUID();
      const unavailable = async () => {
        const history = await data(mounted("GET", p.messages));
        expect(history.items).toHaveLength(2);
        expect(history.items[1]).not.toHaveProperty("proposalId");
        expect((await mounted("GET", p.path)).status).toBe(404);
        expect((await mounted("POST", p.accept, expected, key)).status).toBe(
          404,
        );
        expect((await mounted("POST", p.reject, expected, key)).status).toBe(
          404,
        );
        expect(await counts(key)).toEqual(none);
      };
      const available = async () =>
        expect(await data(mounted("GET", p.path))).toMatchObject({
          draft: p.draft,
          state: "proposed",
        });
      await available();
      const sql = fixture.client;
      await sql`UPDATE planning_billing_settlement_outbox SET units=units+1 WHERE workspace_id=${workspaceId} AND request_id=${p.requestId} AND action='capture'`;
      await unavailable();
      await sql`UPDATE planning_billing_settlement_outbox SET units=units-1 WHERE workspace_id=${workspaceId} AND request_id=${p.requestId} AND action='capture'`;
      await available();
      await sql`UPDATE planning_messages SET text='Mismatched answer' WHERE id=${p.messageId}`;
      await unavailable();
      await sql`UPDATE planning_messages SET text=${p.text} WHERE id=${p.messageId}`;
      await available();
      const [duplicate] =
        await sql`INSERT INTO planning_proposals(workspace_id,thread_id,request_id,message_id,draft_payload,created_by)
        SELECT workspace_id,thread_id,request_id,message_id,draft_payload,created_by FROM planning_proposals WHERE id=${p.id} RETURNING id`;
      await unavailable();
      expect(
        (
          await mounted(
            "POST",
            `proposals/${duplicate.id}/accept`,
            expected,
            key,
          )
        ).status,
      ).toBe(404);
      await sql`DELETE FROM planning_proposals WHERE id=${duplicate.id}`;
      await available();
      await sql`UPDATE planning_proposals SET draft_payload='{"objectiveText":"Different draft"}'::jsonb WHERE id=${p.id}`;
      await unavailable();
    });
  },
);
