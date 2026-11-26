import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/planning/[...segments]/route";
import { requireActor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb } from "@/lib/db";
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
import { createPlanningPilotCampaignOpeningCollector } from "./pilot-campaign-opening";
import openingSource from "./pilot-campaign-opening-source.json";

const bound = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  clerkUserId: "",
}));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  getDb() {
    if (!bound.db) throw new Error("Planning fixture is closed");
    return bound.db;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: bound.clerkUserId, sessionId: "planning-test" }),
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
      vi.stubEnv("APP_ORIGIN", origin);
    }, 60_000);

    afterEach(async () => {
      bound.db = undefined;
      const current = fixture;
      fixture = undefined;
      await current?.close();
      vi.unstubAllEnvs();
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
