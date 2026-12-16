import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import {
  openResearchFixture,
  type ResearchFixture,
} from "./pilot-research-protocol.test-fixture";

const routeState = vi.hoisted(() => ({
  db: null as AppDb | null,
  actor: null as Actor | null,
}));
vi.mock("@/lib/db", async (original) => {
  const actual = await original<typeof import("@/lib/db")>();
  return {
    ...actual,
    getDb: () => {
      if (!routeState.db)
        throw new Error("native route database not installed");
      return routeState.db;
    },
  };
});
vi.mock("@/lib/auth/actor", () => ({
  requireActor: async () => {
    if (!routeState.actor) {
      const { IdentityError } = await import("@/lib/api/errors");
      throw new IdentityError("UNAUTHENTICATED", "Sign in required.");
    }
    return routeState.actor;
  },
}));

const url = process.env.PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL;
const native = url ? describe : describe.skip;
native(
  "default public-source route to native pilot settlement (controlled policy and transport)",
  () => {
    let h: ResearchFixture;
    let owner: Awaited<ReturnType<ResearchFixture["ownerFixture"]>>;
    let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
    beforeAll(async () => {
      if (!url) throw new Error("explicit research database required");
      h = await openResearchFixture(url);
      routeState.db = h.db;
    }, 120_000);
    afterAll(async () => {
      routeState.db = null;
      routeState.actor = null;
      if (h) await h.close();
    });
    beforeEach(async () => {
      owner = await h.ownerFixture();
      routeState.actor = owner.actor as Actor;
      vi.stubEnv("APP_ORIGIN", "https://local.test");
      vi.stubEnv(
        "INTELLIGENCE_RESEARCH_HMAC_KEYRING",
        JSON.stringify({
          active: Buffer.alloc(32, 21).toString("base64url"),
          retained: [],
        }),
      );
      vi.stubEnv(
        "INTELLIGENCE_IDEMPOTENCY_HMAC_KEY",
        "synthetic-native-route-content-key".padEnd(40, "x"),
      );
      vi.stubEnv("INTELLIGENCE_RUNNER_ENABLED", "true");
      vi.stubEnv("TAVILY_API_KEY", "synthetic-native-tavily-key");
      // Explicitly controlled prerequisite, not an operational licensing/backup review.
      vi.stubEnv("INTELLIGENCE_PUBLIC_SOURCE_POLICY_SHA256", "a".repeat(64));
      fetcher = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              results: [
                {
                  title: "Synthetic routed source",
                  url: "https://example.test/source",
                  content:
                    "Persisted source observation through the real route.",
                  id: "synthetic-native-route-source",
                },
              ],
            }),
            { status: 200 },
          ),
      );
      vi.stubGlobal("fetch", fetcher);
    });
    afterEach(async () => {
      routeState.actor = owner.actor as Actor;
      const unsent =
        await h.client`SELECT j.id FROM intelligence_research_jobs j JOIN intelligence_pilot_research_operations o ON o.workspace_id=j.workspace_id AND o.job_id=j.id WHERE j.workspace_id=${owner.workspaceId} AND j.attempt=0 AND o.final_revision_id IS NULL`;
      for (const row of unsent) {
        await cancel(String(row.id));
        await run();
      }
      vi.unstubAllGlobals();
    });

    function request(
      path: string,
      method = "GET",
      body?: unknown,
      key = randomUUID(),
    ) {
      return new Request(`https://local.test${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          origin: "https://local.test",
          "sec-fetch-site": "same-origin",
          "idempotency-key": key,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    }
    async function admit(
      key = randomUUID(),
      type = "customer_sources",
      query = "synthetic routed source query",
    ) {
      const { POST } = await import(
        "@/app/api/intelligence/workspaces/[workspaceId]/research-jobs/route"
      );
      return POST(
        request(
          `/api/intelligence/workspaces/${owner.workspaceId}/research-jobs`,
          "POST",
          { type, query },
          key,
        ),
        { params: Promise.resolve({ workspaceId: owner.workspaceId }) },
      );
    }
    async function status(id: string) {
      const { GET } = await import(
        "@/app/api/intelligence/workspaces/[workspaceId]/research-jobs/[jobId]/route"
      );
      const response = await GET(
        request(
          `/api/intelligence/workspaces/${owner.workspaceId}/research-jobs/${id}`,
        ),
        {
          params: Promise.resolve({
            workspaceId: owner.workspaceId,
            jobId: id,
          }),
        },
      );
      return { response, data: (await response.json()).data };
    }
    async function cancel(id: string) {
      const { POST } = await import(
        "@/app/api/intelligence/workspaces/[workspaceId]/research-jobs/[jobId]/route"
      );
      return POST(
        request(
          `/api/intelligence/workspaces/${owner.workspaceId}/research-jobs/${id}`,
          "POST",
          { action: "cancel" },
        ),
        {
          params: Promise.resolve({
            workspaceId: owner.workspaceId,
            jobId: id,
          }),
        },
      );
    }
    async function run() {
      const { POST } = await import(
        "@/app/api/intelligence/internal/worker/route"
      );
      const input = request("/api/intelligence/internal/worker", "POST", {
        maxJobs: 1,
        maxOutbox: 10,
        maxRuntimeMs: 5000,
      });
      input.headers.set(
        "authorization",
        `Bearer ${process.env.INTERNAL_JOB_TOKEN}`,
      );
      const response = await POST(input);
      expect(response.status).toBe(200);
      return (await response.json()).data;
    }
    async function meter() {
      const [row] =
        await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${owner.workspaceId} AND meter='intelligence.research'`;
      return row;
    }

    it("persists actual owner admission, exact replay, one dispatch/output and one settlement", async () => {
      const key = randomUUID();
      const response = await admit(key);
      expect(response.status).toBe(202);
      const { data } = await response.json();
      expect((await admit(key)).status).toBe(202);
      expect(
        (await admit(key, "customer_sources", "changed intent query")).status,
      ).toBe(409);
      const [family] =
        await h.client`SELECT j.accounting_protocol,(SELECT count(*)::int FROM intelligence_research_request_bindings b WHERE b.workspace_id=j.workspace_id) AS bindings FROM intelligence_research_jobs j WHERE j.workspace_id=${owner.workspaceId}`;
      expect(family).toMatchObject({
        accounting_protocol: "pilot_research_v1",
        bindings: 1,
      });
      expect(await meter()).toMatchObject({ used: "0", held: "1" });
      expect(await run()).toMatchObject({ jobsClaimed: 1, jobsFinished: 1 });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(String(fetcher.mock.calls[0][0])).toBe(
        "https://api.tavily.com/search",
      );
      expect(await meter()).toMatchObject({ used: "1", held: "0" });
      expect((await status(data.id)).data).toMatchObject({
        state: "succeeded",
        billing_state: "settled",
      });
      const [facts] =
        await h.client`SELECT (SELECT count(*)::int FROM intelligence_evidence WHERE workspace_id=${owner.workspaceId}) AS evidence,(SELECT count(*)::int FROM intelligence_research_aggregates WHERE workspace_id=${owner.workspaceId}) AS aggregates`;
      expect(facts).toEqual({ evidence: 1, aggregates: 1 });
      await run();
      expect(fetcher).toHaveBeenCalledTimes(1);
    });
    it("exact replay survives policy/provider/runner outage and new admission remains unavailable", async () => {
      const key = randomUUID();
      const response = await admit(key, "trend_sources");
      expect(response.status).toBe(202);
      vi.stubEnv("INTELLIGENCE_PUBLIC_SOURCE_POLICY_SHA256", undefined);
      vi.stubEnv("TAVILY_API_KEY", undefined);
      vi.stubEnv("INTELLIGENCE_RUNNER_ENABLED", "false");
      expect((await admit(key, "trend_sources")).status).toBe(202);
      expect(
        (await admit(randomUUID(), "trend_sources", "another source query"))
          .status,
      ).toBe(503);
      expect(await meter()).toMatchObject({ used: "0", held: "1" });
      expect(fetcher).not.toHaveBeenCalled();
    });
    async function history() {
      const { GET } = await import(
        "@/app/api/intelligence/workspaces/[workspaceId]/research-jobs/route"
      );
      const response = await GET(
        request(
          `/api/intelligence/workspaces/${owner.workspaceId}/research-jobs`,
        ),
        { params: Promise.resolve({ workspaceId: owner.workspaceId }) },
      );
      return { response, data: (await response.json()).data };
    }
    it("reopens only current exact public findings for that job and keeps history content-free", async () => {
      const { data } = await (await admit()).json();
      expect((await cancel("invalid-id")).status).toBe(422);
      const queued = (await status(data.id)).data;
      expect(queued).toMatchObject({
        pilotSource: true,
        cancelRequested: false,
        sourceResults: { deliveredCount: 0, unavailableCount: 0, findings: [] },
      });
      expect(await run()).toMatchObject({ jobsFinished: 1 });
      const done = (await status(data.id)).data;
      expect(done.sourceResults).toEqual({
        deliveredCount: 1,
        unavailableCount: 0,
        findings: [
          {
            evidenceId: expect.any(String),
            revision: 1,
            excerpt: expect.stringContaining("Persisted source observation"),
            referenceUrl: "https://example.test/source",
            capturedAt: expect.any(String),
            provider: "tavily",
            providerVersion: "search",
            sourceClass: "discovered_source",
          },
        ],
      });
      for (const item of [
        done,
        (await history()).data,
        await (await cancel(data.id)).json(),
      ]) {
        expect(JSON.stringify(item)).not.toMatch(
          /synthetic routed source query|input_refs|payload|synthetic-native-route-source|intent_hash/,
        );
      }
      const listed = (await history()).data;
      expect(listed).toEqual([
        expect.objectContaining({
          id: data.id,
          pilotSource: true,
          cancelRequested: false,
        }),
      ]);
      expect(listed[0]).not.toHaveProperty("sourceResults");
      expect((await (await cancel(data.id)).json()).data).not.toHaveProperty(
        "sourceResults",
      );
      const { data: other } = await (
        await admit(
          randomUUID(),
          "customer_sources",
          "different source request",
        )
      ).json();
      expect((await status(other.id)).data.sourceResults.findings).toEqual([]);
      await run();
      expect((await status(other.id)).data.sourceResults).toEqual(
        done.sourceResults,
      );
      const { data: updated } = await (
        await admit(randomUUID(), "customer_sources", "refresh this source")
      ).json();
      fetcher.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            results: [
              {
                title: "Revised source",
                url: "https://example.test/source",
                content: "Revised source evidence observed during refresh.",
                id: "synthetic-native-route-source",
              },
            ],
          }),
        ),
      );
      await run();
      const superseded = {
        deliveredCount: 1,
        unavailableCount: 1,
        findings: [],
      };
      for (const id of [data.id, other.id]) {
        expect((await status(id)).data.sourceResults).toEqual(superseded);
      }
      const refreshed = (await status(updated.id)).data.sourceResults;
      const evidenceId = done.sourceResults.findings[0].evidenceId;
      expect(refreshed.findings).toEqual([
        expect.objectContaining({
          evidenceId,
          revision: 2,
          excerpt: expect.stringContaining("Revised source evidence"),
        }),
      ]);
      const { DELETE } = await import(
        "@/app/api/intelligence/workspaces/[workspaceId]/evidence/[evidenceId]/route"
      );
      const erased = await DELETE(
        request(
          `/api/intelligence/workspaces/${owner.workspaceId}/evidence/${evidenceId}`,
          "DELETE",
          { expectedVersion: 2 },
        ),
        {
          params: Promise.resolve({
            workspaceId: owner.workspaceId,
            evidenceId,
          }),
        },
      );
      expect(erased.status).toBe(200);
      expect((await status(updated.id)).data.sourceResults).toEqual(superseded);
      expect(await meter()).toMatchObject({ used: "3", held: "0" });
      expect(fetcher).toHaveBeenCalledTimes(3);
    });
    it("checks current access on history and detail, including during a public source outage", async () => {
      const { data } = await (
        await admit(randomUUID(), "trend_sources")
      ).json();
      await run();
      const member = randomUUID();
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${member},${`current-member-${member}`})`;
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${owner.workspaceId},${member})`;
      routeState.actor = { ...owner.actor, userId: member } as Actor;
      vi.stubEnv("TAVILY_API_KEY", undefined);
      vi.stubEnv("INTELLIGENCE_RUNNER_ENABLED", "false");
      vi.stubEnv("INTELLIGENCE_PUBLIC_SOURCE_POLICY_SHA256", undefined);
      expect((await history()).data[0]).toMatchObject({
        id: data.id,
        type: "trend_sources",
        pilotSource: true,
      });
      expect((await status(data.id)).data.sourceResults.findings).toHaveLength(
        1,
      );
      expect((await status(randomUUID())).response.status).toBe(404);
      expect((await status("invalid-id")).response.status).toBe(422);
      expect((await cancel(data.id)).status).toBe(403);
      await h.client`DELETE FROM identity_memberships WHERE workspace_id=${owner.workspaceId} AND user_id=${member}`;
      expect((await status(data.id)).response.status).toBe(404);
      expect((await history()).response.status).toBe(404);
      expect(fetcher).toHaveBeenCalledTimes(1);
    });
    it("hides public source findings as soon as evidence retention is due", async () => {
      const { data } = await (await admit()).json();
      await run();
      await h.client`UPDATE intelligence_evidence_revisions SET captured_at=now()-interval '365 days' WHERE workspace_id=${owner.workspaceId}`;
      expect((await status(data.id)).data.sourceResults).toEqual({
        deliveredCount: 1,
        unavailableCount: 1,
        findings: [],
      });
    });
    it("owner cancellation releases unsent hold despite policy/provider/digest outage", async () => {
      const response = await admit();
      const { data } = await response.json();
      vi.stubEnv("INTELLIGENCE_PUBLIC_SOURCE_POLICY_SHA256", undefined);
      vi.stubEnv("TAVILY_API_KEY", undefined);
      vi.stubEnv("INTELLIGENCE_IDEMPOTENCY_HMAC_KEY", undefined);
      vi.stubEnv("INTELLIGENCE_RESEARCH_HMAC_KEYRING", undefined);
      expect((await cancel(data.id)).status).toBe(200);
      expect((await status(data.id)).data.cancelRequested).toBe(true);
      expect((await history()).data[0].cancelRequested).toBe(true);
      expect((await cancel(data.id)).status).toBe(200);
      expect(await run()).toMatchObject({ jobsClaimed: 0, jobsFinished: 1 });
      expect(await meter()).toMatchObject({ used: "0", held: "0" });
      expect((await status(data.id)).data.state).toBe("cancelled");
      expect(fetcher).not.toHaveBeenCalled();
    });
    it("transport uncertainty is held and never dispatched again, including cancellation", async () => {
      const { data } = await (await admit()).json();
      fetcher.mockRejectedValueOnce(
        new Error("controlled ambiguous transport"),
      );
      expect(await run()).toMatchObject({ jobsClaimed: 1, jobsFinished: 0 });
      expect(await meter()).toMatchObject({ used: "0", held: "1" });
      await run();
      expect((await cancel(data.id)).status).toBe(200);
      await run();
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(await meter()).toMatchObject({ used: "0", held: "1" });
      expect((await status(data.id)).data).toMatchObject({
        state: "cancelled",
        billing_state: "unknown",
      });
    });
    it("known response after grant revocation settles without copying content", async () => {
      await admit();
      fetcher.mockImplementationOnce(async () => {
        await h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=now() WHERE workspace_id=${owner.workspaceId}`;
        return new Response(
          JSON.stringify({
            results: [
              {
                title: "revoked",
                content: "must not attach",
                url: "https://example.test/revoked",
              },
            ],
          }),
        );
      });
      expect(await run()).toMatchObject({ jobsClaimed: 1, jobsFinished: 1 });
      expect(await meter()).toMatchObject({ used: "0", held: "0" });
      const [row] =
        await h.client`SELECT count(*)::int AS count FROM intelligence_evidence WHERE workspace_id=${owner.workspaceId}`;
      expect(row.count).toBe(0);
    });
    it("missing membership and missing session cannot admit or observe foreign work", async () => {
      const { data } = await (await admit()).json();
      const outsider = randomUUID();
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${outsider},${`outside-${outsider}`})`;
      routeState.actor = { ...owner.actor, userId: outsider } as Actor;
      expect((await admit()).status).toBe(404);
      expect((await status(data.id)).response.status).toBe(404);
      routeState.actor = null;
      expect((await admit()).status).toBe(401);
      expect(fetcher).not.toHaveBeenCalled();
    });
    it("current members may read status but only the current owner can submit or cancel", async () => {
      const { data } = await (await admit()).json();
      const member = randomUUID();
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${member},${`member-${member}`})`;
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${owner.workspaceId},${member})`;
      routeState.actor = { ...owner.actor, userId: member } as Actor;
      expect((await status(data.id)).response.status).toBe(200);
      expect((await admit()).status).toBe(403);
      expect((await cancel(data.id)).status).toBe(403);
      expect(fetcher).not.toHaveBeenCalled();
    });
    it("enforces the enrolled finite research quota through the public command", async () => {
      for (let index = 0; index < 20; index++)
        expect(
          (
            await admit(
              randomUUID(),
              "customer_sources",
              `finite research scope ${index}`,
            )
          ).status,
        ).toBe(202);
      expect(await meter()).toMatchObject({ used: "0", held: "20" });
      expect(
        (await admit(randomUUID(), "customer_sources", "over research quota"))
          .status,
      ).toBe(409);
      const [count] =
        await h.client`SELECT count(*)::int AS count FROM intelligence_research_jobs WHERE workspace_id=${owner.workspaceId}`;
      expect(count.count).toBe(20);
      expect(fetcher).not.toHaveBeenCalled();
    });
    it("the CLI binds the same source protocol and releases a genuine zero-result outcome", async () => {
      const { data } = await (
        await admit(randomUUID(), "trend_sources")
      ).json();
      fetcher.mockResolvedValueOnce(
        new Response(JSON.stringify({ results: [] })),
      );
      const { runIntelligenceWorkerFromCli } = await import("./worker-runtime");
      expect(
        await runIntelligenceWorkerFromCli({
          maxJobs: 1,
          maxOutbox: 10,
          maxRuntimeMs: 5000,
        }),
      ).toMatchObject({ jobsClaimed: 1, jobsFinished: 1 });
      expect(await meter()).toMatchObject({ used: "0", held: "0" });
      expect((await status(data.id)).data).toMatchObject({
        type: "trend_sources",
        sourceResults: { deliveredCount: 0, unavailableCount: 0, findings: [] },
        state: "succeeded",
        billing_state: "settled",
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
    });
    it("never starts provider HTTP after its budget expires under a real producer row lock", async () => {
      await admit();
      let release = () => {};
      let acquired = () => {};
      const ready = new Promise<void>((done) => {
        acquired = done;
      });
      const unlock = new Promise<void>((done) => {
        release = done;
      });
      const blocker = h.client.begin(async (transaction) => {
        await transaction`SELECT workspace_id FROM intelligence_workspace_state WHERE workspace_id=${owner.workspaceId}::uuid FOR UPDATE`;
        acquired();
        await unlock;
      });
      await ready;
      const { runIntelligenceWorkerFromCli } = await import("./worker-runtime");
      const running = runIntelligenceWorkerFromCli({
        maxJobs: 1,
        maxOutbox: 0,
        maxRuntimeMs: 100,
      });
      try {
        await new Promise((done) => setTimeout(done, 350));
        const [waiting] =
          await h.client`SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() AND application_name='owned_research_canonical_foundation' AND wait_event_type='Lock'`;
        expect(waiting.count).toBeGreaterThan(0);
      } finally {
        release();
        await blocker;
      }
      await running;
      expect(fetcher).not.toHaveBeenCalled();
      expect(await meter()).toMatchObject({ used: "0", held: "1" });
      const [proof] =
        await h.client`SELECT count(*)::int AS count FROM intelligence_research_authorizations WHERE workspace_id=${owner.workspaceId}`;
      expect(proof.count).toBe(0);
    });
    it("rechecks the live budget after an acknowledged authorization COMMIT", async () => {
      await admit();
      const original = h.db.transaction;
      let delayed = false;
      h.db.transaction = (async (work: Parameters<AppDb["transaction"]>[0]) => {
        let delayAcknowledgment = false;
        const result = await original.call(h.db, async (tx) => {
          const result = await work(tx);
          if (!delayed) {
            const [row] = await tx.execute(
              sql`SELECT EXISTS(SELECT 1 FROM intelligence_research_authorizations WHERE workspace_id=${owner.workspaceId}::uuid) AS found`,
            );
            if (row.found) {
              delayed = true;
              delayAcknowledgment = true;
            }
          }
          return result;
        });
        // Actual COMMIT succeeded; the invocation loses its remaining budget
        // while waiting for the driver acknowledgment, before any provider call.
        if (delayAcknowledgment)
          await new Promise((done) => setTimeout(done, 400));
        return result;
      }) as AppDb["transaction"];
      try {
        const { runIntelligenceWorkerFromCli } = await import(
          "./worker-runtime"
        );
        await runIntelligenceWorkerFromCli({
          maxJobs: 1,
          maxOutbox: 0,
          maxRuntimeMs: 300,
        });
        expect(delayed).toBe(true);
      } finally {
        h.db.transaction = original;
      }
      expect(fetcher).not.toHaveBeenCalled();
      expect(await meter()).toMatchObject({ used: "0", held: "1" });
      const [facts] =
        await h.client`SELECT (SELECT count(*)::int FROM intelligence_research_authorizations WHERE workspace_id=${owner.workspaceId}) AS authorizations,(SELECT count(*)::int FROM intelligence_research_finalities WHERE workspace_id=${owner.workspaceId}) AS finalities`;
      expect(facts).toEqual({ authorizations: 1, finalities: 0 });
    });
    it("propagates the runner abort to an in-flight source HTTP request without releasing uncertainty", async () => {
      await admit();
      let aborted = false;
      fetcher.mockImplementationOnce(
        async (_url, options) =>
          new Promise<Response>((_resolve, reject) => {
            const signal = options?.signal;
            const fallback = setTimeout(
              () => reject(new Error("runner abort was not propagated")),
              1000,
            );
            const abort = () => {
              aborted = true;
              clearTimeout(fallback);
              reject(new Error("controlled fetch abort"));
            };
            if (signal?.aborted) abort();
            else signal?.addEventListener("abort", abort, { once: true });
          }),
      );
      const { runIntelligenceWorkerFromCli } = await import("./worker-runtime");
      expect(
        await runIntelligenceWorkerFromCli({
          maxJobs: 1,
          maxOutbox: 0,
          maxRuntimeMs: 300,
        }),
      ).toMatchObject({ jobsClaimed: 1, jobsFinished: 0 });
      expect(aborted).toBe(true);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(await meter()).toMatchObject({ used: "0", held: "1" });
    });
    it("source capabilities never enable unsupported Meta, synthesis or private sharing", async () => {
      const { GET } = await import(
        "@/app/api/intelligence/workspaces/[workspaceId]/capabilities/route"
      );
      const response = await GET(
        request(
          `/api/intelligence/workspaces/${owner.workspaceId}/capabilities`,
        ),
        { params: Promise.resolve({ workspaceId: owner.workspaceId }) },
      );
      const { data } = await response.json();
      expect(data.research.sourceDiscovery.customer_sources.available).toBe(
        true,
      );
      expect(data.research).toMatchObject({
        analysis: false,
        billing: false,
        privateClaimSharing: false,
      });
      expect((await admit(randomUUID(), "customer_analysis")).status).toBe(503);
      expect(fetcher).not.toHaveBeenCalled();
    });
  },
);
