import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as runJobs } from "@/app/api/performance/jobs/route";
import {
  GET,
  PUT,
} from "@/app/api/workspaces/[workspaceId]/performance/consent/route";
import { GET as conversions } from "@/app/api/workspaces/[workspaceId]/performance/conversions/route";
import { GET as summary } from "@/app/api/workspaces/[workspaceId]/performance/summary/route";
import type { AppDb } from "@/lib/db";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";

const boundary = vi.hoisted(() => ({ db: null as AppDb | null, actorId: "" }));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  getDb: () => {
    if (!boundary.db) throw new Error("Consent recovery fixture unavailable");
    return boundary.db;
  },
}));
vi.mock("@/lib/auth/actor", () => ({
  requireActor: async () => ({
    userId: boundary.actorId,
    clerkUserId: `synthetic-${boundary.actorId}`,
    sessionId: "synthetic-consent-session",
  }),
}));

const databaseUrl = process.env.SLOWLANE_PERFORMANCE_CONSENT_DATABASE_URL;
describe.skipIf(!databaseUrl)(
  "Performance consent recovery on isolated native PostgreSQL",
  () => {
    const ownerId = randomUUID(),
      memberId = randomUUID(),
      outsiderId = randomUUID();
    const workspaceId = randomUUID(),
      foreignWorkspaceId = randomUUID();
    const sourceId = randomUUID(),
      namespaceId = randomUUID(),
      revisionId = randomUUID(),
      touchpointId = randomUUID(),
      resultId = randomUUID();
    const tokenHash = "a".repeat(64);
    let canonical: ResearchFixture | undefined;
    let fixture: ResearchFixture["client"] | undefined;
    const route = { params: Promise.resolve({ workspaceId }) };
    function request(enabled?: boolean) {
      return new Request(
        `https://slowlane.invalid/api/workspaces/${workspaceId}/performance/consent`,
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
    function sql() {
      if (!fixture) throw new Error("Consent recovery fixture unavailable");
      return fixture;
    }
    beforeAll(async () => {
      if (!databaseUrl) return;
      if (
        databaseUrl === process.env.DATABASE_URL ||
        databaseUrl === process.env.DATABASE_URL_UNPOOLED ||
        databaseUrl === process.env.TEST_DATABASE_URL_UNPOOLED ||
        databaseUrl === process.env.TEST_DATABASE_URL
      )
        throw new Error(
          "Consent recovery requires its isolated local test database",
        );
      canonical = await openResearchFixture(databaseUrl);
      fixture = canonical.client;
      boundary.db = canonical.db;
      boundary.actorId = ownerId;
      vi.stubEnv("APP_ORIGIN", "https://slowlane.invalid");
      vi.stubEnv("INTERNAL_JOB_SCOPES", "performance.jobs.run");
      const query = sql();
      await query`insert into users(id,email) values(${ownerId},'owner@consent.invalid'),(${memberId},'member@consent.invalid'),(${outsiderId},'outsider@consent.invalid')`;
      await query.begin(async (transaction) => {
        await transaction`insert into identity_workspaces(id,name,owner_user_id) values(${workspaceId},'Consent recovery',${ownerId})`;
        await transaction`insert into identity_memberships(workspace_id,user_id) values(${workspaceId},${ownerId}),(${workspaceId},${memberId})`;
      });
      await query`insert into performance_sources(id,workspace_id,source_key,provider,state,token_namespace_id) values(${sourceId},${workspaceId},'consent-fixture','meta','active',${namespaceId})`;
      await query`insert into performance_attribution_consent(workspace_id,enabled,generation) values(${workspaceId},true,3),(${foreignWorkspaceId},true,9)`;
      await query`insert into performance_conversion_revisions(id,workspace_id,source_id,source_event_id,revision,payload_hash,conversion_type,occurred_at,token_hash,token_namespace_id) values(${revisionId},${workspaceId},${sourceId},'conversion',1,${tokenHash},'signup',now(),${tokenHash},${namespaceId})`;
      await query`insert into performance_conversion_heads(workspace_id,source_id,source_event_id,revision_id,revision) values(${workspaceId},${sourceId},'conversion',${revisionId},1)`;
      await query`insert into performance_token_history_epochs(workspace_id,namespace_id,token_hash,epoch,consent_generation) values(${workspaceId},${namespaceId},${tokenHash},1,3)`;
      await query`insert into performance_history_coverage(workspace_id,namespace_id,token_hash,interval_start,interval_end,closed_through,complete,verified_at,epoch) values(${workspaceId},${namespaceId},${tokenHash},now()-interval '7 days',now()+interval '1 day',now()+interval '1 day',true,now(),1)`;
      await query`insert into performance_touchpoints(id,workspace_id,source_id,source_event_id,revision,payload_hash,namespace_id,token_hash,placement_id,clicked_at,consent_generation,expires_at) values(${touchpointId},${workspaceId},${sourceId},'click',1,${tokenHash},${namespaceId},${tokenHash},${randomUUID()},now()-interval '1 hour',3,now()+interval '7 days')`;
      await query`insert into performance_attribution_results(id,workspace_id,source_id,source_event_id,conversion_revision_id,model_version,calculation_version,history_epoch,consent_generation,input_hash,touchpoint_id,state) values(${resultId},${workspaceId},${sourceId},'conversion',${revisionId},'last-click-7d-v1',1,1,3,${tokenHash},${touchpointId},'attributed')`;
      await query`insert into performance_attribution_heads(workspace_id,source_id,source_event_id,result_id,calculation_version) values(${workspaceId},${sourceId},'conversion',${resultId},1)`;
      await query`insert into performance_attribution_jobs(workspace_id,initiator_user_id,source_id,source_event_id,namespace_id,token_hash) values(${workspaceId},${ownerId},${sourceId},'conversion',${namespaceId},${tokenHash})`;
      await query`insert into performance_learnings(workspace_id,canonical_query,policy_version,evidence_hash,status) values(${workspaceId},'{}'::jsonb,'fixture',${tokenHash},'ready')`;
    });
    afterAll(async () => {
      boundary.db = null;
      vi.unstubAllEnvs();
      if (canonical) await canonical.close();
    });

    it("retains member reads and owner withdrawal without Billing, erases linkage, and does not resurrect it after eligible re-enable", async () => {
      const query = sql();
      boundary.actorId = memberId;
      const read = await GET(request(), route);
      expect(read.status).toBe(200);
      expect(await read.json()).toMatchObject({
        data: { enabled: true, generation: "3" },
      });
      expect((await PUT(request(false), route)).status).toBe(403);
      boundary.actorId = outsiderId;
      expect((await GET(request(), route)).status).toBe(404);
      expect((await PUT(request(false), route)).status).toBe(404);
      boundary.actorId = ownerId;
      expect((await PUT(request(true), route)).status).toBe(503);
      const disabled = await PUT(request(false), route);
      expect(disabled.status).toBe(200);
      expect(await disabled.json()).toMatchObject({
        data: {
          enabled: false,
          generation: "4",
          changed: true,
          purgeStatus: "pending",
        },
      });
      expect(
        await query`select enabled,generation::text from performance_attribution_consent where workspace_id=${workspaceId}`,
      ).toEqual([{ enabled: false, generation: "4" }]);
      expect(
        await query`select job_kind,status from performance_consent_jobs where workspace_id=${workspaceId} and generation=4 order by job_kind`,
      ).toEqual([
        { job_kind: "erase_linkage", status: "queued" },
        { job_kind: "recompute_attribution", status: "queued" },
      ]);
      expect(
        await query`select token_hash,token_namespace_id from performance_conversion_revisions where workspace_id=${workspaceId}`,
      ).toEqual([{ token_hash: null, token_namespace_id: null }]);
      expect(
        await query`select state,touchpoint_id,consent_generation::text from performance_attribution_results where workspace_id=${workspaceId}`,
      ).toEqual([
        { state: "disabled", touchpoint_id: null, consent_generation: "4" },
      ]);
      for (const table of [
        "performance_touchpoints",
        "performance_history_coverage",
        "performance_token_history_epochs",
        "performance_attribution_jobs",
      ])
        expect(
          await query.unsafe(
            `select count(*)::int as count from ${table} where workspace_id=$1`,
            [workspaceId],
          ),
        ).toEqual([{ count: 0 }]);
      expect(
        await query`select status,evidence_epoch::text from performance_learnings where workspace_id=${workspaceId}`,
      ).toEqual([{ status: "stale", evidence_epoch: "1" }]);
      expect(
        await query`select action,metadata from identity_audit_events where workspace_id=${workspaceId}`,
      ).toEqual([
        {
          action: "performance.attribution.consent_changed",
          metadata: { enabled: false },
        },
      ]);
      expect(
        await query`select enabled,generation::text from performance_attribution_consent where workspace_id=${foreignWorkspaceId}`,
      ).toEqual([{ enabled: true, generation: "9" }]);

      // Synthetic approved Billing fixture: the real default entitlement resolver remains in use.
      const accountId = randomUUID();
      await query`insert into billing_accounts(id,owner_actor_id) values(${accountId},${ownerId})`;
      await query`insert into billing_workspace_links(account_id,workspace_id,ownership_version,state) values(${accountId},${workspaceId},${ownerId},'active')`;
      await query`insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at) values('synthetic-consent-fixture',${JSON.stringify({ features: { analytics: true } })}::jsonb,${tokenHash},'isolated-test',now(),now())`;
      await query`insert into billing_subscriptions(account_id,provider,status,catalog_version,paid_period_start,paid_period_end) values(${accountId},'synthetic-fixture','active','synthetic-consent-fixture',now()-interval '1 day',now()+interval '1 day')`;
      const auditBeforeAttempt =
        await query`select action,metadata from identity_audit_events where workspace_id=${workspaceId} order by id`;
      const jobsBeforeAttempt =
        await query`select * from performance_consent_jobs where workspace_id=${workspaceId} order by generation,job_kind`;
      const pending = await PUT(request(true), route);
      expect(pending.status).toBe(409);
      expect(await pending.json()).toMatchObject({
        error: { code: "CONFLICT" },
      });
      expect(
        await query`select action,metadata from identity_audit_events where workspace_id=${workspaceId} order by id`,
      ).toEqual(auditBeforeAttempt);
      expect(
        await query`select * from performance_consent_jobs where workspace_id=${workspaceId} order by generation,job_kind`,
      ).toEqual(jobsBeforeAttempt);

      boundary.actorId = memberId;
      expect(await (await GET(request(), route)).json()).toMatchObject({
        data: { enabled: false, generation: "4", purgeStatus: "pending" },
      });
      boundary.actorId = ownerId;
      const run = await runJobs(
        new Request("https://slowlane.invalid/api/performance/jobs", {
          method: "POST",
          headers: {
            authorization: `Bearer ${process.env.INTERNAL_JOB_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ limit: 1 }),
        }),
      );
      expect(run.status).toBe(200);
      expect(
        await query`select status from performance_consent_jobs where workspace_id=${workspaceId} and generation=4 and job_kind='erase_linkage'`,
      ).toEqual([{ status: "done" }]);
      expect(await (await GET(request(), route)).json()).toMatchObject({
        data: { enabled: false, generation: "4", purgeStatus: "complete" },
      });

      const reenabled = await PUT(request(true), route);
      expect(reenabled.status).toBe(200);
      expect(await reenabled.json()).toMatchObject({
        data: { enabled: true, generation: "5" },
      });
      const from = new Date(Date.now() - 86400000).toISOString(),
        to = new Date(Date.now() + 86400000).toISOString();
      const after = await conversions(
        new Request(
          `https://slowlane.invalid/api/workspaces/${workspaceId}/performance/conversions?from=${from}&to=${to}`,
        ),
        route,
      );
      expect(after.status).toBe(200);
      expect(await after.json()).toMatchObject({
        data: [
          {
            source_event_id: "conversion",
            attribution_state: "unknown_history",
          },
        ],
      });
      expect(
        await query`select token_hash from performance_conversion_revisions where workspace_id=${workspaceId}`,
      ).toEqual([{ token_hash: null }]);
      expect(
        await query`select count(*)::int as count from performance_touchpoints where workspace_id=${workspaceId}`,
      ).toEqual([{ count: 0 }]);

      // Losing the actual feature mapping still permits withdrawal and inspection.
      await query`update billing_catalog_versions set snapshot=${JSON.stringify({ features: { analytics: false } })}::jsonb where version='synthetic-consent-fixture'`;
      expect(
        (
          await summary(
            new Request(
              `https://slowlane.invalid/api/workspaces/${workspaceId}/performance/summary?from=${from}&to=${to}`,
            ),
            route,
          )
        ).status,
      ).toBe(402);
      expect((await PUT(request(true), route)).status).toBe(402);
      expect((await GET(request(), route)).status).toBe(200);
      const withdrawnAfterLoss = await PUT(request(false), route);
      expect(withdrawnAfterLoss.status).toBe(200);
      expect(await withdrawnAfterLoss.json()).toMatchObject({
        data: { enabled: false, generation: "6", changed: true },
      });
      await query`update billing_subscriptions set status='past_due' where account_id=${accountId}`;
      expect((await PUT(request(true), route)).status).toBe(402);
      expect((await GET(request(), route)).status).toBe(200);
      const alreadyDisabled = await PUT(request(false), route);
      expect(alreadyDisabled.status).toBe(200);
      expect(await alreadyDisabled.json()).toMatchObject({
        data: { enabled: false, generation: "6", changed: false },
      });
    });
  },
);
