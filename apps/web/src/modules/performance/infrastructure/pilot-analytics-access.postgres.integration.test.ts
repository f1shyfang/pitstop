import { createHash, randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  GET as getConsent,
  PUT as putConsent,
} from "@/app/api/workspaces/[workspaceId]/performance/consent/route";
import { POST as importConversions } from "@/app/api/workspaces/[workspaceId]/performance/conversions/import/route";
import { GET as summary } from "@/app/api/workspaces/[workspaceId]/performance/summary/route";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb } from "@/lib/db";
import {
  requireServiceWorkspaceInTransaction,
  type ServiceWorkspaceContext,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { resolvePilotAnalyticsAccessInTransaction } from "@/modules/billing/application/pilot-analytics-access";
import { PILOT_POLICY_VERSION } from "@/modules/billing/domain/pilot-policy";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { signSourceImport } from "../domain/source-import-signature";
import { performanceBillingEntitlement } from "./billing-entitlement";

const boundary = vi.hoisted(() => ({
  db: null as AppDb | null,
  actor: null as Actor | null,
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  getDb: () => {
    if (!boundary.db) throw new Error("Pilot Analytics fixture unavailable");
    return boundary.db;
  },
}));
vi.mock("@/lib/auth/actor", () => ({
  requireActor: async () => {
    if (!boundary.actor) {
      const { IdentityError } = await import("@/lib/api/errors");
      throw new IdentityError("UNAUTHENTICATED", "Sign in required.");
    }
    return boundary.actor;
  },
}));
const databaseUrl = process.env.PERFORMANCE_PILOT_ANALYTICS_TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)(
  "default Performance Analytics on explicit native pilot enrollment",
  () => {
    let h: ResearchFixture;
    let owner: Awaited<ReturnType<ResearchFixture["ownerFixture"]>>;
    beforeAll(async () => {
      if (!databaseUrl)
        throw new Error("Explicit Analytics test allocation required");
      h = await openResearchFixture(databaseUrl);
      boundary.db = h.db;
    }, 120_000);
    afterAll(async () => {
      boundary.db = null;
      boundary.actor = null;
      if (h) await h.close();
    });
    beforeEach(async () => {
      owner = await h.ownerFixture();
      boundary.actor = owner.actor as Actor;
      vi.stubEnv("APP_ORIGIN", "https://slowlane.invalid");
      vi.stubEnv(
        "INTERNAL_JOB_SCOPES",
        "intelligence.jobs.run,performance.jobs.run",
      );
    });
    function summaryRequest(workspaceId = owner.workspaceId) {
      return summary(
        new Request(
          `https://slowlane.invalid/api/workspaces/${workspaceId}/performance/summary?from=2026-01-01T00:00:00.000Z&to=2026-01-02T00:00:00.000Z`,
        ),
        { params: Promise.resolve({ workspaceId }) },
      );
    }
    async function billingSnapshot() {
      const names =
        await h.client`SELECT tablename FROM pg_tables WHERE schemaname=${h.namespace} AND (tablename LIKE 'billing_%' OR tablename='identity_audit_events') ORDER BY tablename`;
      const snapshot: Record<string, unknown> = {};
      for (const { tablename } of names) {
        const [row] = await h.client.unsafe(
          `SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text AS content FROM "${tablename}" t`,
        );
        snapshot[String(tablename)] = row.content;
      }
      return snapshot;
    }
    it("allows an explicitly enrolled owner to read default Analytics without paid Billing or any accounting mutation", async () => {
      const before = await billingSnapshot();
      const response = await summaryRequest();
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(await response.json()).toMatchObject({
        data: { completeness: "partial", sources: [] },
      });
      expect(await billingSnapshot()).toEqual(before);
      const [commercial] =
        await h.client`SELECT (SELECT count(*)::int FROM billing_accounts) AS accounts,(SELECT count(*)::int FROM billing_workspace_links) AS links,(SELECT count(*)::int FROM billing_subscriptions) AS subscriptions`;
      expect(commercial).toEqual({ accounts: 0, links: 0, subscriptions: 0 });
    });
    async function unenrolledWorkspace() {
      const actor = {
        userId: randomUUID(),
        clerkUserId: `analytics-legacy-${randomUUID()}`,
        sessionId: "synthetic-native-analytics",
      } as Actor;
      const workspaceId = randomUUID();
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${actor.userId},${actor.clerkUserId})`;
      await h.client.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Unenrolled Analytics',${actor.userId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${actor.userId})`;
      });
      return { actor, workspaceId };
    }
    async function paidLegacyFixture(workspaceId: string, actorId: string) {
      const id = randomUUID(),
        version = `synthetic-paid-legacy-${randomUUID()}`;
      await h.client`INSERT INTO billing_accounts(id,owner_actor_id) VALUES(${id},${actorId})`;
      await h.client`INSERT INTO billing_workspace_links(account_id,workspace_id,ownership_version,state) VALUES(${id},${workspaceId},${actorId},'active')`;
      await h.client`INSERT INTO billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at) VALUES(${version},' {"features":{"analytics":true}}'::jsonb,${"a".repeat(64)},'isolated-legacy-fixture',now(),now())`;
      await h.client`INSERT INTO billing_subscriptions(account_id,provider,status,catalog_version,paid_period_start,paid_period_end) VALUES(${id},'synthetic-legacy','active',${version},now()-interval '1 day',now()+interval '1 day')`;
      return id;
    }
    function consentRequest(enabled?: boolean) {
      return new Request(
        `https://slowlane.invalid/api/workspaces/${owner.workspaceId}/performance/consent`,
        {
          method: enabled === undefined ? "GET" : "PUT",
          headers: {
            origin: "https://slowlane.invalid",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          ...(enabled === undefined
            ? {}
            : { body: JSON.stringify({ enabled }) }),
        },
      );
    }
    it("lets actual current members read pilot Analytics but retains owner-only consent mutation and outsider/session denial", async () => {
      const member = randomUUID(),
        outsider = randomUUID();
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${member},${`member-${member}`}),(${outsider},${`outsider-${outsider}`})`;
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${owner.workspaceId},${member})`;
      boundary.actor = { ...owner.actor, userId: member } as Actor;
      expect((await summaryRequest()).status).toBe(200);
      expect(
        (
          await putConsent(consentRequest(true), {
            params: Promise.resolve({ workspaceId: owner.workspaceId }),
          })
        ).status,
      ).toBe(403);
      await h.client`DELETE FROM identity_memberships WHERE workspace_id=${owner.workspaceId} AND user_id=${member}`;
      expect((await summaryRequest()).status).toBe(404);
      boundary.actor = { ...owner.actor, userId: outsider } as Actor;
      expect((await summaryRequest()).status).toBe(404);
      boundary.actor = null;
      expect((await summaryRequest()).status).toBe(401);
    });
    it("does not implicitly enroll an ungranted workspace or create commercial Billing", async () => {
      const legacy = await unenrolledWorkspace();
      boundary.actor = legacy.actor;
      const before = await billingSnapshot();
      expect((await summaryRequest(legacy.workspaceId)).status).toBe(503);
      expect(await billingSnapshot()).toEqual(before);
      const [grant] =
        await h.client`SELECT count(*)::int AS count FROM billing_pilot_grants WHERE workspace_id=${legacy.workspaceId}`;
      expect(grant.count).toBe(0);
    });
    it("preserves actual approved paid legacy eligibility only when no pilot grant exists", async () => {
      const legacy = await unenrolledWorkspace();
      boundary.actor = legacy.actor;
      await paidLegacyFixture(legacy.workspaceId, legacy.actor.userId);
      const before = await billingSnapshot();
      expect((await summaryRequest(legacy.workspaceId)).status).toBe(200);
      expect(await billingSnapshot()).toEqual(before);
      const [grant] =
        await h.client`SELECT count(*)::int AS count FROM billing_pilot_grants WHERE workspace_id=${legacy.workspaceId}`;
      expect(grant.count).toBe(0);
    });
    it("makes revoked pilot access authoritative despite an independently eligible paid legacy subscription, preserving privacy recovery", async () => {
      await paidLegacyFixture(owner.workspaceId, owner.actor.userId);
      const params = {
        params: Promise.resolve({ workspaceId: owner.workspaceId }),
      };
      expect((await putConsent(consentRequest(true), params)).status).toBe(200);
      await h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=clock_timestamp() WHERE workspace_id=${owner.workspaceId}`;
      const before = await billingSnapshot();
      expect((await summaryRequest()).status).toBe(402);
      expect(await billingSnapshot()).toEqual(before);
      expect((await putConsent(consentRequest(true), params)).status).toBe(402);
      expect((await getConsent(consentRequest(), params)).status).toBe(200);
      expect((await putConsent(consentRequest(false), params)).status).toBe(
        200,
      );
    });
    it("rejects an inconsistent installed policy without paid fallback or repair", async () => {
      await paidLegacyFixture(owner.workspaceId, owner.actor.userId);
      const [policy] =
        await h.client`SELECT policy_document::text AS document FROM billing_pilot_policies WHERE policy_version=${PILOT_POLICY_VERSION}`;
      async function fixturePolicy(document: string) {
        await h.client.begin(async (tx) => {
          await tx.unsafe(
            "ALTER TABLE billing_pilot_policies DISABLE TRIGGER billing_pilot_policies_immutable",
          );
          await tx`UPDATE billing_pilot_policies SET policy_document=${document}::jsonb WHERE policy_version=${PILOT_POLICY_VERSION}`;
          await tx.unsafe(
            "ALTER TABLE billing_pilot_policies ENABLE TRIGGER billing_pilot_policies_immutable",
          );
        });
      }
      try {
        await fixturePolicy('{"version":"inconsistent-fixture"}');
        const before = await billingSnapshot();
        expect((await summaryRequest()).status).toBe(503);
        expect(await billingSnapshot()).toEqual(before);
      } finally {
        await fixturePolicy(String(policy.document));
      }
    });
    it("reads pilot access through a genuine Performance service context without accounting writes", async () => {
      const before = await billingSnapshot();
      const result = await h.db.transaction(async (tx) => {
        const service = serviceCapabilityForCli("performance.jobs.run");
        const context = await requireServiceWorkspaceInTransaction(
          tx,
          service,
          {
            workspaceId: owner.workspaceId,
            initiatorUserId: owner.actor.userId,
          },
          "owner",
        );
        return performanceBillingEntitlement({
          transaction: tx,
          principal: { kind: "service", context },
        });
      });
      expect(result).toMatchObject({
        decision: "allowed",
        reason: "pilot_active",
        effectiveAt: null,
      });
      expect(result.policyVersion).toMatch(/^mvp-free-pilot-v1@[0-9a-f]{64}$/);
      expect(await billingSnapshot()).toEqual(before);
    });
    it("rejects forged and wrong-purpose service capabilities", async () => {
      const before = await billingSnapshot();
      const context = {
        workspaceId: owner.workspaceId,
        initiatorUserId: owner.actor.userId,
        role: "owner",
        service: { purpose: "performance.jobs.run" },
      } as ServiceWorkspaceContext;
      await expect(
        h.db.transaction((tx) =>
          resolvePilotAnalyticsAccessInTransaction(tx, {
            kind: "service",
            context,
          }),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        h.db.transaction(async (tx) => {
          const genuineOtherPurpose =
            await requireServiceWorkspaceInTransaction(
              tx,
              serviceCapabilityForCli("intelligence.jobs.run"),
              {
                workspaceId: owner.workspaceId,
                initiatorUserId: owner.actor.userId,
              },
              "owner",
            );
          return resolvePilotAnalyticsAccessInTransaction(tx, {
            kind: "service",
            context: genuineOtherPurpose,
          });
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await billingSnapshot()).toEqual(before);
    });
    it("rechecks genuine service purpose revocation and current owner/member context", async () => {
      let context!: ServiceWorkspaceContext;
      await h.db.transaction(async (tx) => {
        context = await requireServiceWorkspaceInTransaction(
          tx,
          serviceCapabilityForCli("performance.jobs.run"),
          {
            workspaceId: owner.workspaceId,
            initiatorUserId: owner.actor.userId,
          },
          "owner",
        );
      });
      vi.stubEnv("INTERNAL_JOB_SCOPES", "intelligence.jobs.run");
      await expect(
        h.db.transaction((tx) =>
          resolvePilotAnalyticsAccessInTransaction(tx, {
            kind: "service",
            context,
          }),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      vi.stubEnv(
        "INTERNAL_JOB_SCOPES",
        "intelligence.jobs.run,performance.jobs.run",
      );
      const newOwner = randomUUID();
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${newOwner},${`new-owner-${newOwner}`})`;
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${owner.workspaceId},${newOwner})`;
      await h.client`UPDATE identity_workspaces SET owner_user_id=${newOwner},version=version+1 WHERE id=${owner.workspaceId}`;
      await expect(
        h.db.transaction((tx) =>
          resolvePilotAnalyticsAccessInTransaction(tx, {
            kind: "service",
            context,
          }),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        h.db.transaction((tx) =>
          resolvePilotAnalyticsAccessInTransaction(tx, {
            kind: "user",
            context: owner.owner,
          }),
        ),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect((await summaryRequest()).status).toBe(200);
    });
    it("retains the active grant lock through the caller transaction so revocation cannot overtake admission", async () => {
      let release!: () => void, admitted!: () => void;
      const ready = new Promise<void>((done) => {
        admitted = done;
      });
      const wait = new Promise<void>((done) => {
        release = done;
      });
      const reading = h.db.transaction(async (tx) => {
        const current = await requireWorkspaceInTransaction(
          tx,
          owner.actor as Actor,
          owner.workspaceId,
          "member",
        );
        const access = await resolvePilotAnalyticsAccessInTransaction(tx, {
          kind: "user",
          context: current,
        });
        expect(access).toMatchObject({ kind: "pilot", decision: "allowed" });
        admitted();
        await wait;
      });
      await ready;
      const revoking =
        h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=clock_timestamp() WHERE workspace_id=${owner.workspaceId}`.execute();
      try {
        let waiting = false;
        const deadline = Date.now() + 1000;
        while (!waiting && Date.now() < deadline) {
          const [row] =
            await h.client`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name='owned_research_canonical_foundation' AND wait_event_type='Lock') AS waiting`;
          waiting = Boolean(row.waiting);
          if (!waiting) await new Promise((done) => setTimeout(done, 5));
        }
        expect(waiting).toBe(true);
      } finally {
        release();
        await reading;
        await revoking;
      }
      expect((await summaryRequest()).status).toBe(402);
    });
    it("binds actual signed service imports to the same pilot decision and denies after revocation", async () => {
      const sourceId = randomUUID(),
        secret = "b".repeat(64);
      await h.client`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state) VALUES(${sourceId},${owner.workspaceId},'pilot-conversion-source','meta','active')`;
      vi.stubEnv(
        "PERFORMANCE_SOURCE_IMPORT_GRANTS",
        JSON.stringify([
          {
            sourceId,
            workspaceId: owner.workspaceId,
            initiatorUserId: owner.actor.userId,
            tokenNamespaceId: null,
            enabled: true,
            operations: ["conversions"],
            secret,
          },
        ]),
      );
      async function ingest(event: string) {
        const path = `/api/workspaces/${owner.workspaceId}/performance/conversions/import`;
        const body = JSON.stringify({
          sourceId,
          items: [
            {
              sourceEventId: event,
              revision: 1,
              type: "signup",
              occurredAt: new Date().toISOString(),
            },
          ],
        });
        const timestamp = String(Date.now()),
          nonce = randomUUID().replaceAll("-", ""),
          key = randomUUID();
        const signature = signSourceImport(Buffer.from(secret, "hex"), {
          sourceId,
          method: "POST",
          pathname: path,
          timestamp,
          nonce,
          requestHash: createHash("sha256").update(body).digest("hex"),
          idempotencyKey: key,
        });
        return importConversions(
          new Request(`https://slowlane.invalid${path}`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${process.env.INTERNAL_JOB_TOKEN}`,
              "content-type": "application/json",
              "idempotency-key": key,
              "x-performance-source-id": sourceId,
              "x-performance-timestamp": timestamp,
              "x-performance-nonce": nonce,
              "x-performance-signature": signature,
            },
            body,
          }),
          { params: Promise.resolve({ workspaceId: owner.workspaceId }) },
        );
      }
      const before = await billingSnapshot();
      const result = await ingest("pilot-event-1");
      expect(result.status).toBe(200);
      const after = await billingSnapshot();
      delete before.identity_audit_events;
      delete after.identity_audit_events;
      expect(after).toEqual(before);
      await h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=clock_timestamp() WHERE workspace_id=${owner.workspaceId}`;
      expect((await ingest("pilot-event-2")).status).toBe(403);
      const [rows] =
        await h.client`SELECT count(*)::int AS count FROM performance_conversion_revisions WHERE workspace_id=${owner.workspaceId}`;
      expect(rows.count).toBe(1);
    });
  },
);
