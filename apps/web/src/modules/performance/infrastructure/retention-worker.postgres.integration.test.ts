import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import {
  defaultPerformanceConnections,
  performanceJobAuthority,
  runPerformanceJobsCli,
} from "../presentation/jobs";
import { rotateLockedRetentionJob } from "./repository";
import { runPerformanceJobsWithCapability } from "./worker";

const boundary = vi.hoisted(() => ({ db: null as AppDb | null }));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  getDb: () => {
    if (!boundary.db) throw new Error("Retention fixture unavailable");
    return boundary.db;
  },
}));

const databaseUrl = process.env.PERFORMANCE_PILOT_ANALYTICS_TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)(
  "daily Performance retention on native PostgreSQL",
  () => {
    let h: ResearchFixture;
    beforeAll(async () => {
      if (!databaseUrl) throw new Error("Explicit test allocation required");
      h = await openResearchFixture(databaseUrl);
      boundary.db = h.db;
      vi.stubEnv("INTERNAL_JOB_SCOPES", "performance.jobs.run");
    }, 120_000);
    afterAll(async () => {
      boundary.db = null;
      if (h) await h.close();
      vi.unstubAllEnvs();
    });

    it("does not finish the day with a locked expired click and retries as the current owner", async () => {
      const { workspaceId: wid, actor } = await h.ownerFixture();
      const successor = randomUUID(),
        source = randomUUID(),
        ns = randomUUID(),
        token = "a".repeat(64);
      const q = h.client;
      await q`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state,token_namespace_id)
      VALUES(${source},${wid},'retention','meta','active',${ns})`;
      await q`INSERT INTO performance_touchpoints(workspace_id,source_id,source_event_id,revision,payload_hash,namespace_id,token_hash,placement_id,clicked_at,consent_generation,expires_at)
      VALUES(${wid},${source},'expired',1,${token},${ns},${token},${randomUUID()},now()-interval '40 days',1,now()-interval '1 day')`;
      await q`INSERT INTO performance_retention_jobs(workspace_id,initiator_user_id,run_date)
      VALUES(${wid},${actor.userId},current_date)`;
      await q`INSERT INTO users(id,clerk_user_id) VALUES(${successor},${`retention-${successor}`})`;
      await q.begin(async (tx) => {
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${wid},${successor})`;
        await tx`UPDATE identity_workspaces SET owner_user_id=${successor} WHERE id=${wid}`;
        await tx`DELETE FROM identity_memberships WHERE workspace_id=${wid} AND user_id=${actor.userId}`;
        await tx`UPDATE billing_pilot_grants SET state='revoked',revoked_at=greatest(created_at,clock_timestamp()) WHERE workspace_id=${wid}`;
      });
      const job = () =>
        q`SELECT status,attempts,initiator_user_id FROM performance_retention_jobs WHERE workspace_id=${wid}`;
      const runId = `retention:${wid}`;
      await q.begin(async (lock) => {
        await lock`SELECT id FROM performance_touchpoints WHERE workspace_id=${wid} FOR UPDATE`;
        const { outcomes } = await runPerformanceJobsCli();
        expect(outcomes).toContainEqual(
          expect.objectContaining({ runId, status: "failed" }),
        );
        expect(await job()).toEqual([
          { status: "queued", attempts: 0, initiator_user_id: actor.userId },
        ]);
      });
      expect((await runPerformanceJobsCli()).outcomes).toContainEqual({
        runId,
        status: "done",
      });
      expect(await job()).toEqual([
        { status: "done", attempts: 1, initiator_user_id: successor },
      ]);
      expect(
        await q`SELECT id FROM performance_touchpoints WHERE workspace_id=${wid}`,
      ).toHaveLength(0);
      expect((await runPerformanceJobsCli()).outcomes).not.toContainEqual(
        expect.objectContaining({ runId }),
      );
    });

    it("clears old facts, linkage and receipts in bounded batches without sweeping another workspace", async () => {
      const { workspaceId: wid, actor } = await h.ownerFixture();
      const foreign = await h.ownerFixture();
      const source = randomUUID(),
        ns = randomUUID(),
        hash = "b".repeat(64);
      const q = h.client;
      // The second workspace is not due for maintenance. Its expired key must survive both passes.
      await q`INSERT INTO performance_retention_jobs(workspace_id,initiator_user_id,run_date,next_attempt_at)
      VALUES(${foreign.workspaceId},${foreign.actor.userId},current_date,now()+interval '1 day')`;
      await q`INSERT INTO performance_request_keys(workspace_id,actor_id,operation,idempotency_key,payload_hash,expires_at)
      VALUES (${foreign.workspaceId},${foreign.actor.userId},'import','expired',${hash},now()-interval '1 day'),
      (${wid},${actor.userId},'import','expired',${hash},now()-interval '1 day'),
      (${wid},${actor.userId},'import','current',${hash},now()+interval '1 day')`;
      await q`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state,token_namespace_id)
      VALUES(${source},${wid},'retention','meta','active',${ns})`;
      await q`INSERT INTO performance_source_import_nonces(workspace_id,source_id,nonce,operation,request_hash,idempotency_key,created_at)
      VALUES(${wid},${source},'old','conversions',${hash},'expired',now()-interval '31 days'),
        (${wid},${source},'recent','conversions',${hash},'current',now())`;
      await q`INSERT INTO performance_metrics_configuration_receipts(workspace_id,actor_id,request_key,command_hash,source_id,result,created_at,expires_at)
      SELECT ${wid},${actor.userId},'receipt-'||n,${hash},${source},'{}'::jsonb,
        CASE WHEN n=0 THEN now() ELSE now()-interval '375 days' END,
        CASE WHEN n=0 THEN now()+interval '375 days' ELSE now()-interval '1 day' END FROM generate_series(0,501) n`;
      await q`INSERT INTO performance_conversion_revisions(workspace_id,source_id,source_event_id,revision,payload_hash,conversion_type,occurred_at,token_hash,token_namespace_id)
      SELECT ${wid},${source},'event-'||age,1,${hash},'signup',now()-age*interval '1 day',${hash},${ns}
      FROM (VALUES(375),(31)) t(age)`;
      await q`INSERT INTO performance_conversion_heads(workspace_id,source_id,source_event_id,revision_id,revision)
      SELECT workspace_id,source_id,source_event_id,id,revision FROM performance_conversion_revisions WHERE workspace_id=${wid}`;
      await q`INSERT INTO performance_conversion_adjustments(workspace_id,source_id,source_event_id,conversion_source_event_id,revision,payload_hash,conversion_revision_id,amount_minor,currency,reason)
      SELECT workspace_id,source_id,'adjustment',source_event_id,1,payload_hash,id,100,'USD','correction'
      FROM performance_conversion_revisions WHERE workspace_id=${wid} AND source_event_id='event-375'`;
      await q`INSERT INTO performance_attribution_results(workspace_id,source_id,source_event_id,conversion_revision_id,model_version,calculation_version,history_epoch,consent_generation,input_hash,state)
      SELECT workspace_id,source_id,source_event_id,id,'last-click-7d-v1',1,1,1,payload_hash,'unattributed' FROM performance_conversion_revisions WHERE workspace_id=${wid}`;
      await q`INSERT INTO performance_attribution_heads(workspace_id,source_id,source_event_id,result_id,calculation_version)
      SELECT workspace_id,source_id,source_event_id,id,calculation_version FROM performance_attribution_results WHERE workspace_id=${wid}`;
      await q`INSERT INTO performance_token_history_epochs(workspace_id,namespace_id,token_hash,epoch) VALUES(${wid},${ns},${hash},1)`;
      await q`INSERT INTO performance_history_coverage(workspace_id,namespace_id,token_hash,interval_start,interval_end,closed_through,complete,verified_at,epoch)
      VALUES(${wid},${ns},${hash},now()-interval '45 days',now(),now(),true,now(),1)`;

      const runId = `retention:${wid}`;
      const receipts = () =>
        q`SELECT request_key FROM performance_metrics_configuration_receipts WHERE workspace_id=${wid}`;
      expect((await runPerformanceJobsCli()).outcomes).toContainEqual({
        runId,
        status: "queued",
      });
      expect(await receipts()).toHaveLength(2);
      expect(
        await q`SELECT source_event_id, token_hash, token_namespace_id FROM performance_conversion_revisions WHERE workspace_id=${wid}`,
      ).toEqual([
        {
          source_event_id: "event-31",
          token_hash: null,
          token_namespace_id: null,
        },
      ]);
      expect(
        await q`SELECT source_event_id,state FROM performance_attribution_results WHERE workspace_id=${wid}`,
      ).toEqual([{ source_event_id: "event-31", state: "unknown_history" }]);
      expect(
        await q`SELECT source_event_id FROM performance_conversion_heads WHERE workspace_id=${wid}`,
      ).toEqual([{ source_event_id: "event-31" }]);
      expect(
        await q`SELECT source_event_id FROM performance_attribution_heads WHERE workspace_id=${wid}`,
      ).toEqual([{ source_event_id: "event-31" }]);
      expect(
        await q`SELECT id FROM performance_conversion_adjustments WHERE workspace_id=${wid}`,
      ).toHaveLength(0);
      expect(
        await q`SELECT token_hash FROM performance_history_coverage WHERE workspace_id=${wid}`,
      ).toHaveLength(0);
      expect(
        await q`SELECT token_hash FROM performance_token_history_epochs WHERE workspace_id=${wid}`,
      ).toHaveLength(0);
      expect(
        await q`SELECT nonce FROM performance_source_import_nonces WHERE workspace_id=${wid}`,
      ).toEqual([{ nonce: "recent" }]);

      await q`UPDATE performance_retention_jobs SET next_attempt_at=now() WHERE workspace_id=${wid}`;
      expect((await runPerformanceJobsCli()).outcomes).toContainEqual({
        runId,
        status: "done",
      });
      expect(await receipts()).toEqual([{ request_key: "receipt-0" }]);
      expect(
        await q`SELECT idempotency_key FROM performance_request_keys WHERE workspace_id=${wid}`,
      ).toEqual([{ idempotency_key: "current" }]);
      expect(
        await q`SELECT idempotency_key FROM performance_request_keys WHERE workspace_id=${foreign.workspaceId}`,
      ).toEqual([{ idempotency_key: "expired" }]);
    });

    it("keeps old metrics pinned by a current decision until that decision expires", async () => {
      const { workspaceId: wid, actor } = await h.ownerFixture();
      const source = randomUUID(),
        hash = "c".repeat(64);
      const q = h.client;
      await q`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state)
        VALUES(${source},${wid},'metrics','meta','active')`;
      await q`INSERT INTO performance_metric_revisions(workspace_id,source_id,logical_key,revision_key,revision_order,payload_hash,metric,definition_version,interval_start,interval_end,observation_kind,value,provider_as_of)
        SELECT ${wid},${source},metric,'v1',1,${hash},metric,'v1',now()-interval '401 days',now()-interval '400 days','interval',3,now()-interval '400 days'
        FROM (VALUES('views'),('likes')) t(metric)`;
      await q`INSERT INTO performance_metric_heads(workspace_id,source_id,logical_key,revision_id,revision_order)
        SELECT workspace_id,source_id,logical_key,id,revision_order FROM performance_metric_revisions WHERE workspace_id=${wid}`;
      await q`INSERT INTO performance_coverage_segments(workspace_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end,revision_epoch,verified_at,complete)
        SELECT workspace_id,source_id,metric,definition_version,${hash},interval_start,interval_end,1,provider_as_of,true FROM performance_metric_revisions WHERE workspace_id=${wid}`;
      await q`INSERT INTO performance_learnings(workspace_id,canonical_query,policy_version,evidence_revision_ids,evidence_hash,status,created_at)
        SELECT workspace_id,'{}'::jsonb,'test',ARRAY[id],${hash},'ready',interval_end FROM performance_metric_revisions WHERE workspace_id=${wid} AND metric='views'`;
      await q`INSERT INTO performance_decisions(workspace_id,learning_id,actor_id)
        SELECT workspace_id,id,${actor.userId} FROM performance_learnings WHERE workspace_id=${wid}`;
      const evidence = async () => ({
        revisions:
          await q`SELECT metric FROM performance_metric_revisions WHERE workspace_id=${wid}`,
        heads:
          await q`SELECT logical_key FROM performance_metric_heads WHERE workspace_id=${wid}`,
        coverage:
          await q`SELECT metric FROM performance_coverage_segments WHERE workspace_id=${wid}`,
      });
      const done = { runId: `retention:${wid}`, status: "done" };
      expect((await runPerformanceJobsCli()).outcomes).toContainEqual(done);
      expect(await evidence()).toEqual({
        revisions: [{ metric: "views" }],
        heads: [{ logical_key: "views" }],
        coverage: [{ metric: "views" }],
      });

      // Advance the persisted dates to the next eligible daily run.
      await q`UPDATE performance_retention_jobs SET run_date=current_date-1 WHERE workspace_id=${wid}`;
      await q`UPDATE performance_decisions SET created_at=now()-interval '375 days' WHERE workspace_id=${wid}`;
      expect((await runPerformanceJobsCli()).outcomes).toContainEqual(done);
      expect(await evidence()).toEqual({
        revisions: [],
        heads: [],
        coverage: [],
      });
      expect(
        await q`SELECT id FROM performance_decisions WHERE workspace_id=${wid}`,
      ).toHaveLength(0);
      expect(
        await q`SELECT id FROM performance_learnings WHERE workspace_id=${wid}`,
      ).toHaveLength(0);
    });

    it("rejects ownerless workspaces and rechecks a departed owner between discovery and claim", async () => {
      const { workspaceId: wid, actor } = await h.ownerFixture();
      const q = h.client;
      // The migrated schema forbids committing an owner without membership.
      await expect(
        q`DELETE FROM identity_memberships WHERE workspace_id=${wid} AND user_id=${actor.userId}`,
      ).rejects.toMatchObject({
        code: "23503",
        constraint_name: "identity_workspaces_owner_membership_fk",
      });
      const successor = randomUUID();
      await q`INSERT INTO users(id,clerk_user_id) VALUES(${successor},${`retention-${successor}`})`;
      const key = () =>
        q`SELECT idempotency_key FROM performance_request_keys WHERE workspace_id=${wid}`;
      await q`INSERT INTO performance_request_keys(workspace_id,actor_id,operation,idempotency_key,payload_hash,expires_at)
          VALUES (${wid},${actor.userId},'import','expired',${"d".repeat(64)},now()-interval '1 day')`;
      const runId = `retention:${wid}`;
      const stale = await runPerformanceJobsWithCapability({
        capability: performanceJobAuthority.authorizeCli(),
        connections: defaultPerformanceConnections(),
        authority: {
          ...performanceJobAuthority,
          async listRetentionScopes(...args) {
            const scopes = await performanceJobAuthority.listRetentionScopes(
              ...args,
            );
            expect(scopes).toContainEqual({
              workspaceId: wid,
              initiatorUserId: actor.userId,
            });
            await q.begin(async (tx) => {
              await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${wid},${successor})`;
              await tx`UPDATE identity_workspaces SET owner_user_id=${successor} WHERE id=${wid}`;
              await tx`DELETE FROM identity_memberships WHERE workspace_id=${wid} AND user_id=${actor.userId}`;
            });
            return scopes;
          },
        },
      });
      expect(stale.outcomes).toContainEqual(
        expect.objectContaining({ runId, status: "failed" }),
      );
      expect(await key()).toHaveLength(1);
      expect(
        await q`SELECT id FROM performance_retention_jobs WHERE workspace_id=${wid}`,
      ).toHaveLength(0);
      expect((await runPerformanceJobsCli()).outcomes).toContainEqual({
        runId,
        status: "done",
      });
      expect(await key()).toHaveLength(0);
      expect(
        await q`SELECT initiator_user_id FROM performance_retention_jobs WHERE workspace_id=${wid}`,
      ).toEqual([{ initiator_user_id: successor }]);
    });

    it("excludes protected jobs from discovery and preserves them on late lock recovery", async () => {
      const { workspaceId, actor } = await h.ownerFixture();
      const q = h.client;
      const capability = performanceJobAuthority.authorizeCli();
      const scope = { workspaceId, initiatorUserId: actor.userId };
      const read = () =>
        q`SELECT * FROM performance_retention_jobs WHERE workspace_id=${workspaceId}`;
      for (const status of ["blocked", "running", "queued", "done"]) {
        await q`INSERT INTO performance_retention_jobs(workspace_id,initiator_user_id,run_date,status,lease_until,next_attempt_at)
          VALUES (${workspaceId},${actor.userId},current_date,${status},
            CASE WHEN ${status}='running' THEN now()+interval '1 hour' ELSE NULL END,
            CASE WHEN ${status}='queued' THEN now()+interval '1 hour' ELSE now() END)
          ON CONFLICT(workspace_id,run_date) DO UPDATE SET status=excluded.status,
            lease_until=excluded.lease_until,next_attempt_at=excluded.next_attempt_at`;
        const before = await read();
        expect(
          await performanceJobAuthority.listRetentionScopes(capability, 20),
        ).not.toContainEqual(scope);
        const deadline = Date.now() + 5000;
        await performanceJobAuthority.withWorkspace(
          capability,
          scope,
          (transaction) =>
            rotateLockedRetentionJob({ ...scope, transaction, deadline }),
          deadline,
        );
        expect(await read()).toEqual(before);
      }
    });

    it("moves past five persistently locked workspaces and retries each after release", async () => {
      const q = h.client;
      const workspaces: string[] = [];
      for (let i = 0; i < 6; i++)
        workspaces.push((await h.ownerFixture()).workspaceId);
      const capability = performanceJobAuthority.authorizeCli();
      const scopes = await performanceJobAuthority.listRetentionScopes(
        capability,
        6,
      );
      expect(scopes.map((s) => s.workspaceId).sort()).toEqual(
        workspaces.sort(),
      );
      const locked = scopes.slice(0, 5).map((s) => s.workspaceId);
      const later = scopes[5].workspaceId;
      const token = "e".repeat(64);
      for (const workspace of workspaces) {
        const source = randomUUID(),
          ns = randomUUID();
        await q`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state,token_namespace_id)
          VALUES(${source},${workspace},'retention','meta','active',${ns})`;
        await q`INSERT INTO performance_touchpoints(workspace_id,source_id,source_event_id,revision,payload_hash,namespace_id,token_hash,placement_id,clicked_at,consent_generation,expires_at)
          VALUES(${workspace},${source},'expired',1,${token},${ns},${token},${randomUUID()},now()-interval '40 days',1,now()-interval '1 day')`;
      }
      const remaining = async () =>
        (
          await q`SELECT workspace_id FROM performance_touchpoints WHERE workspace_id IN ${q(workspaces)}`
        )
          .map((r) => r.workspace_id)
          .sort();
      await q.begin(async (lock) => {
        await lock`SELECT id FROM performance_touchpoints WHERE workspace_id IN ${q(locked)} FOR UPDATE`;
        const first = await runPerformanceJobsCli();
        expect(first.outcomes).toEqual(
          locked.map((id) =>
            expect.objectContaining({
              runId: `retention:${id}`,
              status: "failed",
            }),
          ),
        );
        expect(await remaining()).toEqual(workspaces);
        expect((await runPerformanceJobsCli()).outcomes).toContainEqual({
          runId: `retention:${later}`,
          status: "done",
        });
        for (let i = 0; i < 2; i++) {
          const retry = await runPerformanceJobsCli();
          expect(retry.outcomes).toHaveLength(5);
          expect(
            retry.outcomes.every((outcome) => outcome.status === "failed"),
          ).toBe(true);
        }
        expect(await remaining()).toEqual([...locked].sort());
        expect(
          await q`SELECT id FROM performance_retention_jobs WHERE workspace_id IN ${q(locked)} AND status='queued' AND attempts=0 AND fence=0`,
        ).toHaveLength(5);
      });
      const released = await runPerformanceJobsCli();
      expect(released.outcomes).toHaveLength(5);
      expect(
        released.outcomes.every((outcome) => outcome.status === "done"),
      ).toBe(true);
      expect(await remaining()).toEqual([]);
    }, 30_000);

    it("holds several tenants across worker runs, releases them one by one and retires every expired fact exactly once", async () => {
      const q = h.client;
      const facts = async (workspaceId: string) => ({
        receipts:
          await q`SELECT request_key FROM performance_metrics_configuration_receipts WHERE workspace_id=${workspaceId} ORDER BY request_key`,
        requestKeys:
          await q`SELECT idempotency_key FROM performance_request_keys WHERE workspace_id=${workspaceId} ORDER BY idempotency_key`,
        touchpoints:
          await q`SELECT id FROM performance_touchpoints WHERE workspace_id=${workspaceId}`,
        revisions:
          await q`SELECT source_event_id FROM performance_conversion_revisions WHERE workspace_id=${workspaceId}`,
        conversionHeads:
          await q`SELECT source_event_id FROM performance_conversion_heads WHERE workspace_id=${workspaceId}`,
        adjustments:
          await q`SELECT conversion_source_event_id FROM performance_conversion_adjustments WHERE workspace_id=${workspaceId}`,
        attributionResults:
          await q`SELECT source_event_id,state FROM performance_attribution_results WHERE workspace_id=${workspaceId}`,
        attributionHeads:
          await q`SELECT source_event_id FROM performance_attribution_heads WHERE workspace_id=${workspaceId}`,
        attributionJobs:
          await q`SELECT id FROM performance_attribution_jobs WHERE workspace_id=${workspaceId}`,
        nonces:
          await q`SELECT nonce FROM performance_source_import_nonces WHERE workspace_id=${workspaceId} ORDER BY nonce`,
        historyCoverage:
          await q`SELECT count(*)::int AS n FROM performance_history_coverage WHERE workspace_id=${workspaceId}`,
        historyEpochs:
          await q`SELECT count(*)::int AS n FROM performance_token_history_epochs WHERE workspace_id=${workspaceId}`,
        metricRevisions:
          await q`SELECT metric FROM performance_metric_revisions WHERE workspace_id=${workspaceId} ORDER BY metric`,
        metricHeads:
          await q`SELECT logical_key FROM performance_metric_heads WHERE workspace_id=${workspaceId} ORDER BY logical_key`,
        coverageSegments:
          await q`SELECT metric FROM performance_coverage_segments WHERE workspace_id=${workspaceId} ORDER BY metric`,
        decisions:
          await q`SELECT id FROM performance_decisions WHERE workspace_id=${workspaceId}`,
        learnings:
          await q`SELECT id FROM performance_learnings WHERE workspace_id=${workspaceId}`,
      });
      const job = (workspaceId: string) =>
        q`SELECT status,attempts FROM performance_retention_jobs WHERE workspace_id=${workspaceId}`;
      const seeded = new Map<string, Awaited<ReturnType<typeof facts>>>();
      for (let index = 0; index < 6; index++) {
        const { workspaceId, actor } = await h.ownerFixture();
        const source = randomUUID(),
          namespace = randomUUID(),
          token = String.fromCharCode(97 + index).repeat(64),
          conversionToken = (index + 1).toString().repeat(64),
          hash = index.toString(16).padStart(2, "0").repeat(32);
        await q`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state,token_namespace_id)
          VALUES(${source},${workspaceId},'retention','meta','active',${namespace})`;
        // One expired and one live receipt/key: only the expired pair may go.
        await q`INSERT INTO performance_metrics_configuration_receipts(workspace_id,actor_id,request_key,command_hash,source_id,result,created_at,expires_at)
          VALUES (${workspaceId},${actor.userId},'expired',${hash},${source},'{}'::jsonb,now()-interval '376 days',now()-interval '1 day'),
            (${workspaceId},${actor.userId},'live',${hash},${source},'{}'::jsonb,now(),now()+interval '375 days')`;
        await q`INSERT INTO performance_request_keys(workspace_id,actor_id,operation,idempotency_key,payload_hash,expires_at)
          VALUES (${workspaceId},${actor.userId},'import','expired',${hash},now()-interval '1 day'),
            (${workspaceId},${actor.userId},'import','live',${hash},now()+interval '1 day')`;
        // The expired click is the fact the sustained lock holds.
        await q`INSERT INTO performance_touchpoints(workspace_id,source_id,source_event_id,revision,payload_hash,namespace_id,token_hash,placement_id,clicked_at,consent_generation,expires_at)
          VALUES(${workspaceId},${source},'expired',1,${token},${namespace},${token},${randomUUID()},now()-interval '40 days',1,now()-interval '1 day')`;
        await q`INSERT INTO performance_source_import_nonces(workspace_id,source_id,nonce,operation,request_hash,idempotency_key,created_at)
          VALUES(${workspaceId},${source},'old','conversions',${hash},'expired',now()-interval '31 days'),
            (${workspaceId},${source},'recent','conversions',${hash},'live',now())`;
        await q`INSERT INTO performance_conversion_revisions(workspace_id,source_id,source_event_id,revision,payload_hash,conversion_type,occurred_at,token_hash,token_namespace_id)
          VALUES(${workspaceId},${source},'expired',1,${hash},'signup',now()-interval '375 days',${conversionToken},${namespace})`;
        await q`INSERT INTO performance_conversion_heads(workspace_id,source_id,source_event_id,revision_id,revision)
          SELECT workspace_id,source_id,source_event_id,id,revision FROM performance_conversion_revisions WHERE workspace_id=${workspaceId}`;
        await q`INSERT INTO performance_conversion_adjustments(workspace_id,source_id,source_event_id,conversion_source_event_id,revision,payload_hash,conversion_revision_id,amount_minor,currency,reason)
          SELECT workspace_id,source_id,'adjustment',source_event_id,1,payload_hash,id,100,'USD','correction'
          FROM performance_conversion_revisions WHERE workspace_id=${workspaceId}`;
        await q`INSERT INTO performance_attribution_results(workspace_id,source_id,source_event_id,conversion_revision_id,model_version,calculation_version,history_epoch,consent_generation,input_hash,state)
          SELECT workspace_id,source_id,source_event_id,id,'last-click-7d-v1',1,1,1,payload_hash,'unattributed' FROM performance_conversion_revisions WHERE workspace_id=${workspaceId}`;
        await q`INSERT INTO performance_attribution_heads(workspace_id,source_id,source_event_id,result_id,calculation_version)
          SELECT workspace_id,source_id,source_event_id,id,calculation_version FROM performance_attribution_results WHERE workspace_id=${workspaceId}`;
        await q`INSERT INTO performance_token_history_epochs(workspace_id,namespace_id,token_hash,epoch) VALUES(${workspaceId},${namespace},${conversionToken},1)`;
        await q`INSERT INTO performance_history_coverage(workspace_id,namespace_id,token_hash,interval_start,interval_end,closed_through,complete,verified_at,epoch)
          VALUES(${workspaceId},${namespace},${conversionToken},now()-interval '45 days',now(),now(),true,now(),1)`;
        // 'views' stays referenced by a live decision; 'likes' has no reference.
        await q`INSERT INTO performance_metric_revisions(workspace_id,source_id,logical_key,revision_key,revision_order,payload_hash,metric,definition_version,interval_start,interval_end,observation_kind,value,provider_as_of)
          SELECT ${workspaceId},${source},metric,'v1',1,${hash},metric,'v1',now()-interval '401 days',now()-interval '400 days','interval',3,now()-interval '400 days'
          FROM (VALUES('views'),('likes')) t(metric)`;
        await q`INSERT INTO performance_metric_heads(workspace_id,source_id,logical_key,revision_id,revision_order)
          SELECT workspace_id,source_id,logical_key,id,revision_order FROM performance_metric_revisions WHERE workspace_id=${workspaceId}`;
        await q`INSERT INTO performance_coverage_segments(workspace_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end,revision_epoch,verified_at,complete)
          SELECT workspace_id,source_id,metric,definition_version,${hash},interval_start,interval_end,1,provider_as_of,true FROM performance_metric_revisions WHERE workspace_id=${workspaceId}`;
        await q`INSERT INTO performance_learnings(workspace_id,canonical_query,policy_version,evidence_revision_ids,evidence_hash,status,created_at)
          SELECT workspace_id,'{}'::jsonb,'test',ARRAY[id],${hash},'ready',now() FROM performance_metric_revisions WHERE workspace_id=${workspaceId} AND metric='views'`;
        await q`INSERT INTO performance_decisions(workspace_id,learning_id,actor_id)
          SELECT workspace_id,id,${actor.userId} FROM performance_learnings WHERE workspace_id=${workspaceId}`;
        seeded.set(workspaceId, await facts(workspaceId));
      }
      const capability = performanceJobAuthority.authorizeCli();
      // Discovery order decides which tenant the five-scope limit defers.
      const order = (
        await performanceJobAuthority.listRetentionScopes(capability, 20)
      )
        .map((scope) => scope.workspaceId)
        .filter((workspaceId) => seeded.has(workspaceId));
      expect(order).toHaveLength(6);
      const [first, second, third, fourth, fifth, deferred] = order;
      const pass = async () =>
        Object.fromEntries(
          (await runPerformanceJobsCli()).outcomes
            .filter((outcome) => outcome.runId.startsWith("retention:"))
            .map((outcome) => [
              outcome.runId.slice("retention:".length),
              outcome.status,
            ]),
        );
      const hold = (workspaceId: string) => {
        let acquired!: () => void;
        const ready = new Promise<void>((resolve) => (acquired = resolve));
        let release!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        const holding = q.begin(async (lock) => {
          await lock`SELECT id FROM performance_touchpoints WHERE workspace_id IN ${lock([workspaceId])} FOR UPDATE`;
          acquired();
          await released;
        });
        return { ready, release, holding };
      };
      const holds = new Map<string, ReturnType<typeof hold>>();
      const holdTenant = async (workspaceId: string) => {
        const held = hold(workspaceId);
        holds.set(workspaceId, held);
        await held.ready;
      };
      const releaseTenant = async (workspaceId: string) => {
        const held = holds.get(workspaceId);
        if (!held) throw new Error("missing retention tenant hold");
        holds.delete(workspaceId);
        held.release();
        await held.holding;
      };
      try {
        for (const workspaceId of [first, second, third])
          await holdTenant(workspaceId);
        // The locked three roll back whole and stay due; the two unlocked
        // tenants finish in the same run and the fifth-scope limit defers one.
        const firstRun = await pass();
        expect(Object.keys(firstRun)).toEqual([
          first,
          second,
          third,
          fourth,
          fifth,
        ]);
        expect(firstRun).toEqual({
          [first]: "failed",
          [second]: "failed",
          [third]: "failed",
          [fourth]: "done",
          [fifth]: "done",
        });
        expect(await job(deferred)).toEqual([]);
        // A second run under the same locks retries every holder, and the
        // never-attempted tenant is discovered ahead of them.
        const secondRun = await pass();
        expect(Object.keys(secondRun)).toEqual([
          deferred,
          first,
          second,
          third,
        ]);
        expect(secondRun).toEqual({
          [deferred]: "done",
          [first]: "failed",
          [second]: "failed",
          [third]: "failed",
        });
        for (const workspaceId of [first, second, third]) {
          expect(await facts(workspaceId)).toEqual(seeded.get(workspaceId));
          expect(await job(workspaceId)).toEqual([
            { status: "queued", attempts: 0 },
          ]);
        }
        // Releasing one tenant per run completes exactly that tenant.
        await releaseTenant(first);
        expect(await pass()).toEqual({
          [first]: "done",
          [second]: "failed",
          [third]: "failed",
        });
        await releaseTenant(second);
        expect(await pass()).toEqual({ [second]: "done", [third]: "failed" });
        await releaseTenant(third);
        expect(await pass()).toEqual({ [third]: "done" });
        const settled = new Map<string, Awaited<ReturnType<typeof facts>>>();
        for (const workspaceId of order)
          settled.set(workspaceId, await facts(workspaceId));
        // No tenant is due again, so no expired fact is retired twice.
        expect(await pass()).toEqual({});
        for (const workspaceId of order) {
          expect(await job(workspaceId)).toEqual([
            { status: "done", attempts: 1 },
          ]);
          expect(settled.get(workspaceId)).toEqual({
            receipts: [{ request_key: "live" }],
            requestKeys: [{ idempotency_key: "live" }],
            touchpoints: [],
            revisions: [],
            conversionHeads: [],
            adjustments: [],
            attributionResults: [],
            attributionHeads: [],
            attributionJobs: [],
            nonces: [{ nonce: "recent" }],
            historyCoverage: [{ n: 0 }],
            historyEpochs: [{ n: 0 }],
            metricRevisions: [{ metric: "views" }],
            metricHeads: [{ logical_key: "views" }],
            coverageSegments: [{ metric: "views" }],
            decisions: [{ id: expect.any(String) }],
            learnings: [{ id: expect.any(String) }],
          });
          expect(await facts(workspaceId)).toEqual(settled.get(workspaceId));
        }
      } finally {
        for (const workspaceId of [...holds.keys()])
          await releaseTenant(workspaceId);
      }
    }, 60_000);
  },
);
