import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { POST as jobs } from "@/app/api/performance/jobs/route";
import { GET as readPlanning } from "@/app/api/planning/[...segments]/route";
import { GET as analytics } from "@/app/api/workspaces/[workspaceId]/performance/analytics/route";
import { PUT as changeConsent } from "@/app/api/workspaces/[workspaceId]/performance/consent/route";
import { POST as importAdjustments } from "@/app/api/workspaces/[workspaceId]/performance/conversions/adjustments/import/route";
import { POST as importConversions } from "@/app/api/workspaces/[workspaceId]/performance/conversions/import/route";
import { GET as listConversions } from "@/app/api/workspaces/[workspaceId]/performance/conversions/route";
import { PATCH as acceptDecision } from "@/app/api/workspaces/[workspaceId]/performance/decisions/[id]/route";
import {
  GET as listDecisions,
  POST as proposeDecision,
} from "@/app/api/workspaces/[workspaceId]/performance/decisions/route";
import { POST as calculateLearning } from "@/app/api/workspaces/[workspaceId]/performance/learnings/route";
import { PUT as configureSource } from "@/app/api/workspaces/[workspaceId]/performance/sources/[id]/configuration/route";
import {
  POST as createSource,
  GET as listSources,
} from "@/app/api/workspaces/[workspaceId]/performance/sources/route";
import { GET as readSync } from "@/app/api/workspaces/[workspaceId]/performance/sync/[id]/route";
import { POST as syncSource } from "@/app/api/workspaces/[workspaceId]/performance/sync/route";
import { POST as importTouchpoints } from "@/app/api/workspaces/[workspaceId]/performance/touchpoints/import/route";
import type { Actor } from "@/lib/auth/actor";
import { withWorkspaceMutationInDb } from "@/lib/auth/workspace";
import type { AppDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { acceptRecommendation } from "@/modules/planning/application/accept-recommendation";
import { createCredentialVault } from "@/modules/publishing/infrastructure/credential-vault";
import { signSourceImport } from "../domain/source-import-signature";
import {
  defaultPerformanceConnections,
  performanceJobAuthority,
  runPerformanceJobsCli,
} from "../presentation/jobs";
import { performancePlanningHandoff } from "./planning-adapter";
import {
  concreteProviderAdapters,
  type ProviderObservation,
} from "./provider-adapter";
import { erasePerformanceWorkspace } from "./repository";
import { runPerformanceJobsWithCapability } from "./worker";

const boundary = vi.hoisted(() => {
  const value = {
    db: null as AppDb | null,
    actor: null as Actor | null,
    http: async (
      _input: RequestInfo | URL,
      _init?: RequestInit,
    ): Promise<Response> => {
      throw new Error("uncontrolled_metrics_HTTP_forbidden");
    },
  };
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    value.http(input, init),
  );
  return value;
});
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  getDb: () => {
    if (!boundary.db) throw new Error("fixture unavailable");
    return boundary.db;
  },
}));
vi.mock("@/lib/auth/actor", () => ({
  requireActor: async () => {
    if (!boundary.actor) throw new Error("actor unavailable");
    return boundary.actor;
  },
}));
const url = process.env.PERFORMANCE_PILOT_ANALYTICS_TEST_DATABASE_URL;
const from = "2026-03-07T08:00:00.000Z",
  to = "2026-03-10T07:00:00.000Z";
describe.skipIf(!url)(
  "configured Metrics actual default routes and worker",
  () => {
    let h: ResearchFixture;
    let owner: Awaited<ReturnType<ResearchFixture["ownerFixture"]>>;
    const scopes = [
      "https://www.googleapis.com/auth/youtube.readonly",
      "https://www.googleapis.com/auth/yt-analytics.readonly",
    ];
    const keyring = { getKey: async () => new Uint8Array(32).fill(19) };
    beforeAll(async () => {
      if (!url) throw new Error("explicit Metrics allocation required");
      h = await openResearchFixture(url);
      boundary.db = h.db;
      const journal = JSON.parse(
        readFileSync(
          new URL("../../../../drizzle/meta/_journal.json", import.meta.url),
          "utf8",
        ),
      ) as { entries: Array<{ tag: string }> };
      const stage = readFileSync(
        new URL(
          "./staging/0030_performance_metrics_configuration.sql",
          import.meta.url,
        ),
        "utf8",
      );
      const registered = journal.entries.find((entry) =>
        entry.tag.startsWith("0030_"),
      );
      const [existing] =
        await h.client`SELECT count(*)::int AS count FROM pg_tables WHERE schemaname=${h.namespace} AND tablename IN ('performance_metrics_configurations','performance_metrics_configuration_receipts')`;
      if (registered) {
        if (
          existing.count !== 2 ||
          !readFileSync(
            new URL(
              `../../../../drizzle/${registered.tag}.sql`,
              import.meta.url,
            ),
            "utf8",
          ).includes(stage)
        )
          throw new Error("registered_performance_metrics_body_mismatch");
      } else {
        expect(journal.entries).toHaveLength(22);
        if (existing.count !== 0)
          throw new Error("unregistered_performance_metrics_already_present");
        await h.client.unsafe(stage);
      }
    }, 120000);
    afterAll(async () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      boundary.db = null;
      boundary.actor = null;
      if (h) await h.close();
    });
    beforeEach(async () => {
      owner = await h.ownerFixture();
      boundary.actor = owner.actor as Actor;
      vi.stubEnv("APP_ORIGIN", "https://slowlane.invalid");
      vi.stubEnv(
        "INTERNAL_JOB_TOKEN",
        "owned-metrics-internal-token-00000000000000",
      );
      vi.stubEnv(
        "INTERNAL_JOB_SCOPES",
        "performance.jobs.run,intelligence.jobs.run",
      );
      vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "metrics-v1");
      vi.stubEnv(
        "PUBLISHING_KEYRING_KEYS",
        JSON.stringify({
          "metrics-v1": Buffer.alloc(32, 19).toString("base64"),
        }),
      );
    });
    function req(
      path: string,
      method = "GET",
      body?: unknown,
      key = randomUUID(),
    ) {
      return new Request(
        `https://slowlane.invalid/api/workspaces/${owner.workspaceId}/performance/${path}`,
        {
          method,
          headers: {
            origin: "https://slowlane.invalid",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "idempotency-key": key,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
      );
    }
    const route = (id?: string) => ({
      params: Promise.resolve({
        workspaceId: owner.workspaceId,
        ...(id ? { id } : {}),
      }),
    });
    async function payload(response: Response) {
      const body = await response.json();
      expect(response.status, JSON.stringify(body)).toBeLessThan(300);
      return body.data;
    }
    async function account(actualScopes = scopes) {
      const accountId = randomUUID();
      const stored = await h.db.transaction((tx) =>
        createCredentialVault(keyring, {
          activeKeyId: "metrics-v1",
        }).withAuthorizedTransaction(
          tx,
          owner.owner.actor,
          owner.workspaceId,
          "owner",
          ({ vault }) =>
            vault.store(
              {
                provider: "youtube",
                purpose: "publishing",
                subjectRef: `private-${accountId}`,
              },
              {
                accessToken: "controlled-metrics-token",
                refreshToken: null,
                scopes: actualScopes,
                expiresAt: null,
              },
            ),
        ),
      );
      await h.client`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status,granted_scopes,credential_id) VALUES(${accountId},${owner.workspaceId},'youtube',${`UC${accountId.replaceAll("-", "").slice(0, 22)}`},'Controlled existing account','connected',${actualScopes},${stored.credentialRef})`;
      return { accountId, stored };
    }
    async function configured() {
      const a = await account();
      const result = await payload(
        await createSource(
          req("sources", "POST", {
            provider: "youtube",
            upstreamAccountId: a.accountId,
          }),
          route(),
        ),
      );
      return { ...a, ...result };
    }
    async function queued(sourceId: string, start = from, end = to) {
      return payload(
        await syncSource(
          req("sync", "POST", { sourceId, from: start, to: end }),
          route(),
        ),
      );
    }
    async function drain(id: string) {
      return payload(
        await jobs(
          new Request("https://slowlane.invalid/api/performance/jobs", {
            method: "POST",
            headers: {
              authorization: `Bearer ${process.env.INTERNAL_JOB_TOKEN}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ jobIds: [id] }),
          }),
        ),
      );
    }
    function providerFetch(after?: () => Promise<void>) {
      let calls = 0;
      boundary.http = async (input: RequestInfo | URL) => {
        const u = new URL(String(input));
        expect(u.hostname).toBe("youtubeanalytics.googleapis.com");
        calls++;
        await after?.();
        return Response.json({
          kind: "youtubeAnalytics#resultTable",
          columnHeaders: ["day", "views", "likes", "comments"].map((name) => ({
            name,
            dataType: name === "day" ? "STRING" : "INTEGER",
            columnType: name === "day" ? "DIMENSION" : "METRIC",
          })),
          rows: [
            ["2026-03-07", 5, 1, 0],
            ["2026-03-08", 6, 0, 1],
            ["2026-03-09", 7, 2, 0],
          ],
        });
      };
      return () => calls;
    }
    it("binds signed clicks to a published revision on the configured channel and attributes a refunded purchase", async ({
      onTestFinished,
    }) => {
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });
      const { sourceId, accountId } = await configured();
      const { workspaceId, actor } = owner;
      const namespace = randomUUID();
      const secret = Buffer.alloc(32, 37);
      const token = randomUUID();
      const now = Date.now() - 60_000;
      const at = (offset: number) => new Date(now + offset).toISOString();
      const q = h.client;
      await q`UPDATE performance_sources SET token_namespace_id=${namespace} WHERE workspace_id=${workspaceId} AND id=${sourceId}`;
      async function placement(
        channel: string,
        state: string,
        approved = true,
      ) {
        const id = randomUUID();
        await q`INSERT INTO publishing_placements(id,workspace_id,request_key,request_digest,state,created_by,approved_digest,created_at,updated_at)
          VALUES (${id},${workspaceId},${randomUUID()},repeat('a',64),${state},${actor.userId},repeat('b',64),${at(-605100000)},${at(-7 * 86400000)})`;
        await q`INSERT INTO publishing_placement_snapshots(
          workspace_id,placement_id,revision,creative_version_id,media_id,media_sha256,media_bytes,
          media_content_type,account_id,mode,caption,audience,disclosures,disclosure_policy_revision,
          source_revision,provider_options,scheduled_at,time_zone,chosen_offset,snapshot_digest,created_at)
          VALUES (${workspaceId},${id},1,${randomUUID()},${randomUUID()},repeat('c',64),10,'video/mp4',
            ${channel},'youtube_shorts','Controlled','public','[]'::jsonb,1,1,'{}'::jsonb,${at(-604900000)},'UTC','+00:00',repeat('b',64),${at(-605100000)})`;
        if (approved)
          await q`INSERT INTO publishing_reviews(workspace_id,placement_id,revision,reviewer_id,approved_digest,created_at)
        VALUES(${workspaceId},${id},1,${actor.userId},repeat('b',64),${at(-605000000)})`;
        return id;
      }
      const published = await placement(accountId, "published");
      const unrelated = await placement(
        (await account()).accountId,
        "published",
      );
      const scheduled = await placement(accountId, "scheduled");
      vi.stubEnv(
        "PERFORMANCE_SOURCE_IMPORT_GRANTS",
        JSON.stringify([
          {
            sourceId,
            workspaceId,
            initiatorUserId: actor.userId,
            tokenNamespaceId: namespace,
            enabled: true,
            operations: ["conversions", "adjustments", "touchpoints"],
            secret: secret.toString("hex"),
          },
        ]),
      );
      vi.stubEnv(
        "PERFORMANCE_LINKAGE_HMAC_KEY",
        "controlled-linkage-key".repeat(2),
      );
      function signed(
        path: string,
        items: unknown[],
        coverage?: unknown[],
        timestamp = String(Date.now()),
      ) {
        const pathname = `/api/workspaces/${workspaceId}/performance/${path}/import`;
        const nonce = randomUUID(),
          idempotencyKey = randomUUID();
        const body = JSON.stringify({ sourceId, items, coverage });
        const signature = signSourceImport(secret, {
          sourceId,
          method: "POST",
          pathname,
          timestamp,
          nonce,
          requestHash: createHash("sha256").update(body).digest("hex"),
          idempotencyKey,
        });
        return new Request(`https://slowlane.invalid${pathname}`, {
          method: "POST",
          body,
          headers: {
            authorization: `Bearer ${process.env.INTERNAL_JOB_TOKEN}`,
            "content-type": "application/json",
            "idempotency-key": idempotencyKey,
            "x-performance-source-id": sourceId,
            "x-performance-timestamp": timestamp,
            "x-performance-nonce": nonce,
            "x-performance-signature": signature,
          },
        });
      }
      const click = {
        sourceEventId: "click",
        revision: 1,
        clickedAt: at(-7 * 86400000),
        placementId: published,
        token,
      };
      const coverage = [
        {
          token,
          start: click.clickedAt,
          end: at(0),
          closedThrough: at(0),
          complete: true,
        },
      ];
      const sendClick = (r: Request) => importTouchpoints(r, route());
      const request = signed("touchpoints", [click], coverage);
      expect((await sendClick(request.clone())).status).toBe(403);
      await payload(
        await changeConsent(req("consent", "PUT", { enabled: true }), route()),
      );
      expect(
        (
          await sendClick(
            signed("touchpoints", [click], coverage, String(now - 300000)),
          )
        ).status,
      ).toBe(401);
      const unreviewed = await placement(accountId, "published", false);
      expect(
        (
          await sendClick(
            signed(
              "touchpoints",
              [{ ...click, clickedAt: at(-604900001) }],
              coverage,
            ),
          )
        ).status,
      ).toBe(404);
      // This click is after the scheduled time but just before the worker
      // observes a public result. Do not truncate that boundary to milliseconds.
      const delayed = await placement(accountId, "published");
      await q`UPDATE publishing_placements SET updated_at=updated_at + interval '1 microsecond' WHERE id=${delayed}`;
      for (const placementId of [
        delayed,
        scheduled,
        unrelated,
        unreviewed,
        randomUUID(),
      ]) {
        const batch = signed(
          "touchpoints",
          [click, { ...click, sourceEventId: "invalid", placementId }],
          coverage,
        );
        expect((await sendClick(batch)).status).toBe(404);
      }
      expect(
        await q`SELECT nonce FROM performance_source_import_nonces WHERE workspace_id=${workspaceId}`,
      ).toHaveLength(0);
      const receipt = await payload(await sendClick(request.clone()));
      expect(receipt).toEqual({ accepted: 1, coverageSegments: 1 });
      expect(await payload(await sendClick(request.clone()))).toEqual(receipt);
      await payload(
        await importConversions(
          signed("conversions", [
            {
              sourceEventId: "order",
              revision: 1,
              type: "purchase",
              amountMinor: "350",
              currency: "USD",
              occurredAt: at(0),
              token,
            },
          ]),
          route(),
        ),
      );
      const refund = signed("conversions/adjustments", [
        {
          sourceEventId: "refund",
          conversionSourceEventId: "order",
          revision: 1,
          amountMinor: "-50",
          currency: "USD",
          reason: "refund",
        },
      ]);
      const adjusted = await payload(
        await importAdjustments(refund.clone(), route()),
      );
      expect(adjusted.accepted).toBe(1);
      expect(await payload(await importAdjustments(refund, route()))).toEqual(
        adjusted,
      );
      const [job] =
        await q`SELECT id FROM performance_attribution_jobs WHERE workspace_id=${workspaceId} AND source_id=${sourceId}`;
      const result = await runPerformanceJobsCli();
      expect(result.outcomes).toContainEqual({
        runId: job.id,
        status: "attributed",
      });
      expect(
        await q`SELECT t.placement_id FROM performance_attribution_heads h
        JOIN performance_attribution_results r ON r.id=h.result_id AND r.workspace_id=h.workspace_id
        JOIN performance_touchpoints t ON t.id=r.touchpoint_id AND t.workspace_id=r.workspace_id
        WHERE h.workspace_id=${workspaceId} AND h.source_id=${sourceId}`,
      ).toEqual([{ placement_id: published }]);
      const orders = await payload(
        await listConversions(
          req(`conversions?from=${at(-1)}&to=${at(1)}`),
          route(),
        ),
      );
      expect(orders).toMatchObject([
        {
          source_event_id: "order",
          adjustment_minor: "-50",
          net_amount_minor: "300",
          attribution_state: "attributed",
        },
      ]);
      // A late click invalidates prior coverage, even after the worker runs.
      const later = { ...click, sourceEventId: "later", clickedAt: at(-1) };
      await payload(await sendClick(signed("touchpoints", [later], [])));
      expect(
        await payload(
          await listConversions(
            req(`conversions?from=${at(-1)}&to=${at(1)}`),
            route(),
          ),
        ),
      ).toMatchObject([{ attribution_state: "unknown_history" }]);
      expect((await runPerformanceJobsCli()).outcomes).toContainEqual({
        runId: job.id,
        status: "unknown_history",
      });
      // New coverage from the source is required to close the window again.
      await payload(await sendClick(signed("touchpoints", [], coverage)));
      expect((await runPerformanceJobsCli()).outcomes).toContainEqual({
        runId: job.id,
        status: "attributed",
      });
      expect(
        await q`SELECT t.source_event_id FROM performance_attribution_heads h
        JOIN performance_attribution_results r ON r.id=h.result_id AND r.workspace_id=h.workspace_id
        JOIN performance_touchpoints t ON t.id=r.touchpoint_id AND t.workspace_id=r.workspace_id
        WHERE h.workspace_id=${workspaceId} AND h.source_id=${sourceId}`,
      ).toEqual([{ source_event_id: "later" }]);
      await q`UPDATE publishing_placements SET current_revision=2 WHERE id=${published}`;
      expect((await sendClick(request.clone())).status).toBe(404);
      await q`UPDATE publishing_placements SET current_revision=1 WHERE id=${published}`;
      await q`UPDATE publishing_accounts SET revision=revision+1 WHERE id=${accountId}`;
      expect((await sendClick(request.clone())).status).toBe(404);
      expect(
        (await sendClick(signed("touchpoints", [], coverage))).status,
      ).toBe(404);
      await payload(
        await changeConsent(req("consent", "PUT", { enabled: false }), route()),
      );
      await runPerformanceJobsCli();
      expect(
        await q`SELECT id FROM performance_touchpoints WHERE workspace_id=${workspaceId}`,
      ).toHaveLength(0);
      expect(
        await q`SELECT id FROM performance_attribution_results WHERE workspace_id=${workspaceId} AND (state<>'disabled' OR touchpoint_id IS NOT NULL)`,
      ).toHaveLength(0);
    });
    it("actual source→queue→default fetch→configured revisions/coverage across Pacific DST", async () => {
      const x = await configured(),
        run = await queued(x.sourceId),
        calls = providerFetch();
      const result = await drain(run.id);
      expect(result.outcomes).toContainEqual(
        expect.objectContaining({ runId: run.id, status: "succeeded" }),
      );
      expect(calls()).toBe(1);
      const rows =
        await h.client`SELECT configuration_revision,sync_run_id,interval_start,interval_end FROM performance_metric_revisions WHERE workspace_id=${owner.workspaceId}`;
      expect(rows).toHaveLength(9);
      expect(
        rows.every(
          (r) =>
            Number(r.configuration_revision) === 1 && r.sync_run_id === run.id,
        ),
      ).toBe(true);
      expect(
        rows.some(
          (r) =>
            new Date(r.interval_end).getTime() -
              new Date(r.interval_start).getTime() ===
            23 * 3600000,
        ),
      ).toBe(true);
      const [coverage] =
        await h.client`SELECT count(*)::int AS n FROM performance_coverage_segments WHERE workspace_id=${owner.workspaceId} AND configuration_revision=1 AND sync_run_id=${run.id}`;
      expect(coverage.n).toBe(9);
    });
    it("recovers the selected sync source and exact range after a lost queue reply", async () => {
      const { sourceId } = await configured();
      const key = randomUUID();
      const enqueue = (start = from) =>
        syncSource(
          req("sync", "POST", { sourceId, from: start, to }, key),
          route(),
        );
      const [created, replayed] = await Promise.all([
        enqueue().then(payload),
        enqueue().then(payload),
      ]);
      expect(replayed).toEqual(created);
      expect((await enqueue("2026-03-08T08:00:00.000Z")).status).toBe(409);
      const read = () => readSync(req(`sync/${created.id}`), route(created.id));
      const response = await read();
      const run = await payload(response);
      expect(run).toMatchObject({
        id: created.id,
        source_id: sourceId,
        status: "queued",
        range_start: from,
        range_end: to,
      });
      expect(Object.keys(run).sort()).toEqual([
        "attempt",
        "id",
        "next_attempt_at",
        "range_end",
        "range_start",
        "sanitized_error",
        "source_id",
        "status",
      ]);
      expect(response.headers.get("cache-control")).toContain("no-store");
      const calls = providerFetch();
      await drain(created.id);
      expect(await payload(await read())).toMatchObject({
        id: created.id,
        source_id: sourceId,
        status: "succeeded",
        range_start: from,
        range_end: to,
      });
      expect(await payload(await enqueue())).toEqual(created);
      const rows =
        await h.client`SELECT id FROM performance_sync_runs WHERE workspace_id=${owner.workspaceId}`;
      expect([...rows]).toEqual([{ id: created.id }]);
      expect(calls()).toBe(1);
      const other = await h.ownerFixture();
      boundary.actor = other.actor as Actor;
      expect((await read()).status).toBe(404);
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${owner.workspaceId},${other.actor.userId})`;
      expect(await payload(await read())).toMatchObject({
        source_id: sourceId,
        id: created.id,
      });
      await h.client`DELETE FROM identity_memberships WHERE workspace_id=${owner.workspaceId} AND user_id=${other.actor.userId}`;
      expect((await read()).status).toBe(404);
      owner = other;
      expect((await read()).status).toBe(404);
    });
    async function cohortLearning(tied: boolean) {
      owner = await h.ownerFixture({ includePlanning: true });
      boundary.actor = owner.actor as Actor;
      const source = await configured();
      const run = await queued(source.sourceId);
      const firstCohort = randomUUID();
      const secondCohort = randomUUID();
      const adapter = concreteProviderAdapters.find(
        (item) => item.platform === "youtube",
      );
      if (!adapter) throw new Error("YouTube adapter unavailable");
      // Cohort observations stand in for output from an external normalized
      // provider. The configured source, sync lease, metric/coverage writes,
      // learning, decision and Planning draft use their real owning paths.
      const fetchPage = vi
        .spyOn(adapter, "fetchPage")
        .mockImplementation(async ({ generation }) => {
          const observation = (
            dimensions: Record<string, string>,
            metric: ProviderObservation["metric"],
            value: number,
          ): ProviderObservation => {
            const normalized = {
              logicalKey: `${metric}:${dimensions.campaignId ?? "channel"}:${from}`,
              metric,
              definitionVersion: `${metric}-controlled-cohort-v1`,
              intervalStart: from,
              intervalEnd: to,
              kind: "interval" as const,
              value: String(value),
              amountMinor: null,
              currency: null,
              dimensions,
            };
            return {
              ...normalized,
              revisionKey: String(generation),
              revisionOrder: generation,
              payloadHash: createHash("sha256")
                .update(JSON.stringify(normalized))
                .digest("hex"),
              providerAsOf: new Date().toISOString(),
            };
          };
          const observations = [
            observation(
              { campaignId: firstCohort },
              "impressions",
              tied ? 5000 : 2000,
            ),
            observation({ campaignId: firstCohort }, "likes", 90),
            observation({ campaignId: firstCohort }, "comments", 10),
            observation({ campaignId: secondCohort }, "impressions", 2000),
            observation({ campaignId: secondCohort }, "likes", 35),
            observation({ campaignId: secondCohort }, "comments", 5),
            observation({}, "views", 1350),
            observation({}, "likes", 125),
            observation({}, "comments", 15),
          ];
          return {
            observations,
            coverage: observations.map(
              ({ metric, definitionVersion, dimensions }) => ({
                metric,
                definitionVersion,
                dimensions,
                start: from,
                end: to,
                complete: true,
                baselineAvailable: true,
              }),
            ),
            cursor: null,
            rangeComplete: true,
            completeThrough: to,
          };
        });
      try {
        await drain(run.id);
        expect(fetchPage).toHaveBeenCalledTimes(1);
      } finally {
        fetchPage.mockRestore();
      }

      const learning = await payload(
        await calculateLearning(
          req("learnings", "POST", {
            from,
            to,
            platform: "youtube",
            dimension: "campaignId",
          }),
          route(),
        ),
      );
      return { learning, firstCohort };
    }

    it("keeps equal leading rates insufficient without a decision, Planning draft or capacity use", async () => {
      const { learning } = await cohortLearning(true);
      expect(learning).toMatchObject({
        status: "insufficient",
        evidence: { winner: null },
        numerator: null,
        denominator: null,
      });
      const denied = await proposeDecision(
        req("decisions", "POST", { learningId: learning.id }),
        route(),
      );
      expect(denied.status).toBe(404);
      const [state] = await h.client`
        SELECT
          (SELECT count(*)::int FROM performance_decisions WHERE workspace_id=${owner.workspaceId}) AS decisions,
          (SELECT count(*)::int FROM performance_handoff_outbox WHERE workspace_id=${owner.workspaceId}) AS outbox,
          (SELECT count(*)::int FROM planning_recommendation_receipts WHERE workspace_id=${owner.workspaceId}) AS receipts,
          (SELECT count(*)::int FROM planning_campaigns WHERE workspace_id=${owner.workspaceId}) AS campaigns,
          (SELECT coalesce(sum(used+held),0)::text FROM billing_pilot_usage WHERE workspace_id=${owner.workspaceId} AND meter='planning.campaigns') AS capacity
      `;
      expect(state).toEqual({
        decisions: 0,
        outbox: 0,
        receipts: 0,
        campaigns: 0,
        capacity: "0",
      });
    });

    it("opens and reloads one Planning draft after concurrent acceptance of a learning", async () => {
      const { learning, firstCohort } = await cohortLearning(false);
      expect(learning).toMatchObject({
        status: "ready",
        evidence: { winner: firstCohort },
        numerator: "100",
        denominator: "2000",
      });
      const decision = await payload(
        await proposeDecision(
          req("decisions", "POST", { learningId: learning.id }),
          route(),
        ),
      );
      expect(decision.state).toBe("proposed");
      const path = `decisions/${decision.id}`;
      const command = { expectedVersion: decision.version, state: "accepted" };
      const accept = () =>
        acceptDecision(req(path, "PATCH", command), route(decision.id));
      const attempts = await Promise.all([accept(), accept()]);
      expect(attempts.map((response) => response.status).sort()).toEqual([
        200, 409,
      ]);
      const accepted = await payload(
        attempts[0].ok ? attempts[0] : attempts[1],
      );
      const receipts = await h.client`
        SELECT r.id,r.campaign_id,o.evidence_hash
        FROM planning_recommendation_receipts r
        JOIN performance_handoff_outbox o
          ON o.workspace_id=r.workspace_id AND o.acknowledgment_id=r.id::text
        WHERE r.workspace_id=${owner.workspaceId} AND r.request_key=${decision.id}
      `;
      expect(receipts).toHaveLength(1);
      const receipt = receipts[0];
      expect(receipt.campaign_id).not.toBe(receipt.id);
      expect(receipt.evidence_hash).toBe(learning.evidence_hash);
      expect(accepted).toMatchObject({
        state: "handed_off",
        planningCampaignId: receipt.campaign_id,
      });

      const reloaded = await payload(
        await listDecisions(req("decisions", "GET"), route()),
      );
      expect(reloaded).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: decision.id,
            state: "handed_off",
            planningCampaignId: receipt.campaign_id,
          }),
        ]),
      );
      const campaignUrl = `https://slowlane.invalid/api/planning/campaigns/${receipt.campaign_id}?workspaceId=${owner.workspaceId}`;
      const campaign = await payload(
        await readPlanning(new Request(campaignUrl)),
      );
      expect(campaign).toMatchObject({
        id: receipt.campaign_id,
        state: "draft",
        objectiveText: expect.stringContaining(firstCohort),
      });
      expect(
        await payload(await readPlanning(new Request(campaignUrl))),
      ).toEqual(campaign);

      const repeated = await accept();
      expect(repeated.status).toBe(409);
      const [counts] = await h.client`
        SELECT
          (SELECT count(*)::int FROM planning_recommendation_receipts WHERE workspace_id=${owner.workspaceId}) AS receipts,
          (SELECT count(*)::int FROM planning_campaigns WHERE workspace_id=${owner.workspaceId}) AS campaigns
      `;
      expect(counts).toMatchObject({ receipts: 1, campaigns: 1 });
      expect(
        await h.client`
        SELECT used::text,held::text FROM billing_pilot_usage
        WHERE workspace_id=${owner.workspaceId} AND meter='planning.campaigns'
      `,
      ).toEqual([{ used: "1", held: "0" }]);

      const foreign = await h.ownerFixture();
      boundary.actor = foreign.actor as Actor;
      expect(
        (await listDecisions(req("decisions", "GET"), route())).status,
      ).toBe(404);
      expect((await readPlanning(new Request(campaignUrl))).status).toBe(404);
    }, 120000);

    async function expectExpiryWhileSaving(
      expiry: "learning" | "coverage",
      handoff: () => Promise<Response>,
    ) {
      // Age only one input, so each expiry check is exercised independently.
      if (expiry === "coverage")
        await h.client`UPDATE performance_coverage_segments
          SET verified_at=clock_timestamp()-interval '23 hours'
          WHERE workspace_id=${owner.workspaceId} AND metric='impressions'`;
      else
        await h.client`UPDATE performance_learnings
          SET computed_at=clock_timestamp()-interval '23 hours'
          WHERE workspace_id=${owner.workspaceId}`;
      const now = Date.now();
      const clock = vi.spyOn(Date, "now");
      const original = performancePlanningHandoff.acceptRecommendation;
      const adapter = vi
        .spyOn(performancePlanningHandoff, "acceptRecommendation")
        .mockImplementationOnce(async (input) => {
          const created = await original(input);
          clock.mockReturnValue(now + 2 * 60 * 60 * 1000);
          return created;
        });
      try {
        expect((await handoff()).status).toBe(409);
        expect(adapter).toHaveBeenCalledOnce();
        expect(adapter).toHaveResolvedWith({
          acknowledgmentId: expect.any(String),
          replayed: false,
        });
      } finally {
        adapter.mockRestore();
        clock.mockRestore();
      }
    }

    it.each(["learning", "coverage"] as const)(
      "rolls back initial acceptance if %s expires while Planning saves the draft",
      async (expiry) => {
        const { learning } = await cohortLearning(false);
        const decision = await payload(
          await proposeDecision(
            req("decisions", "POST", { learningId: learning.id }),
            route(),
          ),
        );
        await expectExpiryWhileSaving(expiry, () =>
          acceptDecision(
            req(`decisions/${decision.id}`, "PATCH", {
              expectedVersion: decision.version,
              state: "accepted",
            }),
            route(decision.id),
          ),
        );
        expect(
          await payload(await listDecisions(req("decisions"), route())),
        ).toEqual([
          expect.objectContaining({
            id: decision.id,
            state: "proposed",
            version: decision.version,
            planningCampaignId: null,
          }),
        ]);
        const [effects] = await h.client`
          SELECT
            (SELECT count(*)::int FROM performance_handoff_outbox WHERE workspace_id=${owner.workspaceId}) AS outbox,
            (SELECT count(*)::int FROM planning_recommendation_receipts WHERE workspace_id=${owner.workspaceId}) AS receipts,
            (SELECT count(*)::int FROM planning_campaigns WHERE workspace_id=${owner.workspaceId}) AS campaigns,
            (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${owner.workspaceId}
              AND action IN ('planning.campaign.created', 'performance.decision.transitioned')) AS audits,
            used::text, held::text
          FROM billing_pilot_usage WHERE workspace_id=${owner.workspaceId} AND meter='planning.campaigns'
        `;
        expect(effects).toEqual({
          outbox: 0,
          receipts: 0,
          campaigns: 0,
          audits: 0,
          used: "0",
          held: "0",
        });
      },
      120_000,
    );

    // Only the pending persistence boundary is controlled. Current acceptance
    // itself creates the draft and acknowledgement atomically (covered above).
    async function pendingDecision() {
      const { learning, firstCohort } = await cohortLearning(false);
      const decision = await payload(
        await proposeDecision(
          req("decisions", "POST", { learningId: learning.id }),
          route(),
        ),
      );
      const objectiveText = `Review whether ${firstCohort} merits a test on youtube, based on observed campaignId performance. This is directional evidence, not causal proof.`;
      const draft = {
        recommendationId: decision.id,
        sourceVersion: learning.evidence_hash,
        draft: { objectiveText },
      };
      await h.client.begin(async (tx) => {
        await tx`UPDATE performance_decisions SET state='accepted',version=version+1 WHERE workspace_id=${owner.workspaceId} AND id=${decision.id}`;
        await tx`INSERT INTO performance_handoff_outbox(workspace_id,decision_id,request_key,payload,evidence_hash,authorization_version,status)
          SELECT w.id,${decision.id},${decision.id},${JSON.stringify(draft)}::text::jsonb,${learning.evidence_hash},w.version,'queued'
          FROM identity_workspaces w WHERE w.id=${owner.workspaceId}`;
      });
      const read = async () => {
        const rows = await payload(
          await listDecisions(req("decisions", "GET"), route()),
        );
        return rows.find((row: { id: string }) => row.id === decision.id);
      };
      const resume = (review: string, expectedVersion = 2) =>
        acceptDecision(
          req(`decisions/${decision.id}`, "PATCH", {
            state: "resume",
            expectedVersion,
            review,
          }),
          route(decision.id),
        );
      const effects = async () => {
        const [counts] = await h.client`
          SELECT
            (SELECT count(*)::int FROM planning_recommendation_receipts WHERE workspace_id=${owner.workspaceId}) AS receipts,
            (SELECT count(*)::int FROM planning_campaigns WHERE workspace_id=${owner.workspaceId}) AS campaigns,
            (SELECT used::text FROM billing_pilot_usage WHERE workspace_id=${owner.workspaceId} AND meter='planning.campaigns') AS used
        `;
        return counts;
      };
      return {
        learning,
        decision,
        objectiveText,
        read,
        resume,
        effects,
        draft,
      };
    }
    it("recovers a reviewed pending recommendation once, including after a lost acknowledgement", async () => {
      const { read, resume, objectiveText, decision, effects } =
        await pendingDecision();
      const listed = await read();
      expect(listed).toMatchObject({
        state: "accepted",
        version: 2,
        handoff_status: "queued",
        planningCampaignId: null,
        handoffRecovery: {
          objectiveText,
          review: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      });
      for (const key of [
        "payload",
        "request_key",
        "actor_id",
        "outbox_id",
        "authorization_version",
        "lease_until",
      ])
        expect(listed).not.toHaveProperty(key);
      const { review } = listed.handoffRecovery;
      expect((await resume("0".repeat(64))).status).toBe(409);
      expect((await resume(review, 1)).status).toBe(409);
      expect(await effects()).toMatchObject({
        receipts: 0,
        campaigns: 0,
        used: "0",
      });
      const foreign = await h.ownerFixture();
      boundary.actor = foreign.actor as Actor;
      expect((await resume(review)).status).toBe(404);
      boundary.actor = owner.actor as Actor;
      const attempts = await Promise.all([resume(review), resume(review)]);
      expect(attempts.map((value) => value.status).sort()).toEqual([200, 409]);
      const delivered = await read();
      expect(delivered).toMatchObject({
        state: "handed_off",
        version: 3,
        handoff_status: "acknowledged",
        planningCampaignId: expect.any(String),
      });
      expect(delivered.handoffRecovery).toBeFalsy();
      expect(await effects()).toMatchObject({
        receipts: 1,
        campaigns: 1,
        used: "1",
      });
      expect((await resume(review)).status).toBe(409);
      // Keep the actual Planning receipt, campaign and capacity journal.
      // Recreate only the legacy interrupted handoff to exercise exact replay.
      await h.client.begin(async (tx) => {
        await tx`UPDATE performance_decisions SET state='accepted',version=4 WHERE workspace_id=${owner.workspaceId} AND id=${decision.id}`;
        await tx`UPDATE performance_handoff_outbox SET status='running',attempts=2,lease_until=clock_timestamp()-interval '1 second',acknowledgment_id=NULL WHERE workspace_id=${owner.workspaceId} AND decision_id=${decision.id}`;
      });
      const expired = await read();
      expect(expired.handoffRecovery.review).not.toBe(review);
      const replay = await payload(
        await resume(expired.handoffRecovery.review, 4),
      );
      expect(replay).toMatchObject({
        replayed: true,
        planningCampaignId: delivered.planningCampaignId,
      });
      expect(
        await h.client`
        SELECT actor_user_id,metadata FROM identity_audit_events
        WHERE workspace_id=${owner.workspaceId} AND action='performance.decision.resumed' AND target_id=${decision.id}
        ORDER BY (metadata->>'replayed')::boolean
      `,
      ).toEqual([
        { actor_user_id: owner.actor.userId, metadata: { replayed: false } },
        { actor_user_id: owner.actor.userId, metadata: { replayed: true } },
      ]);
      expect(await effects()).toMatchObject({
        receipts: 1,
        campaigns: 1,
        used: "1",
      });
    }, 120_000);
    it("reconciles only an existing exact Planning receipt after worker interruption", async () => {
      const { decision, read, resume, effects } = await pendingDecision();
      const { workspaceId } = owner;
      const run = () => runPerformanceJobsCli();
      const runId = `handoff:${decision.id}`;
      const journal = () =>
        h.client`SELECT status, acknowledgment_id,attempts FROM performance_handoff_outbox WHERE workspace_id=${workspaceId} AND decision_id=${decision.id}`;
      const original = (await read()).handoffRecovery.review;
      await run();
      expect(await effects()).toEqual({ receipts: 0, campaigns: 0, used: "0" });
      expect((await read()).handoffRecovery.review).toBe(original);
      const delivered = await payload(await resume(original));
      const [receipt] = await journal();
      expect(receipt.acknowledgment_id).toEqual(expect.any(String));
      await h.client.begin(async (tx) => {
        await tx`UPDATE performance_decisions SET state='accepted',version=4 WHERE workspace_id=${workspaceId} AND id=${decision.id}`;
        await tx`UPDATE performance_handoff_outbox SET status='running',attempts=1,lease_until=clock_timestamp()+interval '1 hour',acknowledgment_id=NULL WHERE workspace_id=${workspaceId} AND decision_id=${decision.id}`;
      });
      const pending = [
        { status: "running", attempts: 1, acknowledgment_id: null },
      ];
      await run();
      expect(await journal()).toEqual(pending);
      await h.client`UPDATE performance_handoff_outbox SET lease_until=clock_timestamp()-interval '1 second',payload=payload||'{"extra":true}'::jsonb WHERE workspace_id=${workspaceId}`;
      await run();
      expect(await journal()).toEqual(pending);
      await h.client`UPDATE performance_handoff_outbox SET payload=payload-'extra' WHERE workspace_id=${workspaceId}`;
      const staleReview = (await read()).handoffRecovery.review;
      // Suppress the second update to prove the first write rolls back.
      await h.client`CREATE FUNCTION skip_handoff_write() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RETURN NULL; END $$`;
      await h.client`CREATE TRIGGER skip_handoff_write BEFORE UPDATE ON performance_decisions
        FOR EACH ROW EXECUTE FUNCTION skip_handoff_write()`;
      try {
        expect((await run()).outcomes).toContainEqual({
          runId,
          status: "failed",
          error: "handoff_repair_incomplete",
        });
        expect(await journal()).toEqual(pending);
      } finally {
        await h.client`DROP TRIGGER skip_handoff_write ON performance_decisions`;
        await h.client`DROP FUNCTION skip_handoff_write()`;
      }
      const workers = await Promise.all([run(), run()]);
      expect(
        workers
          .flatMap((x) => x.outcomes)
          .filter((x) => x.runId === runId && x.status === "acknowledged"),
      ).toHaveLength(1);
      expect(await journal()).toEqual([{ ...receipt, attempts: 1 }]);
      expect((await resume(staleReview, 4)).status).toBe(409);
      expect(await read()).toMatchObject({
        state: "handed_off",
        version: 5,
        planningCampaignId: delivered.planningCampaignId,
      });
      await run();
      expect(await effects()).toEqual({ receipts: 1, campaigns: 1, used: "1" });
      expect(
        await h.client`SELECT actor_kind,actor_user_id FROM identity_audit_events WHERE workspace_id=${workspaceId} AND target_id=${decision.id} AND action='performance.decision.reconciled'`,
      ).toEqual([{ actor_kind: "system", actor_user_id: null }]);
    }, 120000);

    it.each([
      "revoked",
      "owner",
      "hash",
      "authorization",
      "competitor",
    ] as const)(
      "leaves the acknowledgment pending when the %s check fails",
      async (reason) => {
        const { decision, read, resume, effects } = await pendingDecision();
        const { workspaceId } = owner;
        await payload(await resume((await read()).handoffRecovery.review));
        const q = h.client;
        await q`UPDATE performance_decisions SET state='accepted',version=4 WHERE workspace_id=${workspaceId} AND id=${decision.id}`;
        await q`UPDATE performance_handoff_outbox SET status='queued',acknowledgment_id=NULL WHERE workspace_id=${workspaceId} AND decision_id=${decision.id}`;
        if (reason === "revoked")
          await q`UPDATE billing_pilot_grants SET state='revoked',revoked_at=clock_timestamp() WHERE workspace_id=${workspaceId}`;
        if (reason === "owner") {
          const next = await h.ownerFixture();
          await q`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${next.actor.userId})`;
          await q`UPDATE identity_workspaces SET owner_user_id=${next.actor.userId} WHERE id=${workspaceId}`;
        }
        if (reason === "authorization")
          await q`UPDATE identity_workspaces SET version=version+1 WHERE id=${workspaceId}`;
        if (reason === "hash")
          await q`UPDATE planning_recommendation_receipts SET input_hash=repeat('e',64) WHERE workspace_id=${workspaceId}`;
        if (reason === "competitor")
          await q`INSERT INTO planning_recommendation_receipts(workspace_id,request_key,input_hash,recommendation_id,source_version,campaign_id)
            SELECT workspace_id,gen_random_uuid(),input_hash,recommendation_id,source_version,campaign_id FROM planning_recommendation_receipts WHERE workspace_id=${workspaceId}`;
        const before = await effects();
        await runPerformanceJobsCli();
        expect(
          await q`SELECT d.state,d.version,o.status,o.acknowledgment_id FROM performance_decisions d
          JOIN performance_handoff_outbox o ON o.workspace_id=d.workspace_id AND o.decision_id=d.id
          WHERE d.workspace_id=${workspaceId} AND d.id=${decision.id}`,
        ).toEqual([
          {
            state: "accepted",
            version: 4,
            status: "queued",
            acknowledgment_id: null,
          },
        ]);
        expect(await effects()).toEqual(before);
      },
      120000,
    );

    it("restores the historical link after a correction without reusing stale evidence", async () => {
      const { decision, read, resume, effects } = await pendingDecision();
      const { workspaceId } = owner;
      const delivered = await payload(
        await resume((await read()).handoffRecovery.review),
      );
      await h.client.begin(async (tx) => {
        await tx`UPDATE performance_decisions SET state='accepted',version=4 WHERE workspace_id=${workspaceId} AND id=${decision.id}`;
        await tx`UPDATE performance_handoff_outbox SET status='queued',acknowledgment_id=NULL WHERE workspace_id=${workspaceId} AND decision_id=${decision.id}`;
        // The correction changes freshness, preserving the original evidence
        // hash, recommendation command and already committed Planning receipt.
        await tx`UPDATE performance_learnings SET status='stale',evidence_epoch=evidence_epoch+1 WHERE workspace_id=${workspaceId}`;
      });
      expect((await read()).handoffRecovery).toBeFalsy();
      await runPerformanceJobsCli();
      expect(await read()).toMatchObject({
        state: "handed_off",
        learning_status: "stale",
        planningCampaignId: delivered.planningCampaignId,
      });
      expect(await effects()).toEqual({ receipts: 1, campaigns: 1, used: "1" });
    }, 120000);

    it("guards the pending handoff against lease, command, version and evidence changes", async () => {
      const { read, resume, decision, learning, effects, draft } =
        await pendingDecision();
      const { review } = (await read()).handoffRecovery;
      await h.client`UPDATE performance_handoff_outbox SET status='running',attempts=1,lease_until=clock_timestamp()+interval '5 minutes' WHERE decision_id=${decision.id}`;
      expect((await read()).handoffRecovery).toBeFalsy();
      expect((await resume(review)).status).toBe(409);
      await h.client`UPDATE performance_handoff_outbox SET lease_until=clock_timestamp()-interval '1 second' WHERE decision_id=${decision.id}`;
      const afterLease = (await read()).handoffRecovery.review;
      expect(afterLease).not.toBe(review);
      expect((await resume(review)).status).toBe(409);
      await h.client`UPDATE performance_handoff_outbox SET payload=payload || '{"extra":true}'::jsonb WHERE decision_id=${decision.id}`;
      expect((await read()).handoffRecovery).toBeFalsy();
      expect((await resume(afterLease)).status).toBe(409);
      await h.client`UPDATE performance_handoff_outbox SET payload=${JSON.stringify(draft)}::text::jsonb,authorization_version=authorization_version+1 WHERE decision_id=${decision.id}`;
      expect((await read()).handoffRecovery).toBeFalsy();
      expect((await resume(afterLease)).status).toBe(409);
      await h.client`UPDATE performance_handoff_outbox SET authorization_version=authorization_version-1,request_key='performance:legacy:not-verified' WHERE decision_id=${decision.id}`;
      expect((await read()).handoffRecovery).toBeFalsy();
      expect((await resume(afterLease)).status).toBe(409);
      await h.client`UPDATE performance_handoff_outbox SET request_key=${decision.id} WHERE decision_id=${decision.id}`;
      const authorized = (await read()).handoffRecovery.review;
      await h.client`UPDATE performance_learnings SET computed_at=clock_timestamp()-interval '24 hours 1 second' WHERE id=${learning.id}`;
      expect((await read()).handoffRecovery).toBeFalsy();
      expect((await resume(authorized)).status).toBe(409);
      expect(await effects()).toMatchObject({
        receipts: 0,
        campaigns: 0,
        used: "0",
      });
    }, 120_000);

    it("refuses a second pending draft when a different request already has this recommendation", async () => {
      const { decision, read, resume, effects, draft } =
        await pendingDecision();
      const original = (await read()).handoffRecovery.review;
      const [workspace] =
        await h.client`SELECT version FROM identity_workspaces WHERE id=${owner.workspaceId}`;
      await withWorkspaceMutationInDb(
        h.db,
        owner.owner.actor,
        owner.workspaceId,
        "owner",
        (tx, context) =>
          acceptRecommendation(tx, context, {
            requestKey: randomUUID(),
            payload: draft,
            evidenceHash: draft.sourceVersion,
            authorizationVersion: Number(workspace.version),
          }),
      );
      expect((await resume(original)).status).toBe(409);
      expect((await read()).handoffRecovery).toBeFalsy();
      expect(await effects()).toMatchObject({
        receipts: 1,
        campaigns: 1,
        used: "1",
      });
      expect(decision.id).toBe(draft.recommendationId);
    }, 120_000);
    it("refuses a pending draft if the same key points to a different Planning command", async () => {
      const { decision, read, resume, effects, draft } =
        await pendingDecision();
      const original = (await read()).handoffRecovery.review;
      const [workspace] =
        await h.client`SELECT version FROM identity_workspaces WHERE id=${owner.workspaceId}`;
      await withWorkspaceMutationInDb(
        h.db,
        owner.owner.actor,
        owner.workspaceId,
        "owner",
        (tx, context) =>
          acceptRecommendation(tx, context, {
            requestKey: decision.id,
            payload: {
              ...draft,
              draft: {
                objectiveText:
                  "A separately reviewed objective for the same source.",
              },
            },
            evidenceHash: draft.sourceVersion,
            authorizationVersion: Number(workspace.version),
          }),
      );
      expect((await read()).handoffRecovery).toBeFalsy();
      expect((await resume(original)).status).toBe(409);
      expect(await effects()).toMatchObject({
        receipts: 1,
        campaigns: 1,
        used: "1",
      });
    }, 120_000);
    it("rechecks the Analytics grant before delivering a reviewed pending draft", async () => {
      const { read, resume, effects } = await pendingDecision();
      const review = (await read()).handoffRecovery.review;
      await h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=now() WHERE workspace_id=${owner.workspaceId}`;
      expect((await resume(review)).status).toBe(402);
      expect(await effects()).toMatchObject({
        receipts: 0,
        campaigns: 0,
        used: "0",
      });
    }, 120_000);
    it.each(["learning", "coverage"] as const)(
      "rolls back a pending draft if %s expires while Planning is saving",
      async (expiry) => {
        const { read, resume, effects } = await pendingDecision();
        const review = (await read()).handoffRecovery.review;
        await expectExpiryWhileSaving(expiry, () => resume(review));
        expect(await effects()).toMatchObject({
          receipts: 0,
          campaigns: 0,
          used: "0",
        });
        expect((await read()).handoffRecovery.review).toBe(review);
        expect((await resume(review)).status).toBe(200);
        expect(await effects()).toMatchObject({
          receipts: 1,
          campaigns: 1,
          used: "1",
        });
      },
      120_000,
    );
    it("requires fresh owner authority for a pending draft including the same workspace member", async () => {
      const { read, resume, effects } = await pendingDecision();
      const review = (await read()).handoffRecovery.review;
      const member = await h.ownerFixture();
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${owner.workspaceId},${member.actor.userId})`;
      boundary.actor = member.actor as Actor;
      expect((await read()).handoffRecovery).toBeFalsy();
      expect((await resume(review)).status).toBe(403);
      expect(await effects()).toMatchObject({
        receipts: 0,
        campaigns: 0,
        used: "0",
      });
    }, 120_000);

    it("same command replays original receipt after disable; changed key intent conflicts; no secrets", async () => {
      const a = await account(),
        key = randomUUID(),
        body = { provider: "youtube", upstreamAccountId: a.accountId };
      const first = await payload(
        await createSource(req("sources", "POST", body, key), route()),
      );
      const disabled = await payload(
        await configureSource(
          req(`sources/${first.sourceId}/configuration`, "PUT", {
            state: "disabled",
            expectedCurrentRevision: 1,
          }),
          route(first.sourceId),
        ),
      );
      expect(disabled.configurationRevision).toBe(2);
      expect(
        await payload(
          await createSource(req("sources", "POST", body, key), route()),
        ),
      ).toEqual(first);
      expect(
        (
          await createSource(
            req(
              "sources",
              "POST",
              { ...body, upstreamAccountId: randomUUID() },
              key,
            ),
            route(),
          )
        ).status,
      ).toBe(409);
      const records =
        await h.client`SELECT to_jsonb(c)::text AS value FROM performance_metrics_configurations c WHERE workspace_id=${owner.workspaceId}`;
      expect(JSON.stringify(records)).not.toMatch(
        /controlled-metrics-token|private-|refreshToken|credentialRef/,
      );
    });
    it("disable needs actual owner but no keys, policy or Analytics grant; legacy disable advances CAS", async () => {
      const x = await configured();
      vi.stubEnv("PUBLISHING_KEYRING_KEYS", "");
      await h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=now() WHERE workspace_id=${owner.workspaceId}`;
      expect(
        (
          await configureSource(
            req("configuration", "PUT", {
              state: "disabled",
              expectedCurrentRevision: 1,
            }),
            route(x.sourceId),
          )
        ).status,
      ).toBe(200);
      const legacy = randomUUID();
      await h.client`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state) VALUES(${legacy},${owner.workspaceId},${legacy},'youtube','active')`;
      await payload(
        await configureSource(
          req("configuration", "PUT", {
            state: "disabled",
            expectedCurrentRevision: 0,
          }),
          route(legacy),
        ),
      );
      expect(
        (
          await configureSource(
            req("configuration", "PUT", {
              state: "disabled",
              expectedCurrentRevision: 0,
            }),
            route(legacy),
          )
        ).status,
      ).toBe(409);
      const [row] =
        await h.client`SELECT metrics_configuration_version,current_metrics_configuration_revision FROM performance_sources WHERE id=${legacy}`;
      expect(Number(row.metrics_configuration_version)).toBe(1);
      expect(row.current_metrics_configuration_revision).toBeNull();
    });
    it("configuration change after GET discards page and retires heads without history resurrection", async () => {
      const x = await configured(),
        run = await queued(x.sourceId);
      let changed = false;
      const calls = providerFetch(async () => {
        if (changed) return;
        changed = true;
        await payload(
          await configureSource(
            req("configuration", "PUT", {
              state: "disabled",
              expectedCurrentRevision: 1,
            }),
            route(x.sourceId),
          ),
        );
      });
      await drain(run.id);
      expect(calls()).toBe(1);
      const [r] =
        await h.client`SELECT count(*)::int AS n FROM performance_metric_revisions WHERE workspace_id=${owner.workspaceId}`;
      expect(r.n).toBe(0);
    });
    it("missing actual grants cannot configure; account id equality and legacy source never grant default credentials", async () => {
      const a = await account([
        "https://www.googleapis.com/auth/youtube.readonly",
      ]);
      expect(
        (
          await createSource(
            req("sources", "POST", {
              provider: "youtube",
              upstreamAccountId: a.accountId,
            }),
            route(),
          )
        ).status,
      ).toBe(503);
      await h.client`INSERT INTO performance_sources(id,workspace_id,source_key,provider,upstream_account_id,state) VALUES(${a.accountId},${owner.workspaceId},${a.accountId},'youtube',${a.accountId},'active')`;
      const calls = providerFetch();
      expect(
        (
          await syncSource(
            req("sync", "POST", { sourceId: a.accountId, from, to }),
            route(),
          )
        ).status,
      ).toBe(503);
      expect(calls()).toBe(0);
    });
    it("foreign source/account and member writes denied; immutable configurations and cross-workspace pins rejected", async () => {
      const x = await configured(),
        other = await h.ownerFixture();
      boundary.actor = other.actor as Actor;
      expect(
        (
          await createSource(
            req("sources", "POST", {
              provider: "youtube",
              upstreamAccountId: x.accountId,
            }),
            route(),
          )
        ).status,
      ).toBe(404);
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${owner.workspaceId},${other.actor.userId})`;
      expect(
        (
          await configureSource(
            req("configuration", "PUT", {
              state: "disabled",
              expectedCurrentRevision: 1,
            }),
            route(x.sourceId),
          )
        ).status,
      ).toBe(403);
      expect((await listSources(req("sources"), route())).status).toBe(200);
      boundary.actor = owner.actor as Actor;
      await expect(
        h.client`UPDATE performance_metrics_configurations SET external_account_id='changed' WHERE workspace_id=${owner.workspaceId}`,
      ).rejects.toMatchObject({ code: "23514" });
      const run = await queued(x.sourceId);
      await expect(
        h.client`INSERT INTO performance_coverage_segments(workspace_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end,revision_epoch,verified_at,complete,configuration_revision,sync_run_id) VALUES(${owner.workspaceId},${x.sourceId},'views','v1',${"0".repeat(64)},now(),now()+interval '1 day',1,now(),true,2,${run.id})`,
      ).rejects.toMatchObject({ code: "23514" });
      expect((await listSources(req("sources"), route())).status).toBe(200);
    });
    it("actual200-row page plus empty terminal retains cumulative coverage without invented zero days", async () => {
      const x = await configured(),
        run = await queued(
          x.sourceId,
          "2026-01-01T08:00:00.000Z",
          "2026-07-20T07:00:00.000Z",
        );
      let calls = 0;
      boundary.http = async (input) => {
        const u = new URL(String(input));
        expect(u.hostname).toBe("youtubeanalytics.googleapis.com");
        calls++;
        const index = u.searchParams.get("startIndex");
        expect(["1", "201"]).toContain(index);
        return Response.json({
          kind: "youtubeAnalytics#resultTable",
          columnHeaders: ["day", "views", "likes", "comments"].map((name) => ({
            name,
            dataType: name === "day" ? "STRING" : "INTEGER",
            columnType: name === "day" ? "DIMENSION" : "METRIC",
          })),
          rows:
            index === "1"
              ? Array.from({ length: 200 }, (_, i) => [
                  new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
                  i,
                  0,
                  0,
                ])
              : [],
        });
      };
      const result = await drain(run.id);
      expect(result.outcomes).toContainEqual(
        expect.objectContaining({
          runId: run.id,
          status: "succeeded",
          pages: 2,
        }),
      );
      expect(calls).toBe(2);
      const [row] =
        await h.client`SELECT count(*)::int AS n FROM performance_metric_revisions WHERE workspace_id=${owner.workspaceId}`;
      expect(row.n).toBe(600);
    }, 30000);
    it("concurrent successor commands compare one actual current revision", async () => {
      const x = await configured();
      const results = await Promise.all(
        ["active", "disabled"].map((state) =>
          configureSource(
            req("configuration", "PUT", { state, expectedCurrentRevision: 1 }),
            route(x.sourceId),
          ),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const [row] =
        await h.client`SELECT count(*)::int AS n FROM performance_metrics_configurations WHERE workspace_id=${owner.workspaceId}`;
      expect(row.n).toBe(2);
    });
    it("real workspace lock cannot outlive the single100ms worker budget or start HTTP", async () => {
      const x = await configured(),
        run = await queued(x.sourceId),
        calls = providerFetch();
      let release!: () => void, locked!: () => void;
      const held = new Promise<void>((resolve) => {
          release = resolve;
        }),
        ready = new Promise<void>((resolve) => {
          locked = resolve;
        });
      const blocker = h.client.begin(async (tx) => {
        await tx`SELECT id FROM identity_workspaces WHERE id=${owner.workspaceId} FOR UPDATE`;
        locked();
        await held;
      });
      await ready;
      let finished = false;
      try {
        const work = runPerformanceJobsWithCapability({
          capability: serviceCapabilityForCli("performance.jobs.run"),
          authority: performanceJobAuthority,
          connections: defaultPerformanceConnections(),
          jobIds: [run.id],
          budgetMillis: 100,
        }).then((value) => {
          finished = true;
          return value;
        });
        await Promise.race([
          work,
          new Promise((resolve) => setTimeout(resolve, 700)),
        ]);
        expect(finished).toBe(true);
        expect(calls()).toBe(0);
        await work;
      } finally {
        release();
        await blocker;
      }
    });
    it("actual claim COMMIT acknowledgement after budget never dispatches and leaves truthful running fence", async () => {
      const x = await configured(),
        run = await queued(x.sourceId),
        calls = providerFetch();
      let delayed = false;
      const authority: typeof performanceJobAuthority = {
        ...performanceJobAuthority,
        async withWorkspace(capability, scope, execute, deadline) {
          const result = await performanceJobAuthority.withWorkspace(
            capability,
            scope,
            execute,
            deadline,
          );
          if (!delayed) {
            delayed = true;
            await new Promise((resolve) => setTimeout(resolve, 140));
          }
          return result;
        },
      };
      await runPerformanceJobsWithCapability({
        capability: serviceCapabilityForCli("performance.jobs.run"),
        authority,
        connections: defaultPerformanceConnections(),
        jobIds: [run.id],
        budgetMillis: 100,
      });
      expect(calls()).toBe(0);
      const [row] =
        await h.client`SELECT status,lease_fence FROM performance_sync_runs WHERE id=${run.id}`;
      expect(row.status).toBe("running");
      expect(Number(row.lease_fence)).toBe(1);
    });
    it("actual Analytics read never labels an omitted partial final reporting day complete", async () => {
      const x = await configured(),
        run = await queued(x.sourceId);
      providerFetch();
      await drain(run.id);
      const full = await payload(
        await analytics(
          req(
            `analytics?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
          ),
          route(),
        ),
      );
      expect(
        full.coverage.find((row: { metric: string }) => row.metric === "views")
          .state,
      ).toBe("complete");
      const partial = await payload(
        await analytics(
          req(
            `analytics?from=${encodeURIComponent(from)}&to=${encodeURIComponent("2026-03-10T06:00:00.000Z")}`,
          ),
          route(),
        ),
      );
      expect(
        partial.coverage.find(
          (row: { metric: string }) => row.metric === "views",
        ).state,
      ).toBe("partial");
    });

    async function readViews() {
      const value = await payload(
        await analytics(
          req(
            `analytics?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
          ),
          route(),
        ),
      );
      return value.coverage.find(
        (row: { metric: string }) => row.metric === "views",
      ).state;
    }
    it("read-only views fence vault revocation without decrypting, while historical facts stay retained", async () => {
      const x = await configured(),
        run = await queued(x.sourceId);
      providerFetch();
      await drain(run.id);
      expect(await readViews()).toBe("complete");
      vi.stubEnv("PUBLISHING_KEYRING_KEYS", "");
      expect(await readViews()).toBe("complete");
      await h.db.transaction((tx) =>
        createCredentialVault(keyring, {
          activeKeyId: "metrics-v1",
        }).withAuthorizedTransaction(
          tx,
          owner.owner.actor,
          owner.workspaceId,
          "owner",
          ({ vault }) =>
            vault.revoke(
              {
                provider: "youtube",
                purpose: "publishing",
                subjectRef: `private-${x.accountId}`,
              },
              x.stored.credentialRef,
            ),
        ),
      );
      expect(await readViews()).toBe("missing");
      const [row] =
        await h.client`SELECT count(*)::int AS n FROM performance_metric_revisions WHERE workspace_id=${owner.workspaceId}`;
      expect(row.n).toBe(9);
      expect(
        (
          await syncSource(
            req("sync", "POST", { sourceId: x.sourceId, from, to }),
            route(),
          )
        ).status,
      ).toBe(503);
    });
    it("owner transfer fences old configuration on actual member reads, then genuine successor keeps same identity", async () => {
      const x = await configured(),
        run = await queued(x.sourceId);
      providerFetch();
      await drain(run.id);
      const successor = await h.ownerFixture();
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${owner.workspaceId},${successor.actor.userId})`;
      await h.client`UPDATE identity_workspaces SET owner_user_id=${successor.actor.userId},version=version+1 WHERE id=${owner.workspaceId}`;
      expect(await readViews()).toBe("missing");
      boundary.actor = successor.actor as Actor;
      const updated = await payload(
        await configureSource(
          req("configuration", "PUT", {
            state: "active",
            expectedCurrentRevision: 1,
          }),
          route(x.sourceId),
        ),
      );
      expect(updated.configurationRevision).toBe(2);
      const [row] =
        await h.client`SELECT count(*)::int AS n FROM performance_metric_revisions WHERE workspace_id=${owner.workspaceId}`;
      expect(row.n).toBe(9);
      expect(await readViews()).toBe("partial");
      const next = await queued(x.sourceId);
      await drain(next.id);
      expect(await readViews()).toBe("complete");
    });
    it("source configuration and real readonly fetch leave the pilot ledger byte-for-byte unchanged", async () => {
      async function snapshot() {
        const tables =
          await h.client`SELECT tablename FROM pg_tables WHERE schemaname=${h.namespace} AND tablename LIKE 'billing_%' ORDER BY tablename`;
        const result: Record<string, unknown> = {};
        for (const { tablename } of tables) {
          const [row] = await h.client.unsafe(
            `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text AS value FROM "${tablename}" t`,
          );
          result[tablename] = row.value;
        }
        return result;
      }
      const before = await snapshot(),
        x = await configured(),
        run = await queued(x.sourceId);
      providerFetch();
      await drain(run.id);
      expect(await snapshot()).toEqual(before);
    });

    it("native storage barriers reject mutable receipts/pins and null or foreign current provenance with rollback", async () => {
      const x = await configured(),
        run = await queued(x.sourceId);
      await expect(
        h.client`UPDATE performance_metrics_configuration_receipts SET result=result || '{"secret":"forbidden"}'::jsonb WHERE workspace_id=${owner.workspaceId}`,
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        h.client`UPDATE performance_sync_runs SET upstream_binding_revision='forged' WHERE id=${run.id}`,
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        h.client`INSERT INTO performance_sync_coverage_staging(workspace_id,run_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end,complete,baseline_available) VALUES(${owner.workspaceId},${run.id},${x.sourceId},'views','youtube-analytics-v2-channel-day-v1',${"0".repeat(64)},${from},${to},true,true)`,
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        h.client`INSERT INTO performance_metric_revisions(workspace_id,source_id,logical_key,revision_key,revision_order,payload_hash,metric,definition_version,interval_start,interval_end,observation_kind,value,dimensions,provider_as_of,configuration_revision,sync_run_id) VALUES(${owner.workspaceId},${x.sourceId},'negative','fetch-2',2,${"0".repeat(64)},'views','youtube-analytics-v2-channel-day-v1',${from},${to},'interval',1,'{}',now(),2,${run.id})`,
      ).rejects.toMatchObject({ code: "23503" });
      await expect(
        h.client.begin(async (tx) => {
          const [row] =
            await tx`INSERT INTO performance_metric_revisions(workspace_id,source_id,logical_key,revision_key,revision_order,payload_hash,metric,definition_version,interval_start,interval_end,observation_kind,value,dimensions,provider_as_of) VALUES(${owner.workspaceId},${x.sourceId},'negative','fetch-2',2,${"0".repeat(64)},'views','youtube-analytics-v2-channel-day-v1',${from},${to},'interval',1,'{}',now()) RETURNING id`;
          await tx`INSERT INTO performance_metric_heads(workspace_id,source_id,logical_key,revision_id,revision_order) VALUES(${owner.workspaceId},${x.sourceId},'negative',${row.id},2)`;
        }),
      ).rejects.toMatchObject({ code: "23514" });
      const [row] =
        await h.client`SELECT count(*)::int AS n FROM performance_metric_revisions WHERE workspace_id=${owner.workspaceId}`;
      expect(row.n).toBe(0);
    });

    it("immutable historical configuration and374day receipt cannot be deleted before parent erasure", async () => {
      const x = await configured();
      await payload(
        await configureSource(
          req("configuration", "PUT", {
            state: "disabled",
            expectedCurrentRevision: 1,
          }),
          route(x.sourceId),
        ),
      );
      async function protectedByGuard(work: PromiseLike<unknown>) {
        try {
          await work;
          return false;
        } catch (error) {
          return (error as { code?: string }).code === "23514";
        }
      }
      const configurationProtected = await protectedByGuard(
        h.client`DELETE FROM performance_metrics_configurations WHERE workspace_id=${owner.workspaceId} AND source_id=${x.sourceId} AND revision=1`,
      );
      const receiptProtected = await protectedByGuard(
        h.client`DELETE FROM performance_metrics_configuration_receipts WHERE workspace_id=${owner.workspaceId}`,
      );
      console.info(
        "Immutable Metrics deletion proof",
        JSON.stringify({ configurationProtected, receiptProtected }),
      );
      expect({ configurationProtected, receiptProtected }).toEqual({
        configurationProtected: true,
        receiptProtected: true,
      });
    });

    it("real workspace erasure removes configured history and receipts while foreign rows survive; expiry permits only old receipts", async () => {
      const x = await configured(),
        run = await queued(x.sourceId);
      providerFetch();
      await drain(run.id);
      await h.client`INSERT INTO performance_metrics_configuration_receipts(workspace_id,actor_id,request_key,command_hash,source_id,result,created_at,expires_at) VALUES(${owner.workspaceId},${owner.actor.userId},'controlled-historical-expired-receipt',${"0".repeat(64)},${x.sourceId},'{}',now()-interval '400 days',now()-interval '25 days')`;
      const deleted =
        await h.client`DELETE FROM performance_metrics_configuration_receipts WHERE workspace_id=${owner.workspaceId} AND request_key='controlled-historical-expired-receipt' RETURNING request_key`;
      expect(deleted).toHaveLength(1);
      const foreign = await h.ownerFixture(),
        foreignSource = randomUUID();
      await h.client`INSERT INTO performance_sources(id,workspace_id,source_key,provider) VALUES(${foreignSource},${foreign.workspaceId},${foreignSource},'youtube')`;
      await withWorkspaceMutationInDb(
        h.db,
        owner.owner.actor,
        owner.workspaceId,
        "owner",
        (tx) => erasePerformanceWorkspace(tx, owner.workspaceId),
      );
      for (const table of [
        "performance_sources",
        "performance_metrics_configurations",
        "performance_metrics_configuration_receipts",
        "performance_metric_revisions",
        "performance_metric_heads",
        "performance_coverage_segments",
        "performance_sync_coverage_staging",
        "performance_sync_runs",
      ]) {
        const [row] = await h.client.unsafe(
          `SELECT count(*)::int AS n FROM "${table}" WHERE workspace_id=$1`,
          [owner.workspaceId],
        );
        expect(row.n, table).toBe(0);
      }
      expect(
        await h.client`SELECT id FROM performance_sources WHERE workspace_id=${foreign.workspaceId} AND id=${foreignSource}`,
      ).toHaveLength(1);
    });

    it("bulk truncation cannot bypass immutable configuration or374day receipt retention", async () => {
      await configured();
      async function protectedByGuard(work: PromiseLike<unknown>) {
        try {
          await work;
          return false;
        } catch (error) {
          return (error as { code?: string }).code === "23514";
        }
      }
      const receiptProtected = await protectedByGuard(
        h.client`TRUNCATE performance_metrics_configuration_receipts`,
      );
      const configurationProtected = await protectedByGuard(
        h.client`TRUNCATE performance_metrics_configurations CASCADE`,
      );
      console.info(
        "Immutable Metrics truncation proof",
        JSON.stringify({ configurationProtected, receiptProtected }),
      );
      expect({ configurationProtected, receiptProtected }).toEqual({
        configurationProtected: true,
        receiptProtected: true,
      });
    });

    it("a blocked upstream account consumes only remaining deadline after the genuine workspace kernel", async () => {
      const x = await configured(),
        run = await queued(x.sourceId),
        calls = providerFetch();
      let release!: () => void, locked!: () => void;
      const held = new Promise<void>((resolve) => {
          release = resolve;
        }),
        ready = new Promise<void>((resolve) => {
          locked = resolve;
        });
      const blocker = h.client.begin(async (tx) => {
        await tx`SELECT id FROM publishing_accounts WHERE workspace_id=${owner.workspaceId} AND id=${x.accountId} FOR UPDATE`;
        locked();
        await held;
      });
      await ready;
      let phase = 0,
        finished = false;
      const started = performance.now();
      const authority: typeof performanceJobAuthority = {
        ...performanceJobAuthority,
        withWorkspace(capability, scope, execute, deadline) {
          phase++;
          const currentPhase = phase;
          return performanceJobAuthority.withWorkspace(
            capability,
            scope,
            async (tx, context) => {
              if (currentPhase === 2)
                await new Promise((resolve) => setTimeout(resolve, 150));
              return execute(tx, context);
            },
            deadline,
          );
        },
      };
      const work = runPerformanceJobsWithCapability({
        capability: serviceCapabilityForCli("performance.jobs.run"),
        authority,
        connections: defaultPerformanceConnections(),
        jobIds: [run.id],
        budgetMillis: 200,
      }).then((value) => {
        finished = true;
        return value;
      });
      try {
        await Promise.race([
          work,
          new Promise((resolve) => setTimeout(resolve, 300)),
        ]);
        console.info(
          "Upstream deadline proof",
          JSON.stringify({
            finishedBeforeUnlock: finished,
            elapsedBeforeUnlock: performance.now() - started,
          }),
        );
        expect(finished).toBe(true);
        expect(calls()).toBe(0);
      } finally {
        release();
        await blocker;
        await work;
      }
    });

    it("normalizes UUID selectors and workspace aliases before binding or command replay", async () => {
      const x = await account(),
        key = randomUUID();
      const first = await payload(
        await createSource(
          req(
            "sources",
            "POST",
            {
              provider: "youtube",
              upstreamAccountId: x.accountId.toUpperCase(),
            },
            key,
          ),
          {
            params: Promise.resolve({
              workspaceId: owner.workspaceId.toUpperCase(),
            }),
          },
        ),
      );
      const replay = await payload(
        await createSource(
          req(
            "sources",
            "POST",
            { provider: "youtube", upstreamAccountId: x.accountId },
            key,
          ),
          route(),
        ),
      );
      expect(replay).toEqual(first);
      const run = await queued(first.sourceId);
      providerFetch();
      const result = await drain(run.id);
      expect(result.outcomes).toContainEqual(
        expect.objectContaining({ runId: run.id, status: "succeeded" }),
      );
    });
  },
);
