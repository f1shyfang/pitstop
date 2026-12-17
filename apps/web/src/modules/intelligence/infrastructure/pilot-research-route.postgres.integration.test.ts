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
  manualPrivacyReady: undefined as boolean | undefined,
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

// Explicit per-test manual-authoring readiness only. Other native paths retain
// the actual production default and their independent source/provider policies.
vi.mock("@/modules/intelligence/infrastructure/runtime", async (original) => {
  const actual = await original<typeof import("./runtime")>();
  return {
    ...actual,
    getIntelligenceRuntime() {
      const runtime = actual.getIntelligenceRuntime();
      return !runtime || routeState.manualPrivacyReady === undefined
        ? runtime
        : {
            ...runtime,
            config: {
              ...runtime.config,
              privacyReady: routeState.manualPrivacyReady,
            },
          };
    },
  };
});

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
      routeState.manualPrivacyReady = undefined;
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
      vi.stubEnv("META_AD_LIBRARY_ACCESS_TOKEN", "");
      vi.stubEnv("META_AD_LIBRARY_API_VERSION", "");
      vi.stubEnv("META_AD_LIBRARY_COUNTRIES", "");
      vi.stubEnv("META_AD_LIBRARY_RIGHTS_CONFIRMED", "false");
      vi.stubEnv("INTELLIGENCE_COMPETITOR_POLICY_SHA256", "");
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
      routeState.manualPrivacyReady = undefined;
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

    describe("mounted audience atomic set replacement", () => {
      async function audiences(
        method: "GET" | "PUT",
        body?: unknown,
        key = randomUUID(),
        workspaceId = owner.workspaceId,
      ) {
        const route = await import(
          "@/app/api/intelligence/workspaces/[workspaceId]/audiences/route"
        );
        const path = `/api/intelligence/workspaces/${workspaceId}/audiences`;
        const context = { params: Promise.resolve({ workspaceId }) };
        const response =
          method === "GET"
            ? await route.GET(request(path), context)
            : await route.PUT(request(path, method, body, key), context);
        return { response, envelope: await response.json() };
      }
      async function audienceSnapshot(workspaceId = owner.workspaceId) {
        return {
          state:
            await h.client`SELECT to_jsonb(s) AS row FROM intelligence_workspace_state s WHERE workspace_id=${workspaceId}`,
          rows: await h.client`SELECT to_jsonb(a) AS row FROM intelligence_audiences a WHERE workspace_id=${workspaceId} ORDER BY id`,
          receipts:
            await h.client`SELECT to_jsonb(r) AS row FROM intelligence_mutation_receipts r WHERE workspace_id=${workspaceId} AND operation='audiences.replace' ORDER BY actor_id,key`,
          audit:
            await h.client`SELECT id FROM identity_audit_events WHERE workspace_id=${workspaceId} AND action='intelligence.audience.replaced' ORDER BY id`,
          outbox:
            await h.client`SELECT to_jsonb(o) AS row FROM intelligence_invalidation_outbox o WHERE workspace_id=${workspaceId} ORDER BY id`,
        };
      }
      it("atomically swaps audience names and order with stable IDs, reloads and replays, and refuses duplicate or stale sets without partial writes", async () => {
        const accounting = await manualAccountingSnapshot();
        expect((await audiences("GET")).envelope.data).toEqual({
          setVersion: 1,
          items: [],
        });
        const created = await audiences("PUT", {
          expectedSetVersion: 1,
          items: [
            {
              clientRowKey: "alpha",
              name: "Alpha audience",
              description: "Original alpha description",
            },
            {
              clientRowKey: "beta",
              name: "Beta audience",
              description: "Original beta description",
            },
          ],
        });
        expect(created.response.status).toBe(200);
        const [alpha, beta] = created.envelope.data.items as Array<{
          id: string;
          version: number;
        }>;
        expect(alpha.id).not.toBe(beta.id);
        expect(created.envelope.data).toMatchObject({
          setVersion: 2,
          items: [
            { version: 1, position: 0 },
            { version: 1, position: 1 },
          ],
        });
        const key = randomUUID();
        const swappedBody = {
          expectedSetVersion: 2,
          items: [
            {
              id: beta.id,
              name: "Alpha audience",
              description: "Reviewed beta description",
            },
            {
              id: alpha.id,
              name: "Beta audience",
              description: "Reviewed alpha description",
            },
          ],
        };
        const swapped = await audiences("PUT", swappedBody, key);
        expect(swapped.response.status).toBe(200);
        expect(swapped.envelope.data).toEqual({
          setVersion: 3,
          items: [
            {
              id: beta.id,
              name: "Alpha audience",
              description: "Reviewed beta description",
              position: 0,
              version: 2,
            },
            {
              id: alpha.id,
              name: "Beta audience",
              description: "Reviewed alpha description",
              position: 1,
              version: 2,
            },
          ],
        });
        expect((await audiences("GET")).envelope.data).toEqual(
          swapped.envelope.data,
        );
        const committed = await audienceSnapshot();
        expect(
          (await audiences("PUT", swappedBody, key)).envelope.data,
        ).toEqual(swapped.envelope.data);
        expect(await audienceSnapshot()).toEqual(committed);
        expect(
          (
            await audiences(
              "PUT",
              { ...swappedBody, items: swappedBody.items.slice().reverse() },
              key,
            )
          ).response.status,
        ).toBe(409);
        expect(await audienceSnapshot()).toEqual(committed);
        expect(
          (
            await audiences("PUT", {
              expectedSetVersion: 3,
              items: [
                {
                  clientRowKey: "must-not-insert",
                  name: "New row must roll back",
                },
                {
                  id: beta.id,
                  name: "Duplicate audience",
                  description: "Must not change",
                },
                { id: alpha.id, name: "  DUPLICATE AUDIENCE  " },
              ],
            })
          ).response.status,
        ).toBe(409);
        expect(await audienceSnapshot()).toEqual(committed);
        expect(
          (
            await audiences("PUT", {
              expectedSetVersion: 2,
              items: [
                {
                  clientRowKey: "stale-new-row",
                  name: "Stale set must not replace current rows",
                },
              ],
            })
          ).response.status,
        ).toBe(409);
        expect(await audienceSnapshot()).toEqual(committed);
        expect((await audiences("GET")).envelope.data).toEqual(
          swapped.envelope.data,
        );
        expect(await manualAccountingSnapshot()).toEqual(accounting);
        expect(fetcher).not.toHaveBeenCalled();
      });
      it("keeps audience reads member-scoped and replacement or replay owner-scoped across foreign, revoked and signed-out access", async () => {
        const accounting = await manualAccountingSnapshot();
        const key = randomUUID();
        const body = {
          expectedSetVersion: 1,
          items: [
            {
              clientRowKey: "owner-row",
              name: "Owner private audience",
              description: "Owner private description",
            },
          ],
        };
        const created = await audiences("PUT", body, key);
        expect(created.response.status).toBe(200);
        const audienceId = String(created.envelope.data.items[0].id);
        const before = await audienceSnapshot();
        const memberId = randomUUID();
        await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${memberId},${`audience-member-${memberId}`})`;
        await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${owner.workspaceId},${memberId})`;
        const member = { ...owner.actor, userId: memberId } as Actor;
        routeState.actor = member;
        const memberRead = await audiences("GET");
        expect(memberRead.response.status).toBe(200);
        expect(memberRead.envelope.data).toEqual(created.envelope.data);
        expect((await audiences("PUT", body, key)).response.status).toBe(403);
        expect(
          (await audiences("PUT", { expectedSetVersion: 2, items: [] }))
            .response.status,
        ).toBe(403);
        expect(await audienceSnapshot()).toEqual(before);
        const foreign = await h.ownerFixture();
        routeState.actor = foreign.actor as Actor;
        expect((await audiences("GET")).response.status).toBe(404);
        expect((await audiences("PUT", body, key)).response.status).toBe(404);
        expect(
          (await audiences("GET", undefined, randomUUID(), foreign.workspaceId))
            .envelope.data,
        ).toEqual({ setVersion: 1, items: [] });
        const foreignBefore = await audienceSnapshot(foreign.workspaceId);
        expect(
          (
            await audiences(
              "PUT",
              {
                expectedSetVersion: 1,
                items: [
                  {
                    clientRowKey: "foreign-first",
                    name: "Must not create a partial foreign row",
                  },
                  { id: audienceId, name: "Foreign stable ID must not move" },
                ],
              },
              randomUUID(),
              foreign.workspaceId,
            )
          ).response.status,
        ).toBe(404);
        expect(await audienceSnapshot(foreign.workspaceId)).toEqual(
          foreignBefore,
        );
        expect(await audienceSnapshot()).toEqual(before);
        await h.client`DELETE FROM identity_memberships WHERE workspace_id=${owner.workspaceId} AND user_id=${memberId}`;
        routeState.actor = member;
        expect((await audiences("GET")).response.status).toBe(404);
        expect((await audiences("PUT", body, key)).response.status).toBe(404);
        routeState.actor = null;
        expect((await audiences("GET")).response.status).toBe(401);
        expect((await audiences("PUT", body, key)).response.status).toBe(401);
        expect(await audienceSnapshot()).toEqual(before);
        expect(await manualAccountingSnapshot()).toEqual(accounting);
        expect(fetcher).not.toHaveBeenCalled();
      });
    });

    async function manualEvidence(
      method: "GET" | "POST" | "PATCH" | "DELETE",
      id?: string,
      body?: unknown,
      key = randomUUID(),
      workspaceId = owner.workspaceId,
    ) {
      const path = `/api/intelligence/workspaces/${workspaceId}/evidence${id ? `/${id}` : ""}`;
      let response: Response;
      if (id) {
        const route = await import(
          "@/app/api/intelligence/workspaces/[workspaceId]/evidence/[evidenceId]/route"
        );
        const context = {
          params: Promise.resolve({ workspaceId, evidenceId: id }),
        };
        const input = request(path, method, body, key);
        response =
          method === "GET"
            ? await route.GET(input, context)
            : method === "PATCH"
              ? await route.PATCH(input, context)
              : await route.DELETE(input, context);
      } else {
        const route = await import(
          "@/app/api/intelligence/workspaces/[workspaceId]/evidence/route"
        );
        const context = { params: Promise.resolve({ workspaceId }) };
        response =
          method === "GET"
            ? await route.GET(request(path), context)
            : await route.POST(request(path, method, body, key), context);
      }
      return { response, envelope: await response.json() };
    }
    async function manualInsight(
      method: "GET" | "POST" | "PATCH",
      id?: string,
      body?: unknown,
      key = randomUUID(),
      workspaceId = owner.workspaceId,
    ) {
      const path = `/api/intelligence/workspaces/${workspaceId}/insights${id ? `/${id}` : ""}`;
      let response: Response;
      if (id) {
        const route = await import(
          "@/app/api/intelligence/workspaces/[workspaceId]/insights/[insightId]/route"
        );
        const context = {
          params: Promise.resolve({ workspaceId, insightId: id }),
        };
        response =
          method === "GET"
            ? await route.GET(request(path), context)
            : await route.PATCH(request(path, method, body, key), context);
      } else {
        const route = await import(
          "@/app/api/intelligence/workspaces/[workspaceId]/insights/route"
        );
        const context = { params: Promise.resolve({ workspaceId }) };
        response =
          method === "GET"
            ? await route.GET(request(path), context)
            : await route.POST(request(path, method, body, key), context);
      }
      return { response, envelope: await response.json() };
    }
    async function manualAccountingSnapshot() {
      return {
        usage:
          await h.client`SELECT to_jsonb(u) AS row FROM billing_pilot_usage u WHERE workspace_id=${owner.workspaceId} ORDER BY meter`,
        reservations:
          await h.client`SELECT id FROM billing_pilot_reservations WHERE workspace_id=${owner.workspaceId} ORDER BY id`,
        jobs: await h.client`SELECT id FROM intelligence_research_jobs WHERE workspace_id=${owner.workspaceId} ORDER BY id`,
        authorizations:
          await h.client`SELECT job_id,child_ordinal,dispatch_id FROM intelligence_research_authorizations WHERE workspace_id=${owner.workspaceId} ORDER BY job_id,child_ordinal`,
      };
    }
    async function manualReceipts() {
      return h.client`SELECT operation,key,state,result,input_digest FROM intelligence_mutation_receipts WHERE workspace_id=${owner.workspaceId} ORDER BY operation,key`;
    }

    it("pages manual history beyond unrelated recent evidence with exact microsecond positions and current removal authority", async () => {
      routeState.manualPrivacyReady = true; // Controlled private authoring, not production readiness.
      const before = await manualAccountingSnapshot();
      const oldest = await manualEvidence("POST", undefined, {
        excerpt: "Synthetic oldest manual history record",
      });
      const newest = await manualEvidence("POST", undefined, {
        excerpt: "Synthetic newer manual history record",
      });
      expect(oldest.response.status).toBe(201);
      expect(newest.response.status).toBe(201);
      const oldestId = String(oldest.envelope.data.id),
        newestId = String(newest.envelope.data.id);
      // Controlled canonical fixture rows only. No provider dispatch or external observation is claimed.
      await h.client`UPDATE intelligence_evidence SET created_at=CURRENT_TIMESTAMP-interval '1 second'+CASE WHEN id=${newestId}::uuid THEN interval '2 microseconds' ELSE interval '1 microsecond' END WHERE workspace_id=${owner.workspaceId}::uuid AND id IN (${oldestId}::uuid,${newestId}::uuid)`;
      await h.client`WITH inserted AS (
        INSERT INTO intelligence_evidence(workspace_id,kind,origin,provider,provider_version,external_id)
        SELECT ${owner.workspaceId}::uuid,'trend_source','provider','tavily','synthetic-history-fixture-v1',n::text FROM generate_series(1,105) n RETURNING id
      ) INSERT INTO intelligence_evidence_revisions(workspace_id,evidence_id,revision,excerpt,origin,provider,provider_version,source_class)
        SELECT ${owner.workspaceId}::uuid,id,1,'Synthetic unrelated history fixture','provider','tavily','synthetic-history-fixture-v1','discovered_source' FROM inserted`;
      const get = async (query: string, workspaceId = owner.workspaceId) => {
        const route = await import(
          "@/app/api/intelligence/workspaces/[workspaceId]/evidence/route"
        );
        const response = await route.GET(
          request(
            `/api/intelligence/workspaces/${workspaceId}/evidence${query}`,
          ),
          { params: Promise.resolve({ workspaceId }) },
        );
        return { response, body: await response.json() };
      };
      expect((await get("")).body.data).toHaveLength(100);
      const first = await get("?view=manual&limit=1");
      expect(first.response.status).toBe(200);
      expect(
        first.body.data.items.map((item: { id: string }) => item.id),
      ).toEqual([newestId]);
      const cursor = String(first.body.data.nextCursor);
      const payload = JSON.parse(
        Buffer.from(cursor.split(".")[0], "base64url").toString(),
      );
      expect(payload.t).toMatch(/\.\d{6}Z$/);
      const firstTime =
        await h.client`SELECT to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS value FROM intelligence_evidence WHERE workspace_id=${owner.workspaceId}::uuid AND id=${newestId}::uuid`;
      expect(payload.t).toBe(firstTime[0].value);
      // A correction changes the head, not its immutable paging position.
      expect(
        (
          await manualEvidence("PATCH", newestId, {
            excerpt: "Corrected newer history fixture",
            expectedVersion: 1,
          })
        ).response.status,
      ).toBe(200);
      const second = await get(
        `?view=manual&limit=1&cursor=${encodeURIComponent(cursor)}`,
      );
      expect(
        second.body.data.items.map((item: { id: string }) => item.id),
      ).toEqual([oldestId]);
      expect(second.body.data.nextCursor).toBeNull();
      const foreign = await h.ownerFixture();
      expect(
        (
          await get(
            `?view=manual&limit=1&cursor=${encodeURIComponent(cursor)}`,
            foreign.workspaceId,
          )
        ).response.status,
      ).toBe(404);
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${foreign.workspaceId},${owner.actor.userId})`;
      expect(
        (
          await get(
            `?view=manual&limit=1&cursor=${encodeURIComponent(cursor)}`,
            foreign.workspaceId,
          )
        ).response.status,
      ).toBe(422);
      await h.client`DELETE FROM identity_memberships WHERE workspace_id=${foreign.workspaceId} AND user_id=${owner.actor.userId}`;
      expect((await get("?view=manual&cursor=bad")).response.status).toBe(422);
      expect(
        (await get(`?view=manual&limit=2&cursor=${encodeURIComponent(cursor)}`))
          .response.status,
      ).toBe(422);
      const memberId = randomUUID();
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${memberId},${`history-member-${memberId}`})`;
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${owner.workspaceId},${memberId})`;
      routeState.actor = { ...owner.actor, userId: memberId } as Actor;
      expect((await get("?view=manual&limit=1")).response.status).toBe(200);
      expect(
        (await get(`?view=manual&limit=1&cursor=${encodeURIComponent(cursor)}`))
          .response.status,
      ).toBe(422);
      expect(
        (await manualEvidence("DELETE", oldestId, { expectedVersion: 1 }))
          .response.status,
      ).toBe(403);
      await h.client`DELETE FROM identity_memberships WHERE workspace_id=${owner.workspaceId} AND user_id=${memberId}`;
      expect((await get("?view=manual&limit=1")).response.status).toBe(404);
      routeState.actor = owner.actor as Actor;
      // Research-only configuration and privacy authoring readiness do not control reading/removal.
      vi.stubEnv("INTELLIGENCE_RESEARCH_HMAC_KEYRING", "");
      vi.stubEnv("INTELLIGENCE_PUBLIC_SOURCE_POLICY_SHA256", "");
      expect((await get("?view=manual&limit=1")).response.status).toBe(200);
      const key = randomUUID();
      const removed = await manualEvidence(
        "DELETE",
        oldestId,
        { expectedVersion: 1 },
        key,
      );
      expect(removed.response.status).toBe(200);
      expect(removed.envelope.data.localComplete).toBe(true);
      expect(
        (await manualEvidence("DELETE", oldestId, { expectedVersion: 1 }, key))
          .response.status,
      ).toBe(200);
      const after = await get(
        `?view=manual&limit=1&cursor=${encodeURIComponent(cursor)}`,
      );
      expect(after.body.data.items).toEqual([]);
      expect((await manualEvidence("GET", oldestId)).response.status).toBe(404);
      expect(await manualAccountingSnapshot()).toEqual(before);
      expect(fetcher).not.toHaveBeenCalled();
    });

    async function manualContentSnapshot() {
      return {
        accounting: await manualAccountingSnapshot(),
        receipts: await manualReceipts(),
        evidence:
          await h.client`SELECT to_jsonb(e) AS row FROM intelligence_evidence e WHERE workspace_id=${owner.workspaceId} ORDER BY id`,
        revisions:
          await h.client`SELECT to_jsonb(r) AS row FROM intelligence_evidence_revisions r WHERE workspace_id=${owner.workspaceId} ORDER BY evidence_id,revision`,
        insights:
          await h.client`SELECT to_jsonb(i) AS row FROM intelligence_insights i WHERE workspace_id=${owner.workspaceId} ORDER BY id`,
        sources:
          await h.client`SELECT to_jsonb(s) AS row FROM intelligence_insight_sources s WHERE workspace_id=${owner.workspaceId} ORDER BY insight_id,evidence_id`,
        receiptSources:
          await h.client`SELECT to_jsonb(s) AS row FROM intelligence_receipt_sources s WHERE workspace_id=${owner.workspaceId} ORDER BY operation,key,evidence_id,insight_id`,
        audit:
          await h.client`SELECT to_jsonb(a) AS row FROM identity_audit_events a WHERE workspace_id=${owner.workspaceId} ORDER BY id`,
      };
    }

    it("refuses initial manual authoring with actual default privacy false despite configured keys and preserves zero effects", async () => {
      const { getIntelligenceRuntime } = await import("./runtime");
      expect(routeState.manualPrivacyReady).toBeUndefined();
      expect(getIntelligenceRuntime()?.config.privacyReady).toBe(false);
      const before = await manualContentSnapshot();
      const key = randomUUID(),
        body = { excerpt: "Readiness refusal is not a saved observation" };
      const refused = await manualEvidence("POST", undefined, body, key);
      expect(refused.response.status).toBe(503);
      expect(refused.envelope.error.code).toBe("PROVIDER_UNAVAILABLE");
      expect(await manualContentSnapshot()).toEqual(before);
      expect(
        (
          await manualInsight("POST", undefined, {
            kind: "customer",
            title: "Refused interpretation",
            body: "No content must be written",
            sources: [{ evidenceId: randomUUID(), revision: 1 }],
          })
        ).response.status,
      ).toBe(503);
      expect(await manualContentSnapshot()).toEqual(before);
      expect((await manualEvidence("GET")).response.status).toBe(200);
      expect((await manualInsight("GET")).response.status).toBe(200);
      // A rejected new command stored no receipt: explicit reviewed readiness
      // can admit the exact same command, without changing runtime defaults.
      routeState.manualPrivacyReady = true;
      expect(
        (await manualEvidence("POST", undefined, body, key)).response.status,
      ).toBe(201);
      routeState.manualPrivacyReady = undefined;
      expect(getIntelligenceRuntime()?.config.privacyReady).toBe(false);
      expect(fetcher).not.toHaveBeenCalled();
    });

    it("keeps authorized manual receipts and no-content recovery after true-to-false readiness while refusing every fresh write", async () => {
      routeState.manualPrivacyReady = true;
      const accounting = await manualAccountingSnapshot();
      const createEvidenceKey = randomUUID(),
        createEvidenceBody = {
          excerpt: "Original readiness-controlled observation",
        };
      const created = await manualEvidence(
        "POST",
        undefined,
        createEvidenceBody,
        createEvidenceKey,
      );
      expect(created.response.status).toBe(201);
      const evidenceId = String(created.envelope.data.id);
      const correctKey = randomUUID(),
        correctBody = {
          excerpt: "Corrected controlled observation",
          expectedVersion: 1,
        };
      expect(
        (await manualEvidence("PATCH", evidenceId, correctBody, correctKey))
          .response.status,
      ).toBe(200);
      const source = await manualEvidence("POST", undefined, {
        excerpt: "Independent current citation",
      });
      expect(source.response.status).toBe(201);
      const sourceId = String(source.envelope.data.id);
      const createInsightKey = randomUUID(),
        createInsightBody = {
          kind: "customer",
          title: "Controlled interpretation",
          body: "An explicitly reviewed owner interpretation",
          sources: [{ evidenceId: sourceId, revision: 1 }],
        };
      const insight = await manualInsight(
        "POST",
        undefined,
        createInsightBody,
        createInsightKey,
      );
      expect(insight.response.status).toBe(201);
      const insightId = String(insight.envelope.data.id);
      const editKey = randomUUID(),
        editBody = {
          action: "edit",
          expectedVersion: 1,
          title: "Edited interpretation",
          body: createInsightBody.body,
          sources: createInsightBody.sources,
        };
      expect(
        (await manualInsight("PATCH", insightId, editBody, editKey)).response
          .status,
      ).toBe(200);
      const acceptKey = randomUUID(),
        acceptBody = { action: "accept", expectedVersion: 2 };
      expect(
        (await manualInsight("PATCH", insightId, acceptBody, acceptKey))
          .response.status,
      ).toBe(200);
      const unaccepted = await manualInsight("POST", undefined, {
        ...createInsightBody,
        title: "Awaiting separate readiness review",
      });
      expect(unaccepted.response.status).toBe(201);
      const unacceptedId = String(unaccepted.envelope.data.id);
      // CAS is still authoritative when the new execution is admitted.
      const beforeStale = await manualContentSnapshot();
      expect(
        (
          await manualInsight("PATCH", insightId, {
            action: "edit",
            expectedVersion: 999,
            title: "Stale",
            body: createInsightBody.body,
            sources: createInsightBody.sources,
          })
        ).response.status,
      ).toBe(409);
      expect(
        (
          await manualEvidence("PATCH", evidenceId, {
            excerpt: "Stale admitted correction",
            expectedVersion: 999,
          })
        ).response.status,
      ).toBe(409);
      expect(
        (
          await manualInsight("PATCH", insightId, {
            action: "accept",
            expectedVersion: 999,
          })
        ).response.status,
      ).toBe(409);
      expect(await manualContentSnapshot()).toEqual(beforeStale);
      routeState.manualPrivacyReady = false;
      const before = await manualContentSnapshot();
      const replays = [
        await manualEvidence(
          "POST",
          undefined,
          createEvidenceBody,
          createEvidenceKey,
        ),
        await manualEvidence("PATCH", evidenceId, correctBody, correctKey),
        await manualInsight(
          "POST",
          undefined,
          createInsightBody,
          createInsightKey,
        ),
        await manualInsight("PATCH", insightId, editBody, editKey),
        await manualInsight("PATCH", insightId, acceptBody, acceptKey),
      ];
      expect(replays.map((r) => r.response.status)).toEqual([
        201, 200, 201, 200, 200,
      ]);
      expect(replays.slice(0, 2).map((r) => r.envelope.data.id)).toEqual([
        evidenceId,
        evidenceId,
      ]);
      expect(replays.slice(2).map((r) => r.envelope.data.id)).toEqual([
        insightId,
        insightId,
        insightId,
      ]);
      expect(await manualContentSnapshot()).toEqual(before);
      const refused = [
        await manualEvidence("POST", undefined, {
          excerpt: "Refused fresh observation",
        }),
        await manualEvidence("PATCH", evidenceId, {
          excerpt: "Refused correction",
          expectedVersion: 2,
        }),
        await manualInsight("POST", undefined, createInsightBody),
        await manualInsight("PATCH", insightId, {
          ...editBody,
          expectedVersion: 3,
        }),
        await manualInsight("PATCH", unacceptedId, {
          action: "accept",
          expectedVersion: 1,
        }),
        await manualEvidence("PATCH", evidenceId, {
          excerpt: "Stale refused correction",
          expectedVersion: 999,
        }),
      ];
      for (const result of refused)
        expect(result.response.status, JSON.stringify(result.envelope)).toBe(
          503,
        );
      expect(await manualContentSnapshot()).toEqual(before);
      expect(
        (
          await manualEvidence(
            "POST",
            undefined,
            { excerpt: "Changed original intent" },
            createEvidenceKey,
          )
        ).response.status,
      ).toBe(409);
      expect(
        (await manualInsight("GET", insightId)).envelope.data,
      ).toMatchObject({ id: insightId, status: "accepted", version: 3 });
      expect(
        (await manualEvidence("GET", evidenceId)).envelope.data,
      ).toMatchObject({ id: evidenceId, current_revision: 2 });
      const memberId = randomUUID();
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${memberId},${`readiness-member-${memberId}`})`;
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${owner.workspaceId},${memberId})`;
      routeState.actor = { ...owner.actor, userId: memberId } as Actor;
      expect(
        (
          await manualEvidence(
            "POST",
            undefined,
            createEvidenceBody,
            createEvidenceKey,
          )
        ).response.status,
      ).toBe(403);
      expect(
        (await manualInsight("PATCH", insightId, acceptBody, acceptKey))
          .response.status,
      ).toBe(403);
      expect((await manualInsight("GET", insightId)).response.status).toBe(200);
      await h.client`DELETE FROM identity_memberships WHERE workspace_id=${owner.workspaceId} AND user_id=${memberId}`;
      expect((await manualInsight("GET", insightId)).response.status).toBe(404);
      const foreign = await h.ownerFixture();
      routeState.actor = foreign.actor as Actor;
      expect(
        (
          await manualEvidence(
            "POST",
            undefined,
            createEvidenceBody,
            createEvidenceKey,
          )
        ).response.status,
      ).toBe(404);
      routeState.actor = owner.actor as Actor;
      expect(
        (
          await manualInsight("PATCH", insightId, {
            action: "archive",
            expectedVersion: 3,
          })
        ).response.status,
      ).toBe(200);
      const redacted = await manualEvidence("DELETE", evidenceId, {
        expectedVersion: 2,
      });
      expect(redacted.response.status).toBe(200);
      expect(redacted.envelope.data).toMatchObject({
        redacted: true,
        localComplete: true,
      });
      const scrubbed = await manualEvidence(
        "POST",
        undefined,
        createEvidenceBody,
        createEvidenceKey,
      );
      expect(scrubbed.response.status).toBe(409);
      expect(scrubbed.envelope.error.fields).toEqual({ receipt: "redacted" });
      expect(await manualAccountingSnapshot()).toEqual(accounting);
      expect(fetcher).not.toHaveBeenCalled();
    });

    it("pages each insight kind before the mixed cutoff and opens the current older version with independent owner archive", async () => {
      routeState.manualPrivacyReady = true;
      const accounting = await manualAccountingSnapshot();
      const source = await manualEvidence("POST", undefined, observation());
      expect(source.response.status).toBe(201);
      const sourceId = String(source.envelope.data.id);
      const old = await manualInsight("POST", undefined, hypothesis(sourceId));
      const newer = await manualInsight(
        "POST",
        undefined,
        hypothesis(sourceId),
      );
      expect(old.response.status).toBe(201);
      const oldId = String(old.envelope.data.id),
        newId = String(newer.envelope.data.id);
      await h.client`UPDATE intelligence_insights SET created_at=CURRENT_TIMESTAMP-interval '1 second'+CASE WHEN id=${newId}::uuid THEN interval '2 microseconds' ELSE interval '1 microsecond' END WHERE workspace_id=${owner.workspaceId} AND id IN (${oldId}::uuid,${newId}::uuid)`;
      await h.client`INSERT INTO intelligence_insights(workspace_id,kind,title,body,derivation,status) SELECT ${owner.workspaceId}::uuid,'customer','Synthetic newer customer history','Controlled fixture history','manual','draft' FROM generate_series(1,105)`;
      const read = async (query: string, workspaceId = owner.workspaceId) => {
        const route = await import(
          "@/app/api/intelligence/workspaces/[workspaceId]/insights/route"
        );
        const response = await route.GET(
          request(
            `/api/intelligence/workspaces/${workspaceId}/insights${query}`,
          ),
          { params: Promise.resolve({ workspaceId }) },
        );
        return { response, body: await response.json() };
      };
      const legacy = await read("");
      expect(Array.isArray(legacy.body.data)).toBe(true);
      expect(legacy.body.data).toHaveLength(100);
      const first = await read("?view=trend&limit=1");
      expect(first.response.status).toBe(200);
      expect(
        first.body.data.items.map((item: { id: string }) => item.id),
      ).toEqual([newId]);
      expect(first.body.data.items[0]).not.toHaveProperty("cursorTime");
      const cursor = String(first.body.data.nextCursor);
      const next = await read(
        `?view=trend&limit=1&cursor=${encodeURIComponent(cursor)}`,
      );
      expect(
        next.body.data.items.map((item: { id: string }) => item.id),
      ).toEqual([oldId]);
      expect(next.body.data.nextCursor).toBeNull();
      expect(
        (
          await read(
            `?view=customer&limit=1&cursor=${encodeURIComponent(cursor)}`,
          )
        ).response.status,
      ).toBe(422);
      expect(
        (await read(`?view=trend&limit=2&cursor=${encodeURIComponent(cursor)}`))
          .response.status,
      ).toBe(422);
      expect((await read("?view=trend&limit=0")).response.status).toBe(422);
      const customer = await read("?view=customer&limit=1");
      expect(customer.body.data.items).toHaveLength(1);
      expect(customer.body.data.items[0].kind).toBe("customer");
      const changed = {
        ...hypothesis(sourceId),
        title: "Updated older hypothesis",
        body: "Current owner-authored interpretation",
      };
      const { kind: _, ...edit } = changed;
      expect(
        (
          await manualInsight("PATCH", oldId, {
            ...edit,
            action: "edit",
            expectedVersion: 1,
          })
        ).response.status,
      ).toBe(200);
      const detail = await manualInsight("GET", oldId);
      expect(detail.envelope.data).toMatchObject({
        id: oldId,
        version: 2,
        title: changed.title,
      });
      routeState.manualPrivacyReady = false;
      vi.stubEnv("INTELLIGENCE_RESEARCH_HMAC_KEYRING", "");
      vi.stubEnv("INTELLIGENCE_PUBLIC_SOURCE_POLICY_SHA256", "");
      expect(
        (await read(`?view=trend&limit=1&cursor=${encodeURIComponent(cursor)}`))
          .body.data.items[0],
      ).toMatchObject({ id: oldId, version: 2 });
      expect(
        (
          await manualInsight("PATCH", oldId, {
            action: "archive",
            expectedVersion: 1,
          })
        ).response.status,
      ).toBe(409);
      const key = randomUUID(),
        body = { action: "archive", expectedVersion: 2 };
      expect(
        (await manualInsight("PATCH", oldId, body, key)).response.status,
      ).toBe(200);
      expect(
        (await manualInsight("PATCH", oldId, body, key)).response.status,
      ).toBe(200);
      expect(
        (await read(`?view=trend&limit=1&cursor=${encodeURIComponent(cursor)}`))
          .body.data.items,
      ).toEqual([]);
      const foreign = await h.ownerFixture();
      routeState.actor = foreign.actor as Actor;
      expect((await read("?view=trend&limit=1")).response.status).toBe(404);
      expect(
        (
          await read(
            `?view=trend&limit=1&cursor=${encodeURIComponent(cursor)}`,
            foreign.workspaceId,
          )
        ).response.status,
      ).toBe(422);
      routeState.actor = owner.actor as Actor;
      expect(await manualAccountingSnapshot()).toEqual(accounting);
      expect(fetcher).not.toHaveBeenCalled();
    });

    it("reopens older private evidence and insights through independent mixed-history cursors, explicitly reviews corrected citations and preserves selective withdrawal without hidden work", async () => {
      routeState.manualPrivacyReady = true; // Controlled manual prerequisite, never provider activation.
      const accounting = await manualAccountingSnapshot();
      const marker = randomUUID();
      const sourceBody = observation(`Older selected private source ${marker}`);
      const sourceKey = randomUUID();
      const selected = await manualEvidence(
        "POST",
        undefined,
        sourceBody,
        sourceKey,
      );
      const unrelated = await manualEvidence(
        "POST",
        undefined,
        observation(`Unrelated private source ${marker}`),
      );
      expect(selected.response.status).toBe(201);
      expect(unrelated.response.status).toBe(201);
      const sourceId = String(selected.envelope.data.id),
        unrelatedId = String(unrelated.envelope.data.id);
      const insightBody = {
        ...hypothesis(sourceId),
        title: `Older private hypothesis ${marker}`,
        body: `Original owner interpretation ${marker}`,
      };
      const insightKey = randomUUID();
      const created = await manualInsight(
        "POST",
        undefined,
        insightBody,
        insightKey,
      );
      const otherInsight = await manualInsight("POST", undefined, {
        ...hypothesis(unrelatedId),
        title: `Unrelated hypothesis ${marker}`,
      });
      expect(created.response.status).toBe(201);
      expect(otherInsight.response.status).toBe(201);
      const insightId = String(created.envelope.data.id),
        otherInsightId = String(otherInsight.envelope.data.id);

      // Synthetic positions and unrelated rows exercise the mixed recent cutoff only.
      // Actual selected sources, revisions, citations and editorial state came from routes.
      await h.client`UPDATE intelligence_evidence SET created_at=CURRENT_TIMESTAMP-interval '1 second'+CASE WHEN id=${unrelatedId}::uuid THEN interval '2 microseconds' ELSE interval '1 microsecond' END WHERE workspace_id=${owner.workspaceId} AND id IN (${sourceId}::uuid,${unrelatedId}::uuid)`;
      await h.client`UPDATE intelligence_insights SET created_at=CURRENT_TIMESTAMP-interval '1 second'+CASE WHEN id=${otherInsightId}::uuid THEN interval '2 microseconds' ELSE interval '1 microsecond' END WHERE workspace_id=${owner.workspaceId} AND id IN (${insightId}::uuid,${otherInsightId}::uuid)`;
      await h.client`WITH inserted AS (
        INSERT INTO intelligence_evidence(workspace_id,kind,origin,provider,provider_version,external_id)
        SELECT ${owner.workspaceId}::uuid,'manual_customer','provider','tavily','synthetic-combined-pagination-v1',n::text FROM generate_series(1,105) n RETURNING id
      ) INSERT INTO intelligence_evidence_revisions(workspace_id,evidence_id,revision,excerpt,origin,provider,provider_version,source_class)
        SELECT ${owner.workspaceId}::uuid,id,1,'Synthetic unrelated pagination row','provider','tavily','synthetic-combined-pagination-v1','discovered_source' FROM inserted`;
      await h.client`INSERT INTO intelligence_insights(workspace_id,kind,title,body,derivation,status) SELECT ${owner.workspaceId}::uuid,'customer','Synthetic unrelated pagination row','Controlled pagination fixture only','manual','draft' FROM generate_series(1,105)`;
      const recentEvidence = await manualEvidence("GET"),
        recentInsights = await manualInsight("GET");
      expect(recentEvidence.envelope.data).toHaveLength(100);
      expect(recentInsights.envelope.data).toHaveLength(100);
      expect(
        recentEvidence.envelope.data.some(
          (row: { id: string }) => row.id === sourceId,
        ),
      ).toBe(false);
      expect(
        recentInsights.envelope.data.some(
          (row: { id: string }) => row.id === insightId,
        ),
      ).toBe(false);
      const insightHistory = async (cursor?: string) => {
        const route = await import(
          "@/app/api/intelligence/workspaces/[workspaceId]/insights/route"
        );
        const query = new URLSearchParams({ view: "trend", limit: "1" });
        if (cursor) query.set("cursor", cursor);
        const response = await route.GET(
          request(
            `/api/intelligence/workspaces/${owner.workspaceId}/insights?${query}`,
          ),
          { params: Promise.resolve({ workspaceId: owner.workspaceId }) },
        );
        return { response, envelope: await response.json() };
      };
      const firstEvidence = await manualHistory("manual-trends"),
        firstInsight = await insightHistory();
      expect(firstEvidence.response.status).toBe(200);
      expect(firstInsight.response.status).toBe(200);
      expect(
        firstEvidence.envelope.data.items.map((row: { id: string }) => row.id),
      ).toEqual([unrelatedId]);
      expect(
        firstInsight.envelope.data.items.map((row: { id: string }) => row.id),
      ).toEqual([otherInsightId]);
      const evidenceCursor = firstEvidence.envelope.data.nextCursor,
        insightCursor = firstInsight.envelope.data.nextCursor;
      expect(evidenceCursor).toEqual(expect.any(String));
      expect(insightCursor).toEqual(expect.any(String));
      expect(evidenceCursor).not.toBe(insightCursor);
      const olderEvidence = await manualHistory(
          "manual-trends",
          evidenceCursor,
        ),
        olderInsight = await insightHistory(insightCursor);
      expect(
        olderEvidence.envelope.data.items.map((row: { id: string }) => row.id),
      ).toEqual([sourceId]);
      expect(
        olderInsight.envelope.data.items.map((row: { id: string }) => row.id),
      ).toEqual([insightId]);
      expect(olderEvidence.envelope.data.nextCursor).toBeNull();
      expect(olderInsight.envelope.data.nextCursor).toBeNull();
      expect(
        (await manualHistory("manual-trends", insightCursor)).response.status,
      ).toBe(422);
      expect((await insightHistory(evidenceCursor)).response.status).toBe(422);
      expect(
        (await manualEvidence("GET", sourceId)).envelope.data,
      ).toMatchObject({
        id: sourceId,
        current_revision: 1,
        excerpt: sourceBody.excerpt,
      });
      expect(
        (await manualInsight("GET", insightId)).envelope.data,
      ).toMatchObject({
        id: insightId,
        version: 1,
        derivation: "manual",
        status: "draft",
        sources: [{ evidence_id: sourceId, revision: 1 }],
      });

      const { kind: _, ...initialDraft } = insightBody;
      const editKey = randomUUID(),
        edit = {
          ...initialDraft,
          action: "edit",
          expectedVersion: 1,
          title: `Reviewed older hypothesis ${marker}`,
        };
      expect(
        (await manualInsight("PATCH", insightId, edit, editKey)).envelope.data,
      ).toMatchObject({ version: 2, status: "draft" });
      const acceptKey = randomUUID(),
        accept = { action: "accept", expectedVersion: 2 };
      expect(
        (await manualInsight("PATCH", insightId, accept, acceptKey)).envelope
          .data,
      ).toMatchObject({ version: 3, status: "accepted" });
      const settled = await manualContentSnapshot();
      expect(
        (await manualInsight("PATCH", insightId, accept, acceptKey)).response
          .status,
      ).toBe(200);
      expect(
        (await manualInsight("PATCH", insightId, accept)).response.status,
      ).toBe(409);
      expect(await manualContentSnapshot()).toEqual(settled);

      const correction = {
        excerpt: `Corrected selected source ${marker}`,
        referenceUrl: sourceBody.referenceUrl,
        ...correctedTrendWindow,
        limitations: "Corrected bounded manual observation",
        expectedVersion: 1,
      };
      expect(
        (await manualEvidence("PATCH", sourceId, correction)).envelope.data,
      ).toMatchObject({ revision: 2, version: 2 });
      const stale = await manualInsight("GET", insightId);
      expect(stale.envelope.data).toMatchObject({
        status: "stale",
        version: 4,
        sources: [{ evidence_id: sourceId, revision: 1 }],
      });
      const refusedBefore = await manualContentSnapshot();
      expect(
        (
          await manualInsight("PATCH", insightId, {
            action: "accept",
            expectedVersion: 4,
          })
        ).response.status,
      ).toBe(409);
      expect(
        (
          await manualInsight("PATCH", insightId, {
            ...edit,
            expectedVersion: 4,
          })
        ).response.status,
      ).toBe(409);
      expect(await manualContentSnapshot()).toEqual(refusedBefore);
      // The old page is a locator; deliberate exact GET supplies the revision reselected below.
      const exact = await manualEvidence("GET", sourceId);
      expect(exact.envelope.data).toMatchObject({
        id: sourceId,
        current_revision: 2,
        excerpt: correction.excerpt,
      });
      const reviewed = {
        ...edit,
        expectedVersion: 4,
        ...correctedTrendWindow,
        body: `Explicit corrected-source interpretation ${marker}`,
        sources: [
          {
            evidenceId: sourceId,
            revision: exact.envelope.data.current_revision,
          },
        ],
      };
      const reviewedKey = randomUUID();
      expect(
        (await manualInsight("PATCH", insightId, reviewed, reviewedKey))
          .envelope.data,
      ).toMatchObject({ status: "draft", version: 5 });
      const reviewedAcceptKey = randomUUID(),
        reviewedAccept = { action: "accept", expectedVersion: 5 };
      expect(
        (
          await manualInsight(
            "PATCH",
            insightId,
            reviewedAccept,
            reviewedAcceptKey,
          )
        ).envelope.data,
      ).toMatchObject({ status: "accepted", version: 6 });
      const healthy = (await manualInsight("GET", insightId)).envelope.data;
      expect(healthy.sources).toEqual([{ evidence_id: sourceId, revision: 2 }]);
      expect(
        (await insightHistory(insightCursor)).envelope.data.items[0],
      ).toMatchObject({ id: insightId, version: 6, status: "accepted" });

      // Unrelated correction, due lifetime and removal cannot withdraw the selected healthy claim.
      expect(
        (
          await manualEvidence("PATCH", unrelatedId, {
            excerpt: `Corrected unrelated source ${marker}`,
            ...correctedTrendWindow,
            limitations: "Unrelated correction",
            expectedVersion: 1,
          })
        ).response.status,
      ).toBe(200);
      expect(
        (await manualInsight("GET", otherInsightId)).envelope.data.status,
      ).toBe("stale");
      expect((await manualInsight("GET", insightId)).envelope.data).toEqual(
        healthy,
      );
      // Explicit clock-only due fixture; GET must project withholding, never perform purge writes.
      await h.client`UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '365 days 1 second' WHERE workspace_id=${owner.workspaceId} AND evidence_id=${unrelatedId} AND revision=1`;
      const beforeExpiryRead = await manualContentSnapshot();
      expect(
        (await manualEvidence("GET", unrelatedId)).envelope.data,
      ).toMatchObject({ id: unrelatedId, expired: true });
      expect(
        (await manualInsight("GET", otherInsightId)).envelope.data,
      ).toMatchObject({ id: otherInsightId, expired: true });
      expect((await manualInsight("GET", insightId)).envelope.data).toEqual(
        healthy,
      );
      expect(await manualContentSnapshot()).toEqual(beforeExpiryRead);
      routeState.manualPrivacyReady = false;
      vi.stubEnv("INTELLIGENCE_RESEARCH_HMAC_KEYRING", "");
      vi.stubEnv("INTELLIGENCE_PUBLIC_SOURCE_POLICY_SHA256", "");
      const unavailableBefore = await manualContentSnapshot();
      expect(
        (
          await manualInsight(
            "PATCH",
            insightId,
            reviewedAccept,
            reviewedAcceptKey,
          )
        ).response.status,
      ).toBe(200);
      expect(
        (
          await manualInsight("PATCH", insightId, {
            ...reviewed,
            expectedVersion: 6,
          })
        ).response.status,
      ).toBe(503);
      expect(
        (
          await manualEvidence("PATCH", sourceId, {
            ...correction,
            expectedVersion: 2,
          })
        ).response.status,
      ).toBe(503);
      expect(
        (await manualInsight("POST", undefined, insightBody)).response.status,
      ).toBe(503);
      expect(
        (await manualHistory("manual-trends", evidenceCursor)).response.status,
      ).toBe(200);
      expect((await insightHistory(insightCursor)).response.status).toBe(200);
      expect(await manualContentSnapshot()).toEqual(unavailableBefore);
      expect(
        (await manualEvidence("DELETE", unrelatedId, { expectedVersion: 2 }))
          .response.status,
      ).toBe(200);
      expect((await manualEvidence("GET", unrelatedId)).response.status).toBe(
        404,
      );
      expect((await manualInsight("GET", otherInsightId)).response.status).toBe(
        404,
      );
      expect((await manualInsight("GET", insightId)).envelope.data).toEqual(
        healthy,
      );

      await h.client`UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '365 days 1 second' WHERE workspace_id=${owner.workspaceId} AND evidence_id=${sourceId} AND revision=1`;
      const dueBefore = await manualContentSnapshot();
      const dueReads = [
        await manualEvidence("GET", sourceId),
        await manualInsight("GET", insightId),
        await manualHistory("manual-trends", evidenceCursor),
        await insightHistory(insightCursor),
        await manualEvidence("POST", undefined, sourceBody, sourceKey),
        await manualInsight("POST", undefined, insightBody, insightKey),
      ];
      expect(dueReads.map((read) => read.response.status)).toEqual([
        200, 200, 200, 200, 201, 201,
      ]);
      const expiredSource = { id: sourceId, version: 2, expired: true };
      const expiredInsight = { id: insightId, version: 6, expired: true };
      expect(dueReads[0].envelope.data).toMatchObject(expiredSource);
      expect(dueReads[1].envelope.data).toMatchObject(expiredInsight);
      expect(dueReads[2].envelope.data.items).toMatchObject([expiredSource]);
      expect(dueReads[3].envelope.data.items).toMatchObject([expiredInsight]);
      expect(dueReads[4].envelope.data).toEqual(dueReads[0].envelope.data);
      expect(dueReads[5].envelope.data).toEqual(dueReads[1].envelope.data);
      for (const result of dueReads)
        for (const privateText of [
          sourceBody.excerpt,
          correction.excerpt,
          insightBody.title,
          insightBody.body,
          edit.title,
          reviewed.body,
        ])
          expect(JSON.stringify(result.envelope)).not.toContain(privateText);
      expect(await manualContentSnapshot()).toEqual(dueBefore);
      expect(
        (await manualEvidence("DELETE", sourceId, { expectedVersion: 1 }))
          .response.status,
      ).toBe(409);
      const removeKey = randomUUID(),
        removeBody = { expectedVersion: 2 };
      const removed = await manualEvidence(
        "DELETE",
        sourceId,
        removeBody,
        removeKey,
      );
      expect(removed.response.status).toBe(200);
      const removal = {
        id: sourceId,
        redacted: true,
        localComplete: true,
        pendingDestinations: ["planning"],
      };
      expect(removed.envelope.data).toEqual(removal);
      const removedSnapshot = await manualContentSnapshot();
      const replay = await manualEvidence(
        "DELETE",
        sourceId,
        removeBody,
        removeKey,
      );
      expect(replay.response.status).toBe(200);
      // Replays also identify the content-free archival receipt.
      expect(replay.envelope.data).toEqual({
        ...removal,
        version: 3,
        outcome: "archived",
      });
      expect((await manualEvidence("GET", sourceId)).response.status).toBe(404);
      expect((await manualInsight("GET", insightId)).response.status).toBe(404);
      expect(
        (await manualHistory("manual-trends", evidenceCursor)).envelope.data
          .items,
      ).toEqual([]);
      expect((await insightHistory(insightCursor)).envelope.data.items).toEqual(
        [],
      );
      const revokedReceipts = [
        await manualEvidence("POST", undefined, sourceBody, sourceKey),
        await manualInsight("POST", undefined, insightBody, insightKey),
        await manualInsight("PATCH", insightId, reviewed, reviewedKey),
        await manualInsight(
          "PATCH",
          insightId,
          reviewedAccept,
          reviewedAcceptKey,
        ),
      ];
      for (const result of revokedReceipts) {
        expect(result.response.status).toBe(409);
        expect(result.envelope.error.fields).toEqual({ receipt: "redacted" });
      }
      expect(await manualContentSnapshot()).toEqual(removedSnapshot);
      expect(
        JSON.stringify({
          removed: removed.envelope,
          replay: replay.envelope,
          revoked: revokedReceipts.map((r) => r.envelope),
        }),
      ).not.toContain(marker);
      const capabilities = await import(
        "@/app/api/intelligence/workspaces/[workspaceId]/capabilities/route"
      );
      const cap = await capabilities.GET(
        request(
          `/api/intelligence/workspaces/${owner.workspaceId}/capabilities`,
        ),
        { params: Promise.resolve({ workspaceId: owner.workspaceId }) },
      );
      expect((await cap.json()).data.research).toMatchObject({
        analysis: false,
        privateClaimSharing: false,
      });
      expect((await admit(randomUUID(), "customer_analysis")).status).toBe(503);
      expect(await manualAccountingSnapshot()).toEqual(accounting);
      expect(fetcher).not.toHaveBeenCalled();
    }, 60_000);

    it("withholds due manual content before cleanup while preserving content-free exact removal and replay", async () => {
      routeState.manualPrivacyReady = true;
      const accounting = await manualAccountingSnapshot();
      const body = {
        excerpt: `Private due source ${randomUUID()}`,
        referenceUrl: "https://example.test/private-due",
      };
      const evidenceKey = randomUUID();
      const source = await manualEvidence("POST", undefined, body, evidenceKey);
      expect(source.response.status).toBe(201);
      const id = String(source.envelope.data.id);
      const insightBody = {
        kind: "customer",
        title: "Private due interpretation",
        body: "Private derived content",
        sources: [{ evidenceId: id, revision: 1 }],
      };
      const insightKey = randomUUID();
      const insight = await manualInsight(
        "POST",
        undefined,
        insightBody,
        insightKey,
      );
      expect(insight.response.status).toBe(201);
      const insightId = String(insight.envelope.data.id);
      await h.client`UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '365 days 1 second' WHERE workspace_id=${owner.workspaceId} AND evidence_id=${id}`;
      const beforeReads = await manualContentSnapshot();
      const detail = await manualEvidence("GET", id);
      expect(detail.response.status).toBe(200);
      expect(detail.envelope.data).toMatchObject({
        id,
        version: 1,
        current_revision: 1,
        expired: true,
      });
      for (const read of [
        detail,
        await manualEvidence("GET"),
        await manualHistory("manual"),
        await manualEvidence("POST", undefined, body, evidenceKey),
      ]) {
        expect(JSON.stringify(read.envelope)).not.toContain(body.excerpt);
        expect(JSON.stringify(read.envelope)).not.toContain(body.referenceUrl);
      }
      const derived = await manualInsight("GET", insightId);
      expect(derived.envelope.data).toMatchObject({
        id: insightId,
        version: 1,
        expired: true,
      });
      for (const read of [
        derived,
        await manualInsight("GET"),
        await manualInsight("POST", undefined, insightBody, insightKey),
      ]) {
        expect(JSON.stringify(read.envelope)).not.toContain(insightBody.title);
        expect(JSON.stringify(read.envelope)).not.toContain(insightBody.body);
      }
      expect(await manualContentSnapshot()).toEqual(beforeReads);
      routeState.manualPrivacyReady = false;
      const archiveKey = randomUUID();
      expect(
        (
          await manualInsight(
            "PATCH",
            insightId,
            { action: "archive", expectedVersion: 1 },
            archiveKey,
          )
        ).response.status,
      ).toBe(200);
      expect(
        (
          await manualInsight(
            "PATCH",
            insightId,
            { action: "archive", expectedVersion: 1 },
            archiveKey,
          )
        ).response.status,
      ).toBe(200);
      expect(
        (await manualEvidence("DELETE", id, { expectedVersion: 2 })).response
          .status,
      ).toBe(409);
      const removeKey = randomUUID();
      const removed = await manualEvidence(
        "DELETE",
        id,
        { expectedVersion: 1 },
        removeKey,
      );
      expect(removed.envelope.data).toMatchObject({
        redacted: true,
        localComplete: true,
      });
      expect(
        (await manualEvidence("DELETE", id, { expectedVersion: 1 }, removeKey))
          .response.status,
      ).toBe(200);
      expect((await manualEvidence("GET", id)).response.status).toBe(404);
      expect(await manualAccountingSnapshot()).toEqual(accounting);
      expect(fetcher).not.toHaveBeenCalled();
    });

    it("refuses fresh insight use and evidence renewal when the original retained capture or insight lifetime is due", async () => {
      routeState.manualPrivacyReady = true;
      const accounting = await manualAccountingSnapshot();
      const source = await manualEvidence("POST", undefined, {
        excerpt: `Original retention source ${randomUUID()}`,
      });
      const evidenceId = String(source.envelope.data.id);
      const insightBody = {
        kind: "customer",
        title: "Current interpretation",
        body: "Current private claim",
        sources: [{ evidenceId, revision: 1 }],
      };
      const created = await manualInsight("POST", undefined, insightBody);
      const insightId = String(created.envelope.data.id);
      // A genuine correction cannot renew the oldest retained capture.
      expect(
        (
          await manualEvidence("PATCH", evidenceId, {
            expectedVersion: 1,
            excerpt: "Fresh corrected source",
          })
        ).response.status,
      ).toBe(200);
      await h.client`UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '365 days 1 second' WHERE workspace_id=${owner.workspaceId} AND evidence_id=${evidenceId} AND revision=1`;
      const before = await manualContentSnapshot();
      expect(
        (
          await manualInsight("POST", undefined, {
            ...insightBody,
            sources: [{ evidenceId, revision: 2 }],
          })
        ).response.status,
      ).toBe(409);
      expect(
        (
          await manualInsight("PATCH", insightId, {
            action: "edit",
            expectedVersion: 1,
            title: "Renewed",
            body: "Renewed claim",
            sources: [{ evidenceId, revision: 2 }],
          })
        ).response.status,
      ).toBe(409);
      expect(
        (
          await manualInsight("PATCH", insightId, {
            action: "accept",
            expectedVersion: 1,
          })
        ).response.status,
      ).toBe(409);
      expect(
        (
          await manualEvidence("PATCH", evidenceId, {
            expectedVersion: 2,
            excerpt: "Forbidden lifetime renewal",
          })
        ).response.status,
      ).toBe(409);
      expect(await manualContentSnapshot()).toEqual(before);
      const healthy = await manualEvidence("POST", undefined, {
        excerpt: `Healthy independent source ${randomUUID()}`,
      });
      const healthyBody = {
        ...insightBody,
        sources: [
          { evidenceId: String(healthy.envelope.data.id), revision: 1 },
        ],
      };
      const old = await manualInsight("POST", undefined, healthyBody);
      const oldId = String(old.envelope.data.id);
      await h.client`UPDATE intelligence_insights SET created_at=CURRENT_TIMESTAMP-interval '365 days 1 second' WHERE workspace_id=${owner.workspaceId} AND id=${oldId}`;
      const oldBefore = await manualContentSnapshot();
      expect(
        (
          await manualInsight("PATCH", oldId, {
            action: "accept",
            expectedVersion: 1,
          })
        ).response.status,
      ).toBe(409);
      expect(
        (
          await manualInsight("PATCH", oldId, {
            title: healthyBody.title,
            body: healthyBody.body,
            sources: healthyBody.sources,
            action: "edit",
            expectedVersion: 1,
          })
        ).response.status,
      ).toBe(409);
      expect(await manualContentSnapshot()).toEqual(oldBefore);
      const current = await manualInsight("POST", undefined, healthyBody);
      expect(
        (
          await manualInsight("PATCH", String(current.envelope.data.id), {
            action: "accept",
            expectedVersion: 1,
          })
        ).response.status,
      ).toBe(200);
      expect(await manualAccountingSnapshot()).toEqual(accounting);
      expect(fetcher).not.toHaveBeenCalled();
    });

    const trendWindow = {
      windowStart: "2026-01-01T00:00:00.000Z",
      windowEnd: "2026-01-07T23:59:59.000Z",
    };
    const correctedTrendWindow = {
      windowStart: "2026-01-02T00:00:00.000Z",
      windowEnd: "2026-01-08T23:59:59.000Z",
    };
    const observation = (
      excerpt = `Controlled private trend ${randomUUID()}`,
    ) => ({
      kind: "trend_source",
      sourceClass: "manual_observation",
      excerpt,
      referenceUrl: "https://example.test/private-observation",
      observedAt: "2026-01-03T12:00:00.000Z",
      ...trendWindow,
      limitations:
        "A bounded owner observation, not a verified population trend.",
    });
    const hypothesis = (evidenceId: string, revision = 1) => ({
      kind: "trend",
      title: "Controlled manual trend hypothesis",
      body: "Owner interpretation of the selected exact observation.",
      sources: [{ evidenceId, revision }],
      ...trendWindow,
      limitations:
        "Small self-selected observations; no quantitative verification.",
      method: "Explicit owner notes, not provider synthesis.",
      sampleCount: 5,
    });
    function assertTrendFields(
      value: Record<string, unknown>,
      expected: { windowStart: string; windowEnd: string; limitations: string },
    ) {
      for (const field of ["windowStart", "windowEnd"] as const) {
        expect(value[field]).toEqual(expect.any(String));
        expect(Date.parse(String(value[field]))).toBe(
          Date.parse(expected[field]),
        );
      }
      expect(value.limitations).toBe(expected.limitations);
      expect(value).not.toHaveProperty("window_start");
      expect(value).not.toHaveProperty("window_end");
    }
    async function manualHistory(
      view: "manual" | "manual-trends",
      cursor?: string,
      workspaceId = owner.workspaceId,
    ) {
      const route = await import(
        "@/app/api/intelligence/workspaces/[workspaceId]/evidence/route"
      );
      const query = new URLSearchParams({ view, limit: "1" });
      if (cursor) query.set("cursor", cursor);
      const response = await route.GET(
        request(
          `/api/intelligence/workspaces/${workspaceId}/evidence?${query}`,
        ),
        { params: Promise.resolve({ workspaceId }) },
      );
      return { response, envelope: await response.json() };
    }

    it("persists the private manual trend lifecycle with exact metadata, editorial review and explicit revision reselection", async () => {
      routeState.manualPrivacyReady = true;
      const accounting = await manualAccountingSnapshot();
      const body = observation(),
        createKey = randomUUID();
      const created = await manualEvidence("POST", undefined, body, createKey);
      expect(created.response.status, JSON.stringify(created.envelope)).toBe(
        201,
      );
      const evidenceId = String(created.envelope.data.id);
      expect(created.envelope.data).toMatchObject({
        kind: "trend_source",
        sourceClass: "manual_observation",
        origin: "manual",
        revision: 1,
        version: 1,
        verified: false,
      });
      assertTrendFields(created.envelope.data, body);
      const replay = await manualEvidence("POST", undefined, body, createKey);
      expect(replay.response.status).toBe(201);
      expect(replay.envelope.data.id).toBe(evidenceId);
      assertTrendFields(replay.envelope.data, body);
      expect(
        (
          await manualEvidence(
            "POST",
            undefined,
            { ...body, limitations: "Different reviewed intent" },
            createKey,
          )
        ).response.status,
      ).toBe(409);
      assertTrendFields(
        (await manualEvidence("GET", evidenceId)).envelope.data,
        body,
      );
      const legacy = await manualEvidence("POST", undefined, {
        excerpt: "Legacy customer shape stays supported",
      });
      expect(legacy.response.status).toBe(201);
      expect(legacy.envelope.data).toMatchObject({
        kind: "manual_customer",
        sourceClass: "manual_observation",
      });
      const draftBody = hypothesis(evidenceId),
        draftKey = randomUUID();
      const draft = await manualInsight("POST", undefined, draftBody, draftKey);
      expect(draft.response.status).toBe(201);
      const insightId = String(draft.envelope.data.id);
      expect(draft.envelope.data).toMatchObject({
        kind: "trend",
        derivation: "manual",
        status: "draft",
        version: 1,
        method: draftBody.method,
        sampleCount: 5,
      });
      assertTrendFields(draft.envelope.data, draftBody);
      const draftReplay = await manualInsight(
        "POST",
        undefined,
        draftBody,
        draftKey,
      );
      expect(draftReplay.response.status).toBe(201);
      assertTrendFields(draftReplay.envelope.data, draftBody);
      expect(
        (
          await manualInsight(
            "POST",
            undefined,
            { ...draftBody, sampleCount: 6 },
            draftKey,
          )
        ).response.status,
      ).toBe(409);
      const accepted = await manualInsight("PATCH", insightId, {
        action: "accept",
        expectedVersion: 1,
      });
      expect(accepted.response.status).toBe(200);
      expect(accepted.envelope.data).toMatchObject({
        status: "accepted",
        version: 2,
      });
      const correction = {
        excerpt: "Explicitly corrected private observation",
        referenceUrl: body.referenceUrl,
        observedAt: "2026-01-04T12:00:00.000Z",
        ...correctedTrendWindow,
        limitations: "Corrected bounded observation; source remains manual.",
        expectedVersion: 1,
      };
      const correctionKey = randomUUID();
      const corrected = await manualEvidence(
        "PATCH",
        evidenceId,
        correction,
        correctionKey,
      );
      expect(corrected.response.status).toBe(200);
      expect(corrected.envelope.data).toMatchObject({
        sourceClass: "manual_observation",
        origin: "manual",
        revision: 2,
        version: 2,
        verified: false,
      });
      assertTrendFields(corrected.envelope.data, correction);
      const correctedReplay = await manualEvidence(
        "PATCH",
        evidenceId,
        correction,
        correctionKey,
      );
      expect(correctedReplay.response.status).toBe(200);
      assertTrendFields(correctedReplay.envelope.data, correction);
      const stale = await manualInsight("GET", insightId);
      expect(stale.envelope.data).toMatchObject({
        status: "stale",
        version: 3,
        sources: [{ evidence_id: evidenceId, revision: 1 }],
      });
      expect(
        (
          await manualInsight("PATCH", insightId, {
            action: "accept",
            expectedVersion: 3,
          })
        ).response.status,
      ).toBe(409);
      const replacement = {
        action: "edit",
        expectedVersion: 3,
        title: "Explicit reviewed new hypothesis",
        body: "Revised owner interpretation",
        sources: [{ evidenceId, revision: 2 }],
        ...correctedTrendWindow,
        limitations:
          "Owner explicitly reselected the corrected source; still unverified.",
      };
      expect(
        (
          await manualInsight("PATCH", insightId, {
            ...replacement,
            sources: [{ evidenceId, revision: 1 }],
          })
        ).response.status,
      ).toBe(409);
      const editKey = randomUUID();
      const edited = await manualInsight(
        "PATCH",
        insightId,
        replacement,
        editKey,
      );
      expect(edited.response.status).toBe(200);
      expect(edited.envelope.data).toMatchObject({
        status: "draft",
        version: 4,
        method: null,
        sampleCount: null,
      });
      assertTrendFields(edited.envelope.data, replacement);
      expect(
        (await manualInsight("PATCH", insightId, replacement, editKey)).response
          .status,
      ).toBe(200);
      const editedRead = await manualInsight("GET", insightId);
      assertTrendFields(editedRead.envelope.data, replacement);
      expect(editedRead.envelope.data).toMatchObject({
        method: null,
        sampleCount: null,
        sources: [{ evidence_id: evidenceId, revision: 2 }],
      });
      const list = await manualInsight("GET");
      assertTrendFields(
        list.envelope.data.find((row: { id: string }) => row.id === insightId),
        replacement,
      );
      expect(
        (
          await manualInsight("PATCH", insightId, {
            action: "accept",
            expectedVersion: 4,
          })
        ).envelope.data,
      ).toMatchObject({ status: "accepted", version: 5 });
      routeState.actor = {
        ...owner.actor,
        sessionId: "reopened-private-trend-session",
      } as Actor;
      assertTrendFields(
        (await manualInsight("GET", insightId)).envelope.data,
        replacement,
      );
      expect(
        (
          await manualInsight("PATCH", insightId, {
            action: "archive",
            expectedVersion: 5,
          })
        ).response.status,
      ).toBe(200);
      expect(
        (await manualInsight("GET", insightId)).envelope.data,
      ).toMatchObject({ status: "archived", version: 6 });
      expect(
        (await manualInsight("GET")).envelope.data.some(
          (row: { id: string }) => row.id === insightId,
        ),
      ).toBe(false);
      expect(await manualAccountingSnapshot()).toEqual(accounting);
      expect(fetcher).not.toHaveBeenCalled();
    }, 60_000);

    it("isolates manual trend history and rejects invalid classification, windows and exact citation combinations atomically", async () => {
      routeState.manualPrivacyReady = true;
      const accounting = await manualAccountingSnapshot();
      const legacy = await manualEvidence("POST", undefined, {
        excerpt: "Legacy customer history",
      });
      const review = await manualEvidence("POST", undefined, {
        kind: "manual_customer",
        sourceClass: "manual_review",
        excerpt: "Explicit actual owner-entered review",
      });
      expect([legacy.response.status, review.response.status]).toEqual([
        201, 201,
      ]);
      const trendIds: string[] = [];
      const body = observation();
      for (let index = 0; index < 3; index++) {
        const response = await manualEvidence("POST", undefined, {
          ...body,
          excerpt: `Controlled trend history ${index}`,
        });
        expect(response.response.status).toBe(201);
        trendIds.push(String(response.envelope.data.id));
      }
      await h.client`UPDATE intelligence_evidence SET created_at=CURRENT_TIMESTAMP-interval '1 second'+CASE WHEN id=${trendIds[0]}::uuid THEN interval '1 microsecond' WHEN id=${trendIds[1]}::uuid THEN interval '2 microseconds' ELSE interval '3 microseconds' END WHERE workspace_id=${owner.workspaceId}::uuid AND id IN (${trendIds[0]}::uuid,${trendIds[1]}::uuid,${trendIds[2]}::uuid)`;
      // Controlled discovery metadata only: this is not manual evidence, even
      // though the existing provider evidence kind is also trend_source.
      await h.client`WITH head AS (INSERT INTO intelligence_evidence(workspace_id,kind,origin,provider,provider_version,external_id) VALUES(${owner.workspaceId},'trend_source','provider','tavily','controlled-trend-history-v1',${randomUUID()}) RETURNING id) INSERT INTO intelligence_evidence_revisions(workspace_id,evidence_id,revision,excerpt,origin,source_class,provider,provider_version) SELECT ${owner.workspaceId},id,1,'Controlled discovery, not a manual observation','provider','discovered_source','tavily','controlled-trend-history-v1' FROM head`;
      const first = await manualHistory("manual-trends");
      expect(first.response.status).toBe(200);
      expect(
        first.envelope.data.items.map((row: { id: string }) => row.id),
      ).toEqual([trendIds[2]]);
      assertTrendFields(first.envelope.data.items[0], body);
      const cursor = String(first.envelope.data.nextCursor);
      const replay = await manualHistory("manual-trends", cursor);
      expect(replay.response.status).toBe(200);
      expect(
        replay.envelope.data.items.map((row: { id: string }) => row.id),
      ).toEqual([trendIds[1]]);
      const replayAgain = await manualHistory("manual-trends", cursor);
      expect(replayAgain.envelope.data).toEqual(replay.envelope.data);
      const last = await manualHistory(
        "manual-trends",
        String(replay.envelope.data.nextCursor),
      );
      expect(
        last.envelope.data.items.map((row: { id: string }) => row.id),
      ).toEqual([trendIds[0]]);
      expect(last.envelope.data.nextCursor).toBeNull();
      const ordinary = await manualHistory("manual");
      expect(ordinary.response.status).toBe(200);
      expect(ordinary.envelope.data.items[0].kind).toBe("manual_customer");
      expect(ordinary.envelope.data.nextCursor).toEqual(expect.any(String));
      expect((await manualHistory("manual", cursor)).response.status).toBe(422);
      expect(
        (
          await manualHistory(
            "manual-trends",
            String(ordinary.envelope.data.nextCursor),
          )
        ).response.status,
      ).toBe(422);
      const before = await manualContentSnapshot();
      const invalid: Array<[Record<string, unknown>, number]> = [
        [{ ...body, kind: "competitor_ad" }, 400],
        [{ ...body, sourceClass: "manual_review" }, 422],
        [{ ...body, sourceClass: "discovered_source" }, 400],
        [{ ...body, origin: "provider" }, 400],
        [{ ...body, provider: "tavily" }, 400],
        [{ ...body, kind: undefined }, 422],
        [{ ...body, sourceClass: undefined }, 422],
        [{ ...body, windowStart: undefined }, 422],
        [{ ...body, windowEnd: undefined }, 422],
        [{ ...body, windowStart: null }, 422],
        [{ ...body, windowStart: "not-a-date" }, 400],
        [
          { ...body, windowStart: body.windowEnd, windowEnd: body.windowStart },
          422,
        ],
        [{ ...body, windowEnd: "2999-01-01T00:00:00.000Z" }, 422],
        [{ ...body, limitations: "   " }, 400],
        [{ ...body, limitations: "x".repeat(2001) }, 400],
      ];
      for (const [input, status] of invalid)
        expect(
          (await manualEvidence("POST", undefined, input)).response.status,
          JSON.stringify(input),
        ).toBe(status);
      for (const classification of [
        { kind: "manual_customer" },
        { sourceClass: "manual_review" },
      ]) {
        const result = await manualEvidence("PATCH", trendIds[0], {
          excerpt: "Attempted reclassification",
          ...trendWindow,
          limitations: body.limitations,
          expectedVersion: 1,
          ...classification,
        });
        expect(result.response.status).toBe(400);
      }
      const insight = hypothesis(trendIds[0]);
      const invalidInsights: Array<[Record<string, unknown>, number]> = [
        [{ ...insight, windowStart: undefined }, 422],
        [{ ...insight, windowEnd: undefined }, 422],
        [{ ...insight, windowEnd: null }, 422],
        [
          {
            ...insight,
            windowStart: insight.windowEnd,
            windowEnd: insight.windowStart,
          },
          422,
        ],
        [{ ...insight, windowEnd: "2999-01-01T00:00:00.000Z" }, 422],
        [{ ...insight, limitations: undefined }, 422],
        [{ ...insight, limitations: "" }, 400],
        [{ ...insight, method: " " }, 400],
        [{ ...insight, sampleCount: 0 }, 400],
        [{ ...insight, sampleCount: 1.5 }, 400],
        [{ ...insight, sampleCount: 1_000_001 }, 400],
        [
          { ...insight, sources: [insight.sources[0], insight.sources[0]] },
          422,
        ],
      ];
      for (const [input, status] of invalidInsights)
        expect(
          (await manualInsight("POST", undefined, input)).response.status,
          JSON.stringify(input),
        ).toBe(status);
      expect(
        (
          await manualInsight("POST", undefined, {
            ...insight,
            sources: [{ evidenceId: trendIds[0], revision: 99 }],
          })
        ).response.status,
      ).toBe(409);
      expect(await manualContentSnapshot()).toEqual(before);
      const foreign = await h.ownerFixture();
      routeState.actor = foreign.actor as Actor;
      const foreignEvidence = await manualEvidence(
        "POST",
        undefined,
        observation("Foreign private trend"),
        randomUUID(),
        foreign.workspaceId,
      );
      expect(foreignEvidence.response.status).toBe(201);
      routeState.actor = owner.actor as Actor;
      expect(
        (await manualHistory("manual-trends", cursor, foreign.workspaceId))
          .response.status,
      ).toBe(404);
      expect(
        (
          await manualInsight("POST", undefined, {
            ...insight,
            sources: [
              { evidenceId: foreignEvidence.envelope.data.id, revision: 1 },
            ],
          })
        ).response.status,
      ).toBe(409);
      expect(await manualContentSnapshot()).toEqual(before);
      expect(await manualAccountingSnapshot()).toEqual(accounting);
      expect(fetcher).not.toHaveBeenCalled();
    }, 60_000);

    it("keeps private trend recovery available after privacy loss and erases every retained metadata revision without resurrection", async () => {
      routeState.manualPrivacyReady = true;
      const accounting = await manualAccountingSnapshot();
      const marker = randomUUID();
      const body = {
        ...observation(`Private original excerpt ${marker}`),
        limitations: `Private original limitation ${marker}`,
      };
      const createKey = randomUUID(),
        created = await manualEvidence("POST", undefined, body, createKey);
      expect(created.response.status).toBe(201);
      const evidenceId = String(created.envelope.data.id);
      const correction = {
        excerpt: `Private corrected excerpt ${marker}`,
        referenceUrl: body.referenceUrl,
        observedAt: "2026-01-04T12:00:00.000Z",
        ...correctedTrendWindow,
        limitations: `Private corrected limitation ${marker}`,
        expectedVersion: 1,
      };
      const correctKey = randomUUID();
      expect(
        (await manualEvidence("PATCH", evidenceId, correction, correctKey))
          .response.status,
      ).toBe(200);
      const insightBody = {
        ...hypothesis(evidenceId, 2),
        ...correctedTrendWindow,
        title: `Private hypothesis ${marker}`,
        body: `Private interpretation ${marker}`,
        limitations: `Private hypothesis limitation ${marker}`,
        method: `Private owner method ${marker}`,
      };
      const insightKey = randomUUID(),
        draft = await manualInsight("POST", undefined, insightBody, insightKey);
      expect(draft.response.status).toBe(201);
      const insightId = String(draft.envelope.data.id);
      const acceptKey = randomUUID();
      expect(
        (
          await manualInsight(
            "PATCH",
            insightId,
            { action: "accept", expectedVersion: 1 },
            acceptKey,
          )
        ).response.status,
      ).toBe(200);
      const unaccepted = await manualInsight("POST", undefined, {
        ...insightBody,
        title: "Separate unaccepted private hypothesis",
      });
      expect(unaccepted.response.status).toBe(201);
      const unacceptedId = String(unaccepted.envelope.data.id);
      const storedMetadata = JSON.stringify({
        receipts: await manualReceipts(),
        audit:
          await h.client`SELECT metadata FROM identity_audit_events WHERE workspace_id=${owner.workspaceId}`,
      });
      for (const value of [
        body.excerpt,
        body.limitations,
        correction.excerpt,
        correction.limitations,
        insightBody.title,
        insightBody.body,
        insightBody.limitations,
        insightBody.method,
      ])
        expect(storedMetadata).not.toContain(value);
      for (const field of [
        "windowStart",
        "windowEnd",
        "limitations",
        "method",
        "sampleCount",
      ])
        expect(storedMetadata).not.toContain(`"${field}"`);
      routeState.manualPrivacyReady = false;
      const before = await manualContentSnapshot();
      const exactCreate = await manualEvidence(
        "POST",
        undefined,
        body,
        createKey,
      );
      expect(exactCreate.response.status).toBe(201);
      assertTrendFields(exactCreate.envelope.data, correction);
      const exactCorrect = await manualEvidence(
        "PATCH",
        evidenceId,
        correction,
        correctKey,
      );
      expect(exactCorrect.response.status).toBe(200);
      assertTrendFields(exactCorrect.envelope.data, correction);
      const exactInsight = await manualInsight(
        "POST",
        undefined,
        insightBody,
        insightKey,
      );
      expect(exactInsight.response.status).toBe(201);
      assertTrendFields(exactInsight.envelope.data, insightBody);
      expect(
        (
          await manualInsight(
            "PATCH",
            insightId,
            { action: "accept", expectedVersion: 1 },
            acceptKey,
          )
        ).response.status,
      ).toBe(200);
      const refused = [
        await manualEvidence(
          "POST",
          undefined,
          observation("Refused fresh trend"),
        ),
        await manualEvidence("PATCH", evidenceId, {
          ...correction,
          expectedVersion: 2,
        }),
        await manualInsight("POST", undefined, insightBody),
        await manualInsight("PATCH", insightId, {
          action: "edit",
          expectedVersion: 2,
          title: insightBody.title,
          body: insightBody.body,
          sources: insightBody.sources,
          ...correctedTrendWindow,
          limitations: insightBody.limitations,
        }),
        await manualInsight("PATCH", unacceptedId, {
          action: "accept",
          expectedVersion: 1,
        }),
      ];
      expect(refused.map((result) => result.response.status)).toEqual([
        503, 503, 503, 503, 503,
      ]);
      expect(await manualContentSnapshot()).toEqual(before);
      assertTrendFields(
        (await manualEvidence("GET", evidenceId)).envelope.data,
        correction,
      );
      expect(
        (
          await manualInsight("PATCH", unacceptedId, {
            action: "archive",
            expectedVersion: 1,
          })
        ).response.status,
      ).toBe(200);
      const removed = await manualEvidence("DELETE", evidenceId, {
        expectedVersion: 2,
      });
      expect(removed.response.status).toBe(200);
      expect(removed.envelope.data).toMatchObject({
        redacted: true,
        localComplete: true,
      });
      expect((await manualEvidence("GET", evidenceId)).response.status).toBe(
        404,
      );
      expect((await manualInsight("GET", insightId)).response.status).toBe(404);
      expect((await manualInsight("GET", unacceptedId)).response.status).toBe(
        404,
      );
      const revisions =
        await h.client`SELECT excerpt,payload,reference_url,observed_at,window_start,window_end,limitations,external_id,dedupe_digest FROM intelligence_evidence_revisions WHERE workspace_id=${owner.workspaceId} AND evidence_id=${evidenceId} ORDER BY revision`;
      expect(revisions).toHaveLength(2);
      for (const row of revisions)
        expect(Object.values(row).every((value) => value === null)).toBe(true);
      const derived =
        await h.client`SELECT title,body,status,provider_metadata,window_start,window_end,limitations,method,sample_count FROM intelligence_insights WHERE workspace_id=${owner.workspaceId} AND id IN (${insightId},${unacceptedId})`;
      expect(derived).toHaveLength(2);
      for (const row of derived)
        expect(row).toEqual({
          title: "Redacted",
          body: "",
          status: "redacted",
          provider_metadata: null,
          window_start: null,
          window_end: null,
          limitations: null,
          method: null,
          sample_count: null,
        });
      const receiptReplay = await manualEvidence(
        "POST",
        undefined,
        body,
        createKey,
      );
      expect(receiptReplay.response.status).toBe(409);
      expect(receiptReplay.envelope.error.fields).toEqual({
        receipt: "redacted",
      });
      const insightReceiptReplay = await manualInsight(
        "POST",
        undefined,
        insightBody,
        insightKey,
      );
      expect(insightReceiptReplay.response.status).toBe(409);
      expect(insightReceiptReplay.envelope.error.fields).toEqual({
        receipt: "redacted",
      });
      const scrubbed = await manualContentSnapshot();
      routeState.manualPrivacyReady = true;
      expect(
        (await manualInsight("POST", undefined, insightBody)).response.status,
      ).toBe(409);
      for (const excerpt of [body.excerpt, correction.excerpt]) {
        const resurrected = await manualEvidence("POST", undefined, {
          ...observation(excerpt),
          referenceUrl: "https://example.test/another-reference",
          limitations:
            "Different surrounding context must not resurrect the known excerpt.",
        });
        expect(resurrected.response.status).toBe(409);
      }
      expect(await manualContentSnapshot()).toEqual(scrubbed);
      expect(await manualAccountingSnapshot()).toEqual(accounting);
      expect(fetcher).not.toHaveBeenCalled();
    }, 60_000);

    it("persists the mounted manual cited-insight lifecycle, exact retries, correction and privacy erasure without research usage", async () => {
      routeState.manualPrivacyReady = true; // Controlled private authoring, not production readiness.
      // Real route composition and canonical DB with explicitly controlled
      // manual readiness, session identity and erasure key material.
      const accounting = await manualAccountingSnapshot();
      const evidenceBody = {
        excerpt: `Manual customer observation ${randomUUID()}`,
        referenceUrl: "https://example.test/manual",
        observedAt: "2026-01-01T00:00:00.000Z",
      };
      const evidenceKey = randomUUID();
      const first = await manualEvidence(
        "POST",
        undefined,
        evidenceBody,
        evidenceKey,
      );
      expect(first.response.status).toBe(201);
      const evidenceId = String(first.envelope.data.id);
      expect(first.envelope.data).toMatchObject({
        origin: "manual",
        verified: false,
        revision: 1,
        version: 1,
      });
      expect(
        (await manualEvidence("POST", undefined, evidenceBody, evidenceKey))
          .envelope.data.id,
      ).toBe(evidenceId);
      expect(
        (
          await manualEvidence(
            "POST",
            undefined,
            { ...evidenceBody, excerpt: "Different intent" },
            evidenceKey,
          )
        ).response.status,
      ).toBe(409);
      const second = await manualEvidence("POST", undefined, {
        excerpt: "A second independent manual observation",
      });
      expect(second.response.status).toBe(201);
      const secondId = String(second.envelope.data.id);
      expect(
        (await manualEvidence("GET", evidenceId)).envelope.data,
      ).toMatchObject({
        id: evidenceId,
        excerpt: evidenceBody.excerpt,
        current_revision: 1,
        verified: false,
      });
      expect(
        (await manualEvidence("GET")).envelope.data.map(
          (row: { id: string }) => row.id,
        ),
      ).toEqual(expect.arrayContaining([evidenceId, secondId]));
      const sources = [
        { evidenceId: secondId, revision: 1 },
        { evidenceId, revision: 1 },
      ];
      const createBody = {
        kind: "customer",
        title: "Customer interpretation",
        body: "Owner-authored synthesis of two manual observations",
        sources,
      };
      const createKey = randomUUID();
      const created = await manualInsight(
        "POST",
        undefined,
        createBody,
        createKey,
      );
      expect(created.response.status).toBe(201);
      const insightId = String(created.envelope.data.id);
      expect(created.envelope.data).toMatchObject({
        derivation: "manual",
        status: "draft",
        version: 1,
      });
      const receiptsAfterCreate = await manualReceipts();
      expect(
        (await manualInsight("POST", undefined, createBody, createKey)).envelope
          .data.id,
      ).toBe(insightId);
      expect(await manualReceipts()).toEqual(receiptsAfterCreate);
      expect(
        (
          await manualInsight(
            "POST",
            undefined,
            { ...createBody, title: "Changed intent" },
            createKey,
          )
        ).response.status,
      ).toBe(409);
      const exactSources = sources
        .map((source) => ({
          evidence_id: source.evidenceId,
          revision: source.revision,
        }))
        .sort((a, b) => a.evidence_id.localeCompare(b.evidence_id));
      expect(
        (await manualInsight("GET", insightId)).envelope.data.sources,
      ).toEqual(exactSources);
      const editKey = randomUUID();
      const editBody = {
        action: "edit",
        expectedVersion: 1,
        title: "Edited interpretation",
        body: "Edited owner interpretation",
        sources,
      };
      expect(
        (await manualInsight("PATCH", insightId, editBody, editKey)).envelope
          .data,
      ).toMatchObject({ version: 2, status: "draft" });
      const afterEdit = await manualReceipts();
      expect(
        (await manualInsight("PATCH", insightId, editBody, editKey)).envelope
          .data.version,
      ).toBe(2);
      expect(await manualReceipts()).toEqual(afterEdit);
      const acceptKey = randomUUID();
      const acceptBody = { action: "accept", expectedVersion: 2 };
      expect(
        (await manualInsight("PATCH", insightId, acceptBody, acceptKey))
          .envelope.data,
      ).toMatchObject({ version: 3, status: "accepted" });
      expect(
        (await manualInsight("PATCH", insightId, acceptBody, acceptKey))
          .envelope.data.version,
      ).toBe(3);
      const correctionKey = randomUUID();
      const correction = {
        ...evidenceBody,
        excerpt: "Corrected manual observation",
        expectedVersion: 1,
      };
      expect(
        (await manualEvidence("PATCH", evidenceId, correction, correctionKey))
          .envelope.data,
      ).toMatchObject({ revision: 2, version: 2 });
      expect(
        (await manualEvidence("PATCH", evidenceId, correction, correctionKey))
          .envelope.data,
      ).toMatchObject({ current_revision: 2, version: 2 });
      const stale = await manualInsight("GET", insightId);
      expect(stale.envelope.data).toMatchObject({
        status: "stale",
        version: 4,
        sources: exactSources,
      });
      const beforeRefusal = await manualReceipts();
      expect(
        (
          await manualInsight("PATCH", insightId, {
            action: "accept",
            expectedVersion: 4,
          })
        ).response.status,
      ).toBe(409);
      expect(
        (
          await manualInsight("PATCH", insightId, {
            ...editBody,
            expectedVersion: 4,
          })
        ).response.status,
      ).toBe(409);
      expect(
        (
          await manualEvidence("PATCH", evidenceId, {
            ...correction,
            excerpt: "Stale correction",
          })
        ).response.status,
      ).toBe(409);
      expect(await manualReceipts()).toEqual(beforeRefusal);
      const currentSources = sources.map((source) => ({
        ...source,
        revision: source.evidenceId === evidenceId ? 2 : 1,
      }));
      expect(
        (
          await manualInsight("PATCH", insightId, {
            ...editBody,
            expectedVersion: 4,
            sources: currentSources,
          })
        ).envelope.data.version,
      ).toBe(5);
      expect(
        (
          await manualInsight("PATCH", insightId, {
            action: "accept",
            expectedVersion: 5,
          })
        ).envelope.data.version,
      ).toBe(6);
      const archiveKey = randomUUID();
      const archiveBody = { action: "archive", expectedVersion: 6 };
      expect(
        (await manualInsight("PATCH", insightId, archiveBody, archiveKey))
          .envelope.data,
      ).toMatchObject({ version: 7, archived: true });
      expect(
        (await manualInsight("PATCH", insightId, archiveBody, archiveKey))
          .response.status,
      ).toBe(200);
      expect((await manualInsight("GET", insightId)).envelope.data.status).toBe(
        "archived",
      );
      expect((await manualInsight("GET")).envelope.data).toEqual([]);
      const redactKey = randomUUID();
      const redacted = await manualEvidence(
        "DELETE",
        evidenceId,
        { expectedVersion: 2 },
        redactKey,
      );
      expect(redacted.response.status).toBe(200);
      expect(redacted.envelope.data).toMatchObject({
        redacted: true,
        localComplete: true,
        pendingDestinations: ["planning"],
      });
      expect(
        (
          await manualEvidence(
            "DELETE",
            evidenceId,
            { expectedVersion: 2 },
            redactKey,
          )
        ).response.status,
      ).toBe(200);
      expect((await manualEvidence("GET", evidenceId)).response.status).toBe(
        404,
      );
      expect((await manualInsight("GET", insightId)).response.status).toBe(404);
      const replay = await manualInsight(
        "POST",
        undefined,
        createBody,
        createKey,
      );
      expect(replay.response.status).toBe(409);
      expect(replay.envelope.error.fields).toEqual({ receipt: "redacted" });
      expect(
        (await manualEvidence("POST", undefined, evidenceBody, evidenceKey))
          .response.status,
      ).toBe(409);
      // A redacted record stays absent on GET. The original command key
      // receives the same scrubbed-receipt response across all four actions.
      for (const [body, key] of [
        [editBody, editKey],
        [acceptBody, acceptKey],
        [archiveBody, archiveKey],
      ] as const) {
        const hidden = await manualInsight("PATCH", insightId, body, key);
        expect(hidden.response.status).toBe(409);
        expect(hidden.envelope.error.fields).toEqual({ receipt: "redacted" });
        expect(hidden.envelope.data).toBeUndefined();
      }
      const [scrubbed] =
        await h.client`SELECT state,input_digest,result FROM intelligence_mutation_receipts WHERE workspace_id=${owner.workspaceId} AND operation='insight.create' AND key=${createKey}`;
      expect(scrubbed).toEqual({
        state: "scrubbed",
        input_digest: null,
        result: null,
      });
      const hiddenCommands =
        await h.client`SELECT operation FROM intelligence_mutation_receipts WHERE workspace_id=${owner.workspaceId}
          AND key IN (${createKey},${editKey},${acceptKey},${archiveKey}) AND state='scrubbed' AND input_digest IS NULL AND result IS NULL ORDER BY operation`;
      expect(hiddenCommands.map((row) => row.operation)).toEqual([
        "insight.accept",
        "insight.archive",
        "insight.create",
        "insight.edit",
      ]);
      const [content] =
        await h.client`SELECT count(*)::int AS count FROM intelligence_evidence_revisions WHERE workspace_id=${owner.workspaceId} AND evidence_id=${evidenceId} AND (excerpt IS NOT NULL OR reference_url IS NOT NULL OR payload IS NOT NULL)`;
      expect(content.count).toBe(0);
      expect(
        (await manualEvidence("POST", undefined, evidenceBody)).response.status,
      ).toBe(409);
      const [audit] =
        await h.client`SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id=${owner.workspaceId} AND action='intelligence.insight.created' AND target_id=${insightId}`;
      expect(audit.count).toBe(1);
      expect(await manualAccountingSnapshot()).toEqual(accounting);
      expect(fetcher).not.toHaveBeenCalled();
    });

    it("enforces real current membership and owner authority on mounted manual insight and evidence routes", async () => {
      routeState.manualPrivacyReady = true; // Controlled private authoring, not production readiness.
      const accounting = await manualAccountingSnapshot();
      const evidenceBody = {
        excerpt: `Authorization observation ${randomUUID()}`,
      };
      const createdEvidence = await manualEvidence(
        "POST",
        undefined,
        evidenceBody,
      );
      expect(createdEvidence.response.status).toBe(201);
      const evidenceId = String(createdEvidence.envelope.data.id);
      const insightBody = {
        kind: "customer",
        title: "Private owner interpretation",
        body: "Private body",
        sources: [{ evidenceId, revision: 1 }],
      };
      const createKey = randomUUID();
      const createdInsight = await manualInsight(
        "POST",
        undefined,
        insightBody,
        createKey,
      );
      expect(createdInsight.response.status).toBe(201);
      const insightId = String(createdInsight.envelope.data.id);
      const receipts = await manualReceipts();
      const memberId = randomUUID();
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${memberId},${`manual-member-${memberId}`})`;
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${owner.workspaceId},${memberId})`;
      routeState.actor = { ...owner.actor, userId: memberId } as Actor;
      expect((await manualEvidence("GET", evidenceId)).response.status).toBe(
        200,
      );
      expect(
        (await manualInsight("GET", insightId)).envelope.data.sources,
      ).toEqual([{ evidence_id: evidenceId, revision: 1 }]);
      expect(
        (await manualEvidence("POST", undefined, evidenceBody)).response.status,
      ).toBe(403);
      expect(
        (
          await manualEvidence("PATCH", evidenceId, {
            excerpt: "Member edit",
            expectedVersion: 1,
          })
        ).response.status,
      ).toBe(403);
      expect(
        (await manualEvidence("DELETE", evidenceId, { expectedVersion: 1 }))
          .response.status,
      ).toBe(403);
      expect(
        (await manualInsight("POST", undefined, insightBody)).response.status,
      ).toBe(403);
      for (const action of ["accept", "archive"])
        expect(
          (
            await manualInsight("PATCH", insightId, {
              action,
              expectedVersion: 1,
            })
          ).response.status,
        ).toBe(403);
      expect(
        (
          await manualInsight("PATCH", insightId, {
            action: "edit",
            expectedVersion: 1,
            title: "Member edit",
            body: "Member body",
            sources: insightBody.sources,
          })
        ).response.status,
      ).toBe(403);
      const foreign = await h.ownerFixture();
      routeState.actor = foreign.actor as Actor;
      expect((await manualInsight("GET", insightId)).response.status).toBe(404);
      expect((await manualEvidence("GET", evidenceId)).response.status).toBe(
        404,
      );
      expect(
        (await manualInsight("POST", undefined, insightBody, createKey))
          .response.status,
      ).toBe(404);
      expect(
        (
          await manualInsight(
            "GET",
            insightId,
            undefined,
            randomUUID(),
            foreign.workspaceId,
          )
        ).response.status,
      ).toBe(404);
      expect(
        (
          await manualEvidence(
            "GET",
            evidenceId,
            undefined,
            randomUUID(),
            foreign.workspaceId,
          )
        ).response.status,
      ).toBe(404);
      expect(
        (
          await manualInsight(
            "POST",
            undefined,
            insightBody,
            randomUUID(),
            foreign.workspaceId,
          )
        ).response.status,
      ).toBe(409);
      routeState.actor = null;
      expect((await manualInsight("GET", insightId)).response.status).toBe(401);
      expect((await manualEvidence("GET", evidenceId)).response.status).toBe(
        401,
      );
      expect(
        (await manualInsight("POST", undefined, insightBody)).response.status,
      ).toBe(401);
      routeState.actor = { ...owner.actor, userId: memberId } as Actor;
      expect(
        (await manualInsight("POST", undefined, insightBody, createKey))
          .response.status,
      ).toBe(403);
      await h.client`DELETE FROM identity_memberships WHERE workspace_id=${owner.workspaceId} AND user_id=${memberId}`;
      expect((await manualInsight("GET", insightId)).response.status).toBe(404);
      expect(
        (await manualInsight("POST", undefined, insightBody, createKey))
          .response.status,
      ).toBe(404);
      expect((await manualEvidence("GET", evidenceId)).response.status).toBe(
        404,
      );
      expect(await manualReceipts()).toEqual(receipts);
      expect(await manualAccountingSnapshot()).toEqual(accounting);
      expect(fetcher).not.toHaveBeenCalled();
    });

    function configureCompetitorResearch() {
      vi.stubEnv("META_AD_LIBRARY_ACCESS_TOKEN", "synthetic-native-meta-key");
      vi.stubEnv("META_AD_LIBRARY_API_VERSION", "v23.0");
      vi.stubEnv("META_AD_LIBRARY_COUNTRIES", "AU");
      vi.stubEnv("META_AD_LIBRARY_RIGHTS_CONFIRMED", "true");
      // Synthetic reviewed prerequisite identifies test policy only.
      vi.stubEnv("INTELLIGENCE_COMPETITOR_POLICY_SHA256", "b".repeat(64));
      fetcher.mockImplementation(async (input) => {
        const url = new URL(String(input));
        expect(url.hostname).toBe("graph.facebook.com");
        const page = url.searchParams.get("search_page_ids");
        return new Response(
          JSON.stringify({
            data: [
              {
                id: `native-routed-ad-${page}`,
                ad_snapshot_url: `https://example.test/ad/${page}`,
                ad_creative_bodies: [`Routed competitor observation ${page}`],
              },
            ],
          }),
        );
      });
    }
    async function competitorIds(count = 2) {
      const ids = Array.from({ length: count }, () => randomUUID()).sort();
      for (const [index, id] of ids.entries())
        await h.client`INSERT INTO intelligence_competitors(workspace_id,id,name,meta_page_id) VALUES(${owner.workspaceId},${id},'Routed competitor',${String(123456 + index)})`;
      return ids;
    }
    async function admitCompetitors(
      ids: string[],
      key = randomUUID(),
      expectedVersions?: Record<string, number>,
    ) {
      const { POST } = await import(
        "@/app/api/intelligence/workspaces/[workspaceId]/research-jobs/route"
      );
      return POST(
        request(
          `/api/intelligence/workspaces/${owner.workspaceId}/research-jobs`,
          "POST",
          { type: "competitor_ads", competitorIds: ids, expectedVersions },
          key,
        ),
        { params: Promise.resolve({ workspaceId: owner.workspaceId }) },
      );
    }
    async function readRadar(query = "") {
      const { GET } = await import(
        "@/app/api/intelligence/workspaces/[workspaceId]/radar/route"
      );
      const response = await GET(
        request(
          `/api/intelligence/workspaces/${owner.workspaceId}/radar${query}`,
        ),
        { params: Promise.resolve({ workspaceId: owner.workspaceId }) },
      );
      return { status: response.status, data: (await response.json()).data };
    }
    it("binds every continuation to its result and rejects malformed or repeated Radar parameters", async () => {
      configureCompetitorResearch();
      expect(await readRadar()).toMatchObject({
        status: 200,
        data: {
          status: "no_competitors",
          observations: [],
          openRefreshes: [],
          page: 1,
          pageCount: 1,
        },
      });
      const ids = await competitorIds(1);
      expect((await readRadar()).data.status).toBe("never_researched");
      const accepted = await admitCompetitors(ids);
      const { data } = await accepted.json();
      expect((await readRadar()).data.openRefreshes).toMatchObject([
        { id: data.id, state: "queued", plannedCount: 1, completedCount: 0 },
      ]);
      await run();
      for (const query of [
        "?page=2",
        "?page=0",
        "?page=01",
        "?page=1.0",
        "?page=1&page=2",
        "?limit=500",
        "?jobId=broken",
        `?jobId=${data.id}&page=2`,
        `?jobId=${data.id}&page=11`,
        `?jobId=${data.id}&jobId=${data.id}&page=1`,
      ]) {
        expect((await readRadar(query)).status, query).toBe(422);
      }
      const next = await admitCompetitors(ids);
      await run();
      expect((await readRadar(`?jobId=${data.id}&page=2`)).status).toBe(409);
      expect((await readRadar()).data.resultJobId).toBe(
        (await next.json()).data.id,
      );
      expect(fetcher).toHaveBeenCalledTimes(2);
    });
    async function capabilities() {
      const { GET } = await import(
        "@/app/api/intelligence/workspaces/[workspaceId]/capabilities/route"
      );
      const response = await GET(
        request(
          `/api/intelligence/workspaces/${owner.workspaceId}/capabilities`,
        ),
        { params: Promise.resolve({ workspaceId: owner.workspaceId }) },
      );
      return { response, data: (await response.json()).data };
    }
    it("refuses stale reviewed mappings before admission and replays only the original reviewed command", async () => {
      configureCompetitorResearch();
      const ids = await competitorIds(),
        key = randomUUID();
      const reviewed = Object.fromEntries(ids.map((id) => [id, 1]));
      await h.client`UPDATE intelligence_competitors SET version=2,meta_page_id='543210' WHERE workspace_id=${owner.workspaceId} AND id=${ids[0]}`;
      expect((await admitCompetitors(ids, key, reviewed)).status).toBe(409);
      expect(await meter()).toMatchObject({ used: "0", held: "0" });
      expect(
        await h.client`SELECT id FROM intelligence_research_jobs WHERE workspace_id=${owner.workspaceId}`,
      ).toHaveLength(0);
      const confirmed = { ...reviewed, [ids[0]]: 2 };
      const response = await admitCompetitors(ids, key, confirmed);
      expect(response.status).toBe(202);
      const { data } = await response.json();
      await h.client`UPDATE intelligence_competitors SET version=version+1,meta_page_id=NULL WHERE workspace_id=${owner.workspaceId}`;
      const replay = await admitCompetitors([...ids].reverse(), key, confirmed);
      expect(replay.status).toBe(202);
      expect((await replay.json()).data).toEqual({
        ...data,
        deduplicated: true,
      });
      expect((await admitCompetitors(ids, key, reviewed)).status).toBe(409);
      expect((await admitCompetitors(ids, key)).status).toBe(409);
      expect(await meter()).toMatchObject({ used: "0", held: "1" });
      expect(fetcher).not.toHaveBeenCalled();
    });
    it("mounts configured competitor Pilot admission, exact permutation replay, status and one-unit settlement", async () => {
      configureCompetitorResearch();
      const ids = await competitorIds(),
        key = randomUUID();
      const cap = await capabilities();
      expect(cap.response.status).toBe(200);
      expect(cap.data.research.competitorAds).toEqual({
        available: true,
        unavailableReasons: [],
      });
      expect(cap.data.research.billing).toBe(false);
      expect(cap.data.research.privateClaimSharing).toBe(false);
      expect(cap.data.research.analysis).toBe(false);
      const accepted = await admitCompetitors(ids, key);
      expect(accepted.status).toBe(202);
      const { data } = await accepted.json();
      const replay = await admitCompetitors(
        [...ids].reverse().map((id) => id.toUpperCase()),
        key,
      );
      expect(replay.status).toBe(202);
      expect((await replay.json()).data).toEqual({
        ...data,
        deduplicated: true,
      });
      expect((await admitCompetitors(ids.slice(0, 1), key)).status).toBe(409);
      const [job] =
        await h.client`SELECT input_refs,accounting_protocol FROM intelligence_research_jobs WHERE workspace_id=${owner.workspaceId} AND id=${data.id}`;
      expect(job).toEqual({
        input_refs: ids.map((id) => ({ id, version: 1 })),
        accounting_protocol: "pilot_research_v1",
      });
      expect(await meter()).toMatchObject({ used: "0", held: "1" });
      expect((await status(data.id)).data).toMatchObject({
        type: "competitor_ads",
        state: "queued",
      });
      expect(await run()).toMatchObject({ jobsClaimed: 1, jobsFinished: 0 });
      expect(await meter()).toMatchObject({ used: "0", held: "1" });
      expect(await run()).toMatchObject({ jobsClaimed: 0, jobsFinished: 1 });
      expect(await meter()).toMatchObject({ used: "1", held: "0" });
      expect((await status(data.id)).data).toMatchObject({
        type: "competitor_ads",
        state: "succeeded",
        billing_state: "settled",
      });
      const [facts] =
        await h.client`SELECT (SELECT count(*)::int FROM intelligence_research_children WHERE workspace_id=${owner.workspaceId}) AS children,(SELECT count(*)::int FROM intelligence_research_authorizations WHERE workspace_id=${owner.workspaceId}) AS authorizations,(SELECT count(*)::int FROM intelligence_research_batches WHERE workspace_id=${owner.workspaceId}) AS batches,(SELECT count(*)::int FROM intelligence_research_aggregates WHERE workspace_id=${owner.workspaceId}) AS aggregates`;
      const snapshot = await readRadar();
      expect(snapshot).toMatchObject({
        status: 200,
        data: {
          status: "observations",
          resultJobId: data.id,
          resultState: "succeeded",
          deliveredCount: 2,
          unavailableCount: 0,
          page: 1,
          pageCount: 1,
          openRefreshes: [],
          newestRefresh: { id: data.id, unresolved: false },
        },
      });
      expect(
        snapshot.data.observations.map(
          (row: { competitor_id: string }) => row.competitor_id,
        ),
      ).toEqual(ids);
      expect(JSON.stringify(snapshot.data)).not.toMatch(
        /access_token|source_metadata|request_digest|provider_request_id|billing_reference/,
      );
      expect(facts).toEqual({
        children: 2,
        authorizations: 2,
        batches: 2,
        aggregates: 1,
      });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });
    it("replays competitor admission after provider/policy/input and grant changes before new-work gates", async () => {
      configureCompetitorResearch();
      const ids = await competitorIds(),
        key = randomUUID();
      const accepted = await admitCompetitors(ids, key);
      expect(accepted.status).toBe(202);
      const { data } = await accepted.json();
      await h.client`UPDATE intelligence_competitors SET version=version+1,meta_page_id=NULL WHERE workspace_id=${owner.workspaceId}`;
      await h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=now() WHERE workspace_id=${owner.workspaceId}`;
      vi.stubEnv("INTELLIGENCE_COMPETITOR_POLICY_SHA256", "");
      vi.stubEnv("META_AD_LIBRARY_ACCESS_TOKEN", "");
      vi.stubEnv("INTELLIGENCE_RUNNER_ENABLED", "false");
      const replay = await admitCompetitors([...ids].reverse(), key);
      expect(replay.status).toBe(202);
      expect((await replay.json()).data).toEqual({
        ...data,
        deduplicated: true,
      });
      expect((await capabilities()).data.research.competitorAds.available).toBe(
        false,
      );
      expect((await admitCompetitors(ids)).status).toBeGreaterThanOrEqual(400);
      expect(await meter()).toMatchObject({ used: "0", held: "1" });
      expect(fetcher).not.toHaveBeenCalled();
      const [counts] =
        await h.client`SELECT (SELECT count(*)::int FROM intelligence_research_jobs WHERE workspace_id=${owner.workspaceId}) AS jobs,(SELECT count(*)::int FROM billing_pilot_reservations WHERE workspace_id=${owner.workspaceId}) AS reservations`;
      expect(counts).toEqual({ jobs: 1, reservations: 1 });
    });
    it("keeps competitor cancellation and original accounting available during configuration outage", async () => {
      configureCompetitorResearch();
      const accepted = await admitCompetitors(await competitorIds());
      const { data } = await accepted.json();
      vi.stubEnv("INTELLIGENCE_COMPETITOR_POLICY_SHA256", "");
      vi.stubEnv("META_AD_LIBRARY_ACCESS_TOKEN", "");
      vi.stubEnv("INTELLIGENCE_RUNNER_ENABLED", "false");
      const response = await cancel(data.id);
      expect(response.status).toBe(200);
      expect((await response.json()).data).toMatchObject({
        type: "competitor_ads",
        state: "queued",
        cancelRequested: true,
      });
      expect((await cancel(data.id)).status).toBe(200);
      const [audit] =
        await h.client`SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id=${owner.workspaceId} AND target_id=${data.id} AND action='intelligence.research.cancel_requested'`;
      expect(audit.count).toBe(1);
      expect(fetcher).not.toHaveBeenCalled();
      expect(await run()).toMatchObject({ jobsClaimed: 0, jobsFinished: 1 });
      expect(await meter()).toMatchObject({ used: "0", held: "0" });
      const after = await cancel(data.id);
      expect((await after.json()).data).toMatchObject({
        state: "cancelled",
        cancelRequested: true,
      });
      const [again] =
        await h.client`SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id=${owner.workspaceId} AND target_id=${data.id} AND action='intelligence.research.cancel_requested'`;
      expect(again.count).toBe(1);
      expect(fetcher).not.toHaveBeenCalled();
    });
    it("preserves member reads and real owner/tenant checks on competitor routes", async () => {
      configureCompetitorResearch();
      const ids = await competitorIds(),
        accepted = await admitCompetitors(ids);
      const { data } = await accepted.json();
      const member = await h.ownerFixture();
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${owner.workspaceId},${member.actor.userId})`;
      routeState.actor = member.actor as Actor;
      expect((await readRadar()).status).toBe(200);
      expect((await capabilities()).response.status).toBe(200);
      expect((await status(data.id)).response.status).toBe(200);
      expect((await history()).response.status).toBe(200);
      expect((await admitCompetitors(ids)).status).toBe(403);
      expect((await cancel(data.id)).status).toBe(403);
      const foreign = await h.ownerFixture();
      routeState.actor = foreign.actor as Actor;
      expect((await readRadar()).status).toBe(404);
      expect((await capabilities()).response.status).toBe(404);
      expect((await status(data.id)).response.status).toBe(404);
      expect((await history()).response.status).toBe(404);
      expect((await admitCompetitors(ids)).status).toBe(404);
      expect((await cancel(data.id)).status).toBe(404);
      routeState.actor = null;
      expect((await readRadar()).status).toBe(401);
      expect((await status(data.id)).response.status).toBe(401);
      expect(fetcher).not.toHaveBeenCalled();
    });
    it("keeps new competitor research gated independently from public source search", async () => {
      configureCompetitorResearch();
      const ids = await competitorIds();
      vi.stubEnv("INTELLIGENCE_COMPETITOR_POLICY_SHA256", "");
      const cap = await capabilities();
      expect(cap.data.research.competitorAds).toMatchObject({
        available: false,
        unavailableReasons: expect.arrayContaining([
          "competitor_policy_not_configured",
        ]),
      });
      expect(cap.data.research.sourceDiscovery.customer_sources.available).toBe(
        true,
      );
      expect((await admitCompetitors(ids)).status).toBe(503);
      expect(await meter()).toMatchObject({ used: "0", held: "0" });
      expect((await admit()).status).toBe(202);
      expect(fetcher).not.toHaveBeenCalled();
    });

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
      const other = await h.ownerFixture();
      routeState.actor = other.actor as Actor;
      const { GET } = await import(
        "@/app/api/intelligence/workspaces/[workspaceId]/research-jobs/[jobId]/route"
      );
      const crossWorkspace = await GET(
        request(
          `/api/intelligence/workspaces/${other.workspaceId}/research-jobs/${data.id}`,
        ),
        {
          params: Promise.resolve({
            workspaceId: other.workspaceId,
            jobId: data.id,
          }),
        },
      );
      expect(crossWorkspace.status).toBe(404);
      expect(await crossWorkspace.text()).not.toContain(
        "Persisted source observation",
      );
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
