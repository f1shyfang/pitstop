import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import {
  openResearchFixture,
  type ResearchFixture,
} from "./pilot-research-protocol.test-fixture";

// Only the external session and the pool binding are controlled. The handlers
// run current Identity membership, owner capacity, audit and worker SQL against
// the same migrated PostgreSQL namespace.
const bound = vi.hoisted(() => ({
  actor: null as Actor | null,
  db: null as AppDb | null,
}));
vi.mock("@/lib/auth/actor", () => ({
  requireActor: async () => {
    if (!bound.actor) throw Error("Missing test session");
    return bound.actor;
  },
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  getDb() {
    if (!bound.db) throw Error("Missing isolated Intelligence database");
    return bound.db;
  },
}));

const connectionString = process.env.TEST_DATABASE_URL;
const explicitlyConfirmed =
  process.env.INTELLIGENCE_TEST_DATABASE_CONFIRMED === "1";
const enabled = Boolean(connectionString && explicitlyConfirmed);

if (
  process.env.PILOT_RESEARCH_NATIVE_REQUIRED === "true" &&
  (!enabled ||
    connectionString !== process.env.PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL)
)
  throw new Error("confirmed_research_fixture_required");

describe.skipIf(!enabled)(
  "bound Intelligence routes with Identity membership transactions",
  () => {
    const workerToken = randomUUID();
    let fixture: ResearchFixture;
    let workspaceId: string;
    let member: Actor;
    const fetcher = vi.fn(async () => {
      throw Error("No provider call expected");
    });
    let getCompetitors: typeof import("@/app/api/intelligence/workspaces/[workspaceId]/competitors/route").GET;
    let postCompetitors: typeof import("@/app/api/intelligence/workspaces/[workspaceId]/competitors/route").POST;
    let runWorkerRoute: typeof import("@/app/api/intelligence/internal/worker/route").POST;

    beforeAll(async () => {
      if (!connectionString) throw new Error("TEST_DATABASE_URL_required");
      fixture = await openResearchFixture(connectionString);
      const owner = await fixture.ownerFixture();
      workspaceId = owner.workspaceId;
      bound.actor = owner.actor as Actor;
      bound.db = fixture.db;
      member = (await fixture.ownerFixture()).actor as Actor;
      await fixture.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES (${workspaceId},${member.userId})`;
      vi.stubEnv("APP_ORIGIN", "https://local.test");
      vi.stubEnv("INTELLIGENCE_IDEMPOTENCY_HMAC_KEY", randomUUID());
      vi.stubEnv("INTERNAL_JOB_TOKEN", workerToken);
      vi.stubEnv("INTERNAL_JOB_SCOPES", "intelligence.jobs.run");
      vi.stubEnv("INTELLIGENCE_RUNNER_ENABLED", "true");
      vi.stubGlobal("fetch", fetcher);
      const { GET, POST } = await import(
        "@/app/api/intelligence/workspaces/[workspaceId]/competitors/route"
      );
      getCompetitors = GET;
      postCompetitors = POST;
      runWorkerRoute = (
        await import("@/app/api/intelligence/internal/worker/route")
      ).POST;
    }, 120000);

    afterAll(async () => {
      bound.actor = null;
      bound.db = null;
      vi.unstubAllGlobals();
      try {
        if (fixture) await fixture.close();
      } finally {
        vi.unstubAllEnvs();
      }
    }, 30000);

    it("uses actual route handlers, Identity owner/member membership and shared transaction for mutations", async () => {
      if (!postCompetitors || !getCompetitors)
        throw new Error("route_module_not_loaded");
      const url = `https://local.test/api/intelligence/workspaces/${workspaceId}/competitors`;
      const request = (body: unknown, key: string) =>
        new Request(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": key,
          },
          body: JSON.stringify(body),
        });
      const context = { params: Promise.resolve({ workspaceId }) };
      // The historical grant omitted the competitor collector. A real owner
      // must reconcile that baseline before admitting a new competitor.
      const unavailable = await postCompetitors(
        request(
          { name: "Bound Route Brand", metaPageId: "123456789" },
          "bound-route-create-000001",
        ),
        context,
      );
      expect(unavailable.status).toBe(503);
      expect((await unavailable.json()).error.code).toBe(
        "PROVIDER_UNAVAILABLE",
      );
      expect(
        await fixture.client`SELECT id FROM intelligence_competitors WHERE workspace_id=${workspaceId}`,
      ).toHaveLength(0);
      const { POST: recover } = await import(
        "@/app/api/billing/workspaces/[workspaceId]/pilot/competitor-recovery/route"
      );
      const operationId = randomUUID();
      const recovery = () =>
        recover(
          new Request(
            `https://local.test/api/billing/workspaces/${workspaceId}/pilot/competitor-recovery`,
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                origin: "https://local.test",
                "sec-fetch-site": "same-origin",
              },
              body: JSON.stringify({ operationId }),
            },
          ),
          context,
        );
      const recovered = await recovery();
      const result = await recovered.json();
      expect(recovered.status, JSON.stringify(result)).toBe(200);
      expect((await (await recovery()).json()).data).toMatchObject({
        delivery: "replayed",
        receipt: result.data.receipt,
      });
      const first = await postCompetitors(
        request(
          { name: "Bound Route Brand", metaPageId: "123456789" },
          "bound-route-create-000001",
        ),
        context,
      );
      const body = await first.json();
      expect(first.status, JSON.stringify(body)).toBe(201);
      expect(first.headers.get("cache-control")).toContain("no-store");
      expect(body.data).toMatchObject({
        name: "Bound Route Brand",
        metaPageId: "123456789",
        version: 1,
      });
      const replay = await postCompetitors(
        request(
          { name: "Bound Route Brand", metaPageId: "123456789" },
          "bound-route-create-000001",
        ),
        context,
      );
      expect((await replay.json()).data.id).toBe(body.data.id);
      const conflict = await postCompetitors(
        request({ name: "Changed body" }, "bound-route-create-000001"),
        context,
      );
      expect(conflict.status).toBe(409);
      bound.actor = member;
      const denied = await postCompetitors(
        request({ name: "Member write" }, "bound-route-member-000001"),
        context,
      );
      expect(denied.status).toBe(403);
      const memberRead = await getCompetitors(new Request(url), context);
      expect((await memberRead.json()).data).toHaveLength(1);
      const audits =
        await fixture.client`select action,target_type,metadata from identity_audit_events where workspace_id=${workspaceId}`;
      expect(audits).toContainEqual(
        expect.objectContaining({
          action: "intelligence.competitor.created",
          target_type: "competitor",
          metadata: { outcome: "created" },
        }),
      );
      expect(
        audits.filter(
          (entry) => entry.action === "intelligence.competitor.created",
        ),
      ).toHaveLength(1);
      await fixture.client`DELETE FROM identity_memberships WHERE workspace_id=${workspaceId} AND user_id=${member.userId}`;
      const revoked = await getCompetitors(new Request(url), context);
      expect([403, 404]).toContain(revoked.status);
      expect((await revoked.json()).data).toBeUndefined();

      const unauthorized = await runWorkerRoute(
        new Request("https://local.test/api/intelligence/internal/worker", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        }),
      );
      expect(unauthorized.status).toBe(401);
      const noWork = await runWorkerRoute(
        new Request("https://local.test/api/intelligence/internal/worker", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${workerToken}`,
          },
          body: JSON.stringify({
            maxJobs: 1,
            maxOutbox: 10,
            maxRuntimeMs: 1000,
          }),
        }),
      );
      expect(noWork.status).toBe(200);
      expect((await noWork.json()).data).toMatchObject({
        jobsClaimed: 0,
        jobsFinished: 0,
        outboxDelivered: 0,
        continuation: false,
      });
      expect(fetcher).not.toHaveBeenCalled();
    });
  },
);
