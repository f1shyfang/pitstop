import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { POST as privacyJobsRoute } from "@/app/api/performance/jobs/route";
import {
  GET as getConsent,
  PUT as putConsent,
} from "@/app/api/workspaces/[workspaceId]/performance/consent/route";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb, AppTx } from "@/lib/db";
import {
  type ServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import {
  listRunnableConsentJobs,
  runPersistedConsentJob,
} from "./consent-jobs";
import { processConsentPrivacyBatch } from "./repository";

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
  "persisted Performance consent privacy jobs on the actual default worker",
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
    for (const revoked of [false, true]) {
      it(`default consent queue worker ${revoked ? "revoked-owner-removed" : "queued"}`, async () => {
        const wid = owner.workspaceId,
          route = { params: Promise.resolve({ workspaceId: wid }) },
          sourceId = randomUUID(),
          namespaceId = randomUUID(),
          revisionId = randomUUID(),
          touchpointId = randomUUID(),
          resultId = randomUUID(),
          tokenHash = "a".repeat(64);
        const enabled = await putConsent(consentRequest(true), route);
        expect(enabled.status).toBe(200);
        await h.client`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state,token_namespace_id) VALUES(${sourceId},${wid},'privacy-worker-probe','meta','active',${namespaceId})`;
        await h.client`INSERT INTO performance_conversion_revisions(id,workspace_id,source_id,source_event_id,revision,payload_hash,conversion_type,occurred_at,token_hash,token_namespace_id) VALUES(${revisionId},${wid},${sourceId},'privacy-conversion',1,${tokenHash},'signup',clock_timestamp(),${tokenHash},${namespaceId})`;
        await h.client`INSERT INTO performance_conversion_heads(workspace_id,source_id,source_event_id,revision_id,revision) VALUES(${wid},${sourceId},'privacy-conversion',${revisionId},1)`;
        await h.client`INSERT INTO performance_token_history_epochs(workspace_id,namespace_id,token_hash,epoch,consent_generation) VALUES(${wid},${namespaceId},${tokenHash},1,1)`;
        await h.client`INSERT INTO performance_history_coverage(workspace_id,namespace_id,token_hash,interval_start,interval_end,closed_through,complete,verified_at,epoch) VALUES(${wid},${namespaceId},${tokenHash},clock_timestamp()-interval '7 days',clock_timestamp()+interval '1 day',clock_timestamp()+interval '1 day',true,clock_timestamp(),1)`;
        await h.client`INSERT INTO performance_touchpoints(id,workspace_id,source_id,source_event_id,revision,payload_hash,namespace_id,token_hash,placement_id,clicked_at,consent_generation,expires_at) VALUES(${touchpointId},${wid},${sourceId},'privacy-click',1,${tokenHash},${namespaceId},${tokenHash},${randomUUID()},clock_timestamp()-interval '1 hour',1,clock_timestamp()+interval '7 days')`;
        await h.client`INSERT INTO performance_attribution_results(id,workspace_id,source_id,source_event_id,conversion_revision_id,model_version,calculation_version,history_epoch,consent_generation,input_hash,touchpoint_id,state) VALUES(${resultId},${wid},${sourceId},'privacy-conversion',${revisionId},'last-click-7d-v1',1,1,1,${tokenHash},${touchpointId},'attributed')`;
        await h.client`INSERT INTO performance_attribution_heads(workspace_id,source_id,source_event_id,result_id,calculation_version) VALUES(${wid},${sourceId},'privacy-conversion',${resultId},1)`;
        const disabled = await putConsent(consentRequest(false), route);
        expect(disabled.status).toBe(200);
        let successor: string | null = null;
        if (revoked) {
          successor = randomUUID();
          await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${successor},${`privacy-successor-${successor}`})`;
          await h.client.begin(async (tx) => {
            await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${wid},${successor})`;
            await tx`UPDATE identity_workspaces SET owner_user_id=${successor} WHERE id=${wid}`;
            await tx`DELETE FROM identity_memberships WHERE workspace_id=${wid} AND user_id=${owner.actor.userId}`;
            await tx`UPDATE billing_pilot_grants SET state='revoked',revoked_at=clock_timestamp() WHERE workspace_id=${wid}`;
          });
        }
        async function snapshot() {
          const jobs =
            await h.client`SELECT generation::text,job_kind,status,attempts,fence::text FROM performance_consent_jobs WHERE workspace_id=${wid} ORDER BY generation,job_kind`;
          const [linkage] =
            await h.client`SELECT (SELECT count(*)::int FROM performance_conversion_revisions WHERE workspace_id=${wid} AND token_hash IS NOT NULL) AS conversion_tokens,(SELECT count(*)::int FROM performance_touchpoints WHERE workspace_id=${wid}) AS clicks,(SELECT count(*)::int FROM performance_history_coverage WHERE workspace_id=${wid}) AS coverage,(SELECT count(*)::int FROM performance_token_history_epochs WHERE workspace_id=${wid}) AS epochs`;
          const results =
            await h.client`SELECT state,touchpoint_id,consent_generation::text FROM performance_attribution_results WHERE workspace_id=${wid} ORDER BY id`;
          const [authority] =
            await h.client`SELECT w.owner_user_id,g.state AS grant_state,EXISTS(SELECT 1 FROM identity_memberships m WHERE m.workspace_id=w.id AND m.user_id=${owner.actor.userId}) AS original_member FROM identity_workspaces w JOIN billing_pilot_grants g ON g.workspace_id=w.id WHERE w.id=${wid}`;
          return { jobs, linkage, results, authority };
        }
        const before = await snapshot(),
          beforeBilling = await billingSnapshot();
        expect(before.linkage).toEqual({
          conversion_tokens: 0,
          clicks: 0,
          coverage: 0,
          epochs: 0,
        });
        expect(before.results).toEqual([
          { state: "disabled", touchpoint_id: null, consent_generation: "2" },
        ]);
        const response = await privacyJobsRoute(
          new Request("https://slowlane.invalid/api/performance/jobs", {
            method: "POST",
            headers: {
              authorization: `Bearer ${process.env.INTERNAL_JOB_TOKEN}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ limit: 1 }),
          }),
        );
        const after = await snapshot(),
          afterBilling = await billingSnapshot();

        expect(response.status).toBe(200);
        expect(after.linkage).toEqual(before.linkage);
        expect(after.results).toEqual(before.results);
        expect(afterBilling).toEqual(beforeBilling);
        expect(after.jobs.every((job) => job.status === "done")).toBe(true);
      });
    }
    function capability() {
      return serviceCapabilityForCli("performance.jobs.run");
    }
    const currentJob = (wid: string, generation = "1") => ({
      workspaceId: wid,
      generation,
      jobKind: "recompute_attribution" as const,
    });
    async function seedConversions(count: number, tokens = false) {
      const sourceId = randomUUID(),
        namespaceId = randomUUID();
      await h.client`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state,token_namespace_id)
        VALUES(${sourceId},${owner.workspaceId},${`privacy-${sourceId}`},'meta','active',${namespaceId})`;
      await h.client`INSERT INTO performance_conversion_revisions(workspace_id,source_id,source_event_id,revision,payload_hash,conversion_type,occurred_at,token_hash,token_namespace_id)
        SELECT ${owner.workspaceId}::uuid,${sourceId}::uuid,'privacy-'||n,1,${"b".repeat(64)},'signup',clock_timestamp(),
          CASE WHEN ${tokens} THEN ${"c".repeat(64)} ELSE NULL END,CASE WHEN ${tokens} THEN ${namespaceId}::uuid ELSE NULL END FROM generate_series(1,${count}) n`;
      await h.client`INSERT INTO performance_conversion_heads(workspace_id,source_id,source_event_id,revision_id,revision)
        SELECT workspace_id,source_id,source_event_id,id,1 FROM performance_conversion_revisions WHERE workspace_id=${owner.workspaceId} AND source_id=${sourceId}`;
      return { sourceId, namespaceId };
    }
    it("rejects forged, wrong-purpose and disabled capabilities before claiming or processing persisted jobs", async () => {
      expect(
        (
          await putConsent(consentRequest(true), {
            params: Promise.resolve({ workspaceId: owner.workspaceId }),
          })
        ).status,
      ).toBe(200);
      const job = currentJob(owner.workspaceId),
        before =
          await h.client`SELECT * FROM performance_consent_jobs WHERE workspace_id=${owner.workspaceId}`;
      for (const cap of [
        { purpose: "performance.jobs.run" } as ServiceCapability,
        serviceCapabilityForCli("intelligence.jobs.run"),
      ]) {
        await expect(listRunnableConsentJobs(cap, 5)).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
        await expect(runPersistedConsentJob(cap, job)).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
        await expect(
          h.db.transaction((tx) =>
            processConsentPrivacyBatch(tx, cap, { ...job, fence: "1" }),
          ),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
      const cap = capability();
      vi.stubEnv("INTERNAL_JOB_SCOPES", "intelligence.jobs.run");
      await expect(runPersistedConsentJob(cap, job)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(
        await h.client`SELECT * FROM performance_consent_jobs WHERE workspace_id=${owner.workspaceId}`,
      ).toEqual(before);
    });
    it("recomputes current projections in bounded batches and leaves accounting unchanged", async () => {
      expect(
        (
          await putConsent(consentRequest(true), {
            params: Promise.resolve({ workspaceId: owner.workspaceId }),
          })
        ).status,
      ).toBe(200);
      await seedConversions(501);
      const before = await billingSnapshot(),
        job = currentJob(owner.workspaceId);
      expect(await runPersistedConsentJob(capability(), job)).toEqual({
        state: "queued",
      });
      const [first] =
        await h.client`SELECT count(*)::int AS n FROM performance_attribution_results WHERE workspace_id=${owner.workspaceId}`;
      expect(first.n).toBe(500);
      await h.client`UPDATE performance_consent_jobs SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE workspace_id=${owner.workspaceId}`;
      expect(await runPersistedConsentJob(capability(), job)).toEqual({
        state: "done",
      });
      const [last] =
        await h.client`SELECT count(*)::int AS n,count(*) FILTER(WHERE consent_generation=1)::int AS current FROM performance_attribution_results WHERE workspace_id=${owner.workspaceId}`;
      expect(last).toEqual({ n: 501, current: 501 });
      expect(await runPersistedConsentJob(capability(), job)).toEqual({
        state: "not_claimable",
      });
      expect(await billingSnapshot()).toEqual(before);
    });
    it("erases residual linkage in bounded batches after genuine disable without touching a foreign workspace", async () => {
      const route = {
        params: Promise.resolve({ workspaceId: owner.workspaceId }),
      };
      await putConsent(consentRequest(true), route);
      await putConsent(consentRequest(false), route);
      await seedConversions(501, true);
      const foreign = await h.ownerFixture();
      await h.client`INSERT INTO performance_attribution_consent(workspace_id,enabled,generation,changed_by) VALUES(${foreign.workspaceId},true,9,${foreign.actor.userId})`;
      const foreignBefore =
        await h.client`SELECT * FROM performance_attribution_consent WHERE workspace_id=${foreign.workspaceId}`;
      const before = await billingSnapshot(),
        job = {
          ...currentJob(owner.workspaceId, "2"),
          jobKind: "erase_linkage" as const,
        };
      expect(await runPersistedConsentJob(capability(), job)).toEqual({
        state: "queued",
      });
      const [first] =
        await h.client`SELECT count(*)::int AS n FROM performance_conversion_revisions WHERE workspace_id=${owner.workspaceId} AND token_hash IS NOT NULL`;
      expect(first.n).toBe(1);
      await h.client`UPDATE performance_consent_jobs SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE workspace_id=${owner.workspaceId}`;
      expect(await runPersistedConsentJob(capability(), job)).toEqual({
        state: "done",
      });
      const [last] =
        await h.client`SELECT count(*)::int AS n FROM performance_conversion_revisions WHERE workspace_id=${owner.workspaceId} AND (token_hash IS NOT NULL OR token_namespace_id IS NOT NULL)`;
      expect(last.n).toBe(0);
      expect(
        await h.client`SELECT * FROM performance_attribution_consent WHERE workspace_id=${foreign.workspaceId}`,
      ).toEqual(foreignBefore);
      expect(await billingSnapshot()).toEqual(before);
    });
    it("retires obsolete erase and recompute jobs without deleting new-generation linkage or creating old results", async () => {
      const route = {
        params: Promise.resolve({ workspaceId: owner.workspaceId }),
      };
      await putConsent(consentRequest(true), route);
      await putConsent(consentRequest(false), route);
      const erase = {
        ...currentJob(owner.workspaceId, "2"),
        jobKind: "erase_linkage" as const,
      };
      expect(await runPersistedConsentJob(capability(), erase)).toEqual({
        state: "done",
      });
      expect((await putConsent(consentRequest(true), route)).status).toBe(200);
      // A legacy persisted erase can be rediscovered after consent advances.
      await h.client`UPDATE performance_consent_jobs SET status='queued',next_attempt_at=clock_timestamp() WHERE workspace_id=${owner.workspaceId} AND generation=2 AND job_kind='erase_linkage'`;
      await seedConversions(1, true);
      const before =
        await h.client`SELECT * FROM performance_conversion_revisions WHERE workspace_id=${owner.workspaceId}`;
      for (const job of [
        currentJob(owner.workspaceId),
        currentJob(owner.workspaceId, "2"),
        {
          ...currentJob(owner.workspaceId, "2"),
          jobKind: "erase_linkage" as const,
        },
      ])
        expect(await runPersistedConsentJob(capability(), job)).toEqual({
          state: "done",
        });
      expect(
        await h.client`SELECT * FROM performance_conversion_revisions WHERE workspace_id=${owner.workspaceId}`,
      ).toEqual(before);
      expect(
        await h.client`SELECT * FROM performance_attribution_results WHERE workspace_id=${owner.workspaceId}`,
      ).toHaveLength(0);
    });
    it("fences older running and blocked erasure while ignoring a foreign workspace", async () => {
      const wid = owner.workspaceId;
      const route = { params: Promise.resolve({ workspaceId: wid }) };
      const foreign = await h.ownerFixture();
      await h.client`INSERT INTO performance_attribution_consent(workspace_id,enabled,generation) VALUES(${foreign.workspaceId},false,1)`;
      await h.client`INSERT INTO performance_consent_jobs(workspace_id,generation,job_kind,status) VALUES(${foreign.workspaceId},1,'erase_linkage','blocked')`;
      expect((await putConsent(consentRequest(true), route)).status).toBe(200);
      expect((await putConsent(consentRequest(false), route)).status).toBe(200);
      expect(
        await runPersistedConsentJob(capability(), {
          ...currentJob(wid, "2"),
          jobKind: "erase_linkage",
        }),
      ).toEqual({ state: "done" });

      // Previously persisted obligations can outlive the current generation.
      await h.client`INSERT INTO performance_consent_jobs(workspace_id,generation,job_kind,status,attempts,fence,next_attempt_at) VALUES(${wid},1,'erase_linkage','running',1,1,clock_timestamp()+interval '1 minute')`;
      for (const [status, publicStatus] of [
        ["running", "pending"],
        ["blocked", "blocked"],
      ]) {
        await h.client`UPDATE performance_consent_jobs SET status=${status} WHERE workspace_id=${wid} AND generation=1 AND job_kind='erase_linkage'`;
        const [{ consent_before, jobs_before }] = await h.client`SELECT
          (SELECT to_jsonb(c) FROM performance_attribution_consent c WHERE workspace_id=${wid}) AS consent_before,
          (SELECT jsonb_agg(to_jsonb(j) ORDER BY generation,job_kind) FROM performance_consent_jobs j WHERE workspace_id=${wid}) AS jobs_before`;
        expect((await putConsent(consentRequest(true), route)).status).toBe(
          409,
        );
        expect(
          await (await getConsent(consentRequest(), route)).json(),
        ).toMatchObject({
          data: { enabled: false, generation: "2", purgeStatus: publicStatus },
        });
        const [{ consent_after, jobs_after }] = await h.client`SELECT
          (SELECT to_jsonb(c) FROM performance_attribution_consent c WHERE workspace_id=${wid}) AS consent_after,
          (SELECT jsonb_agg(to_jsonb(j) ORDER BY generation,job_kind) FROM performance_consent_jobs j WHERE workspace_id=${wid}) AS jobs_after`;
        expect(consent_after).toEqual(consent_before);
        expect(jobs_after).toEqual(jobs_before);
      }
    });
    it("rejects stale and expired fences, reclaims a DB-expired lease, and rolls projection changes back with its supplied transaction", async () => {
      await putConsent(consentRequest(true), {
        params: Promise.resolve({ workspaceId: owner.workspaceId }),
      });
      await seedConversions(1);
      const job = currentJob(owner.workspaceId),
        cap = capability();
      await h.client`UPDATE performance_consent_jobs SET status='running',fence=7,attempts=1,updated_at=clock_timestamp() WHERE workspace_id=${owner.workspaceId}`;
      expect(
        await h.db.transaction((tx) =>
          processConsentPrivacyBatch(tx, cap, { ...job, fence: "6" }),
        ),
      ).toEqual({ state: "not_claimable" });
      await expect(
        h.db.transaction(async (tx) => {
          expect(
            await processConsentPrivacyBatch(tx, cap, { ...job, fence: "7" }),
          ).toEqual({ state: "done" });
          throw new Error("controlled_privacy_rollback");
        }),
      ).rejects.toThrow("controlled_privacy_rollback");
      expect(
        await h.client`SELECT * FROM performance_attribution_results WHERE workspace_id=${owner.workspaceId}`,
      ).toHaveLength(0);
      await h.client`UPDATE performance_consent_jobs SET updated_at=clock_timestamp()-interval '61 seconds' WHERE workspace_id=${owner.workspaceId}`;
      expect(
        await h.db.transaction((tx) =>
          processConsentPrivacyBatch(tx, cap, { ...job, fence: "7" }),
        ),
      ).toEqual({ state: "not_claimable" });
      expect(await runPersistedConsentJob(cap, job)).toEqual({ state: "done" });
      const [done] =
        await h.client`SELECT status,fence::text,attempts FROM performance_consent_jobs WHERE workspace_id=${owner.workspaceId}`;
      expect(done).toEqual({ status: "done", fence: "8", attempts: 2 });
    });
    it("blocks future or enabled erase tuples and ignores a locator with no persisted job", async () => {
      await putConsent(consentRequest(true), {
        params: Promise.resolve({ workspaceId: owner.workspaceId }),
      });
      await seedConversions(1, true);
      await h.client`INSERT INTO performance_consent_jobs(workspace_id,generation,job_kind) VALUES(${owner.workspaceId},2,'recompute_attribution'),(${owner.workspaceId},1,'erase_linkage')`;
      const before =
        await h.client`SELECT * FROM performance_conversion_revisions WHERE workspace_id=${owner.workspaceId}`;
      expect(
        await runPersistedConsentJob(
          capability(),
          currentJob(owner.workspaceId, "2"),
        ),
      ).toEqual({ state: "blocked" });
      expect(
        await runPersistedConsentJob(capability(), {
          ...currentJob(owner.workspaceId),
          jobKind: "erase_linkage",
        }),
      ).toEqual({ state: "blocked" });
      expect(
        await runPersistedConsentJob(capability(), currentJob(randomUUID())),
      ).toEqual({ state: "not_claimable" });
      expect(
        await h.client`SELECT * FROM performance_conversion_revisions WHERE workspace_id=${owner.workspaceId}`,
      ).toEqual(before);
    });
    it("does not claim or process after a short original deadline while the workspace lock is held", async () => {
      await putConsent(consentRequest(true), {
        params: Promise.resolve({ workspaceId: owner.workspaceId }),
      });
      await seedConversions(1);
      let unlock!: () => void, locked!: () => void;
      const acquired = new Promise<void>((resolve) => {
          locked = resolve;
        }),
        release = new Promise<void>((resolve) => {
          unlock = resolve;
        });
      const blocker = h.client.begin(async (tx) => {
        await tx`SELECT id FROM identity_workspaces WHERE id=${owner.workspaceId} FOR UPDATE`;
        locked();
        await release;
      });
      await acquired;
      const before =
        await h.client`SELECT * FROM performance_consent_jobs WHERE workspace_id=${owner.workspaceId}`;
      const running = (
        runPersistedConsentJob as unknown as (
          cap: ServiceCapability,
          job: ReturnType<typeof currentJob>,
          deadline: number,
        ) => Promise<unknown>
      )(capability(), currentJob(owner.workspaceId), Date.now() + 40);
      let settled = false;
      const assertion = expect(
        running.finally(() => {
          settled = true;
        }),
      ).rejects.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 150));
      const settledBeforeUnlock = settled;
      unlock();
      await blocker;
      await assertion;
      expect(settledBeforeUnlock).toBe(true);
      expect(
        await h.client`SELECT * FROM performance_consent_jobs WHERE workspace_id=${owner.workspaceId}`,
      ).toEqual(before);
      expect(
        await h.client`SELECT * FROM performance_attribution_results WHERE workspace_id=${owner.workspaceId}`,
      ).toHaveLength(0);
    });
    it("keeps a committed claim truthful when commit acknowledgement consumes the original deadline", async () => {
      await putConsent(consentRequest(true), {
        params: Promise.resolve({ workspaceId: owner.workspaceId }),
      });
      await seedConversions(1);
      const realDb = boundary.db;
      if (!realDb) throw new Error("Native privacy DB unavailable");
      let transactions = 0;
      boundary.db = new Proxy(realDb, {
        get(target, key) {
          if (key !== "transaction") return Reflect.get(target, key);
          return async (...args: Parameters<AppDb["transaction"]>) => {
            const first = ++transactions === 1;
            const result = await target.transaction(...args);
            if (first) await new Promise((resolve) => setTimeout(resolve, 100));
            return result;
          };
        },
      });
      try {
        await expect(
          runPersistedConsentJob(
            capability(),
            currentJob(owner.workspaceId),
            Date.now() + 40,
          ),
        ).rejects.toThrow("performance_consent_job_deadline");
      } finally {
        boundary.db = realDb;
      }
      const [job] =
        await h.client`SELECT status,fence::text,attempts FROM performance_consent_jobs WHERE workspace_id=${owner.workspaceId}`;
      expect(job).toEqual({ status: "running", fence: "1", attempts: 1 });
      expect(
        await h.client`SELECT * FROM performance_attribution_results WHERE workspace_id=${owner.workspaceId}`,
      ).toHaveLength(0);
    });
    it("bounds a conversion-head lock by the same deadline and does not complete or project after timeout", async () => {
      await putConsent(consentRequest(true), {
        params: Promise.resolve({ workspaceId: owner.workspaceId }),
      });
      await seedConversions(1);
      let unlock!: () => void, locked!: () => void;
      const acquired = new Promise<void>((resolve) => {
          locked = resolve;
        }),
        release = new Promise<void>((resolve) => {
          unlock = resolve;
        });
      const blocker = h.client.begin(async (tx) => {
        await tx`SELECT source_event_id FROM performance_conversion_heads WHERE workspace_id=${owner.workspaceId} FOR UPDATE`;
        locked();
        await release;
      });
      await acquired;
      const running = runPersistedConsentJob(
        capability(),
        currentJob(owner.workspaceId),
        Date.now() + 40,
      );
      let settled = false;
      const assertion = expect(
        running.finally(() => {
          settled = true;
        }),
      ).rejects.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 150));
      const settledBeforeUnlock = settled;
      unlock();
      await blocker;
      await assertion;
      expect(settledBeforeUnlock).toBe(true);
      const [job] =
        await h.client`SELECT status,fence::text,attempts FROM performance_consent_jobs WHERE workspace_id=${owner.workspaceId}`;
      expect(job).toEqual({ status: "running", fence: "1", attempts: 1 });
      expect(
        await h.client`SELECT * FROM performance_attribution_results WHERE workspace_id=${owner.workspaceId}`,
      ).toHaveLength(0);
    });
    it("claims a current queued tuple once when two genuine workers race", async () => {
      await putConsent(consentRequest(true), {
        params: Promise.resolve({ workspaceId: owner.workspaceId }),
      });
      await seedConversions(1);
      const results = await Promise.all([
        runPersistedConsentJob(capability(), currentJob(owner.workspaceId)),
        runPersistedConsentJob(capability(), currentJob(owner.workspaceId)),
      ]);
      expect(results.map((result) => result.state).sort()).toEqual([
        "done",
        "not_claimable",
      ]);
      const [job] =
        await h.client`SELECT status,fence::text,attempts FROM performance_consent_jobs WHERE workspace_id=${owner.workspaceId}`;
      expect(job).toEqual({ status: "done", fence: "1", attempts: 1 });
      expect(
        await h.client`SELECT * FROM performance_attribution_results WHERE workspace_id=${owner.workspaceId}`,
      ).toHaveLength(1);
    });
    it("rolls a real SQL failure back and retries only the same fenced job with backoff", async () => {
      await putConsent(consentRequest(true), {
        params: Promise.resolve({ workspaceId: owner.workspaceId }),
      });
      await seedConversions(1);
      const realDb = boundary.db;
      if (!realDb) throw new Error("Native privacy DB unavailable");
      const before = await billingSnapshot();
      let transactions = 0;
      boundary.db = new Proxy(realDb, {
        get(target, key) {
          if (key !== "transaction") return Reflect.get(target, key);
          return async <T>(callback: (tx: AppTx) => Promise<T>) => {
            const fail = ++transactions === 2;
            return target.transaction(async (tx) => {
              const result = await callback(tx);
              if (fail) await tx.execute(sql`SELECT 1/0`);
              return result;
            });
          };
        },
      });
      try {
        await expect(
          runPersistedConsentJob(capability(), currentJob(owner.workspaceId)),
        ).rejects.toThrow();
      } finally {
        boundary.db = realDb;
      }
      const [retry] =
        await h.client`SELECT status,fence::text,attempts,next_attempt_at>clock_timestamp() AS backed_off FROM performance_consent_jobs WHERE workspace_id=${owner.workspaceId}`;
      expect(retry).toEqual({
        status: "queued",
        fence: "1",
        attempts: 1,
        backed_off: true,
      });
      expect(
        await h.client`SELECT * FROM performance_attribution_results WHERE workspace_id=${owner.workspaceId}`,
      ).toHaveLength(0);
      expect(
        await runPersistedConsentJob(
          capability(),
          currentJob(owner.workspaceId),
        ),
      ).toEqual({ state: "not_claimable" });
      await h.client`UPDATE performance_consent_jobs SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE workspace_id=${owner.workspaceId}`;
      expect(
        await runPersistedConsentJob(
          capability(),
          currentJob(owner.workspaceId),
        ),
      ).toEqual({ state: "done" });
      expect(await billingSnapshot()).toEqual(before);
    });
  },
);
