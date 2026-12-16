import { randomBytes, randomUUID } from "node:crypto";
import { writeFileSync as saveN2Evidence } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as workerRoute } from "@/app/api/internal/jobs/publishing/run/route";
import { GET as deliveryN3Route } from "@/app/api/publishing/workspaces/[workspaceId]/placements/[placementId]/delivery/route";
import { POST as recheckN2Route } from "@/app/api/publishing/workspaces/[workspaceId]/placements/[placementId]/recheck/route";

import { POST as confirmRoute } from "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route";
import { POST as reviewRoute } from "@/app/api/publishing/workspaces/[workspaceId]/placements/review/route";
import type { AppDb } from "@/lib/db";
import {
  removeMemberWithDb as removeN3Member,
  transferOwnershipWithDb as transferN3Ownership,
} from "@/modules/identity/application/workspaces";

import { controlledInstagramGraph } from "../../src/test/instagram-v3/connect-owned-instagram";

import { createGenuineInstagramReviewFixture } from "../../src/test/instagram-v3/create-genuine-instagram-review";
import {
  cleanupNativeArtifacts,
  createNativeArtifactRoot,
  nativeEvidenceDirectory,
  nativeRepositoryRoot,
  openRegisteredInstagramFixture,
} from "../../src/test/instagram-v3/native-environment";

const bound = vi.hoisted(() => {
  const s = {
    db: null as AppDb | null,
    clerkId: "",
    sessionId: "genuine-derived-native-session",
    sdkRequestHandler: undefined as unknown,
    transport: null as typeof fetch | null,
  };
  vi.stubGlobal("fetch", (...args: Parameters<typeof fetch>) => {
    if (!s.transport)
      throw new Error("external_http_denied_before_controlled_transport");
    return s.transport(...args);
  });
  return s;
});
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb() {
    if (!bound.db) throw new Error("owned_db_missing");
    return bound.db;
  },
}));
vi.mock("@aws-sdk/client-s3", async (original) => {
  const actual = await original<typeof import("@aws-sdk/client-s3")>();
  return {
    ...actual,
    S3Client: class extends actual.S3Client {
      constructor(config: ConstructorParameters<typeof actual.S3Client>[0]) {
        super({
          ...config,
          requestHandler: config?.requestHandler ??
            bound.sdkRequestHandler ?? {
              handle: async () => {
                throw new Error("real_storage_network_denied");
              },
            },
        });
      }
    },
  };
});
vi.mock("@/lib/api/route", async (original) => {
  const actual = await original<typeof import("@/lib/api/route")>();
  return {
    ...actual,
    identityRoute: (run: (request: Request) => Promise<unknown>) =>
      actual.identityRoute(async (request) => {
        try {
          return await run(request);
        } catch (error) {
          console.error(
            "CONTROLLED_ROUTE_DIAGNOSTIC",
            error instanceof Error ? error.stack : error,
          );
          let nested: unknown = error;
          for (
            let depth = 0;
            depth < 6 && nested && typeof nested === "object";
            depth++
          ) {
            if ("code" in nested)
              console.error("CONTROLLED_NATIVE_CAUSE", {
                code: nested.code,
                message:
                  "message" in nested
                    ? String(nested.message).slice(0, 250)
                    : null,
                constraint:
                  "constraint_name" in nested ? nested.constraint_name : null,
              });
            nested = "cause" in nested ? nested.cause : null;
          }
          throw error;
        }
      }),
  };
});
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: bound.clerkId, sessionId: bound.sessionId }),
}));

import { requireActor } from "@/lib/auth/actor";

import { type ResearchFixture } from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";

const root = nativeRepositoryRoot(),
  origin = "https://derived-copy.test.invalid";
let work: string;
const url = process.env.PILOT_CREATIVE_TEST_DATABASE_URL;
if (!url) throw new Error("owned_native_url_required");
function request(
  wid: string,
  path: string,
  body?: unknown,
  key = randomUUID(),
) {
  return new Request(`${origin}/api/workspaces/${wid}/creative/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      origin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      "Idempotency-Key": key,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
describe("actual V3 review from genuine generated parent, explicit copy approval, OAuth and Planning", () => {
  let h: ResearchFixture;
  let currentFixture: ResearchFixture | undefined;
  beforeEach(async () => {
    currentFixture = undefined;
    bound.db = null;
    bound.transport = null;
    bound.sdkRequestHandler = undefined;
    bound.sessionId = "genuine-derived-native-session";
    Reflect.deleteProperty(
      globalThis,
      Symbol.for("slowlane.instagram.observation.frozen"),
    );
    Reflect.deleteProperty(
      globalThis,
      Symbol.for("slowlane.instagram.test.observation.pause"),
    );
    vi.stubGlobal("fetch", (...args: Parameters<typeof fetch>) => {
      if (!bound.transport) throw Error("unowned_external_http");
      return bound.transport(...args);
    });
    work = await createNativeArtifactRoot();
    vi.stubEnv("V3_NEGATIVE_EVIDENCE_DIR", nativeEvidenceDirectory(work));
    vi.stubEnv("V3_RACE_EVIDENCE_DIR", nativeEvidenceDirectory(work));
    h = await openRegisteredInstagramFixture(url!);
    currentFixture = h;
    bound.db = h.db;
    vi.stubEnv(
      "INTERNAL_JOB_SCOPES",
      "intelligence.jobs.run,publishing.jobs.run,performance.jobs.run",
    );
    vi.stubEnv("CREATIVE_MEDIA_R2_ACCOUNT_ID", "0".repeat(32));
    vi.stubEnv("CREATIVE_MEDIA_R2_BUCKET", "slowlane-verify-fixture");
    vi.stubEnv("CREATIVE_MEDIA_R2_ACCESS_KEY_ID", "controlled-access");
    vi.stubEnv("CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY", "controlled-secret");
    vi.stubEnv(
      "CREATIVE_MEDIA_SESSION_SECRET",
      "slowlane-fixture-session-secret-0123456789",
    );
    vi.stubEnv("APP_ORIGIN", origin);
    vi.stubEnv(
      "PUBLISHING_INSTAGRAM_FETCH_POLICY",
      "instagram-original-init-24h-v1",
    );
    vi.stubEnv("META_APP_ID", "123456");
    vi.stubEnv("META_APP_SECRET", "controlled-meta-secret");
    vi.stubEnv("META_GRAPH_VERSION", "v27.0");
    vi.stubEnv(
      "PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON",
      JSON.stringify({
        protocol: "instagram_reviewed_use_v1",
        product: "instagram_facebook_login_page_linked",
        appId: "123456",
        graphVersion: "v27.0",
        reviewedAt: new Date(Date.now() - 1000).toISOString(),
        appReviewEvidenceSha256: "1".repeat(64),
        businessVerificationEvidenceSha256: "2".repeat(64),
        allowedDiscoveryUseEvidenceSha256: "3".repeat(64),
        minimalAccountingRetentionEvidenceSha256: "4".repeat(64),
        applicableAgreementsEvidenceSha256: "5".repeat(64),
        licensingRetentionBackupPolicySha256: "6".repeat(64),
        graphContractSha256: "7".repeat(64),
      }),
    );
    vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "derived-native-key");
    vi.stubEnv(
      "PUBLISHING_KEYRING_KEYS",
      JSON.stringify({
        "derived-native-key": randomBytes(32).toString("base64"),
      }),
    );
  }, 120000);
  afterEach(async () => {
    bound.db = null;
    try {
      await currentFixture?.close();
    } finally {
      currentFixture = undefined;
      await cleanupNativeArtifacts();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
  function n2Request(workspaceId: string, tail: string, input: unknown) {
    return new Request(
      `${origin}/api/publishing/workspaces/${workspaceId}/placements/${tail}`,
      {
        method: "POST",
        headers: {
          origin,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify(input),
      },
    );
  }
  const n2Run = () =>
    workerRoute(
      new Request(origin + "/api/internal/jobs/publishing/run", {
        method: "POST",
        headers: {
          authorization: "Bearer " + process.env.INTERNAL_JOB_TOKEN,
          "content-type": "application/json",
        },
        body: JSON.stringify({ maxJobs: 1 }),
      }),
    );
  async function n2Due(workspaceId: string, minPhysicalMs = 0) {
    const began = performance.now();
    if (minPhysicalMs)
      await new Promise((resolve) => setTimeout(resolve, minPhysicalMs));
    const cap = performance.now() + 10000;
    while (performance.now() < cap) {
      const [row] =
        await h.client`SELECT not_before<=clock_timestamp() AS due, status,lease_until>clock_timestamp() AS live FROM publishing_jobs WHERE workspace_id=${workspaceId}`;
      if (row?.due === true && !(row.status === "leased" && row.live)) {
        expect(performance.now() - began).toBeGreaterThanOrEqual(minPhysicalMs);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw Error("actual_original_job_not_due_no_timestamp_change");
  }
  async function n2Original() {
    const fixture = await createGenuineInstagramReviewFixture(h, bound),
      [clock] = await h.client`SELECT clock_timestamp()::text AS at`;
    const input = {
      ...fixture.reviewInput(),
      localDateTime: new Date(Date.parse(String(clock.at)) + 3000)
        .toISOString()
        .slice(0, 23),
    };
    const reviewed = await reviewRoute(
        n2Request(fixture.owner.workspaceId, "review", input),
      ),
      data = await reviewed.json();
    expect(reviewed.status, JSON.stringify(data)).toBe(200);
    const confirmed = await confirmRoute(
      n2Request(fixture.owner.workspaceId, "confirm", {
        requestKey: randomUUID(),
        placementId: data.data.placementId,
        expectedRevision: data.data.revision,
        reviewDigest: data.data.digest,
      }),
    );
    expect(
      confirmed.status,
      JSON.stringify(await confirmed.clone().json()),
    ).toBe(200);
    return { fixture, review: data.data };
  }
  async function n2Facts(workspaceId: string) {
    const [operation] =
      await h.client`SELECT id,version::text,state,provider_operation_id,remote_id,final_outcome_id FROM publishing_pilot_post_operations WHERE workspace_id=${workspaceId}`;
    const phases =
      await h.client`SELECT kind FROM publishing_pilot_post_phases WHERE workspace_id=${workspaceId} ORDER BY ordinal`;
    const outcomes =
      await h.client`SELECT kind,reason FROM publishing_pilot_post_outcomes WHERE workspace_id=${workspaceId} ORDER BY created_at,id`;
    const [usage] =
      await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='publishing.posts'`;
    const [retention] =
      await h.client`SELECT released_at FROM creative_instagram_copy_retentions WHERE workspace_id=${workspaceId}`;
    return {
      operation,
      phases: phases.map((p) => p.kind),
      outcomes,
      usage,
      retention,
    };
  }
  it.each(["initialize", "publish"] as const)(
    "N3 genuine late %s survives real lease expiry and exact readonly recovery",
    async (lateAt) => {
      const { fixture, review } = await n2Original();
      let creates = 0,
        publishes = 0,
        release!: () => void,
        arrive!: () => void,
        paused = false;
      const pauseGate = new Promise<void>((resolve) => (release = resolve)),
        atObserved = new Promise<void>((resolve) => (arrive = resolve)),
        symbol = Symbol.for("slowlane.instagram.test.observation.pause");
      Reflect.set(globalThis, symbol, async (kind: string) => {
        if (!paused && kind === lateAt) {
          paused = true;
          arrive();
          await pauseGate;
        }
      });
      bound.transport = async (input, init) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
        );
        if (url.origin === "https://graph.facebook.com") {
          if (
            url.pathname === "/v27.0/17840000000000001/media" &&
            init?.method === "POST"
          ) {
            creates++;
            return Response.json({ id: "17910000000000001" });
          }
          if (url.pathname === "/v27.0/17910000000000001")
            return Response.json({
              id: "17910000000000001",
              status_code: "FINISHED",
            });
          if (
            url.pathname === "/v27.0/17840000000000001/media_publish" &&
            init?.method === "POST"
          ) {
            publishes++;
            return Response.json({ id: "17920000000000001" });
          }
          if (url.pathname === "/v27.0/17920000000000001")
            return Response.json({
              id: "17920000000000001",
              owner: { id: "17840000000000001" },
              media_type: "VIDEO",
              media_product_type: "REELS",
              is_ai_generated: true,
            });
          if (url.pathname === "/v27.0/17890000000000001/top_media")
            return Response.json({ data: [] });
        }
        return (
          controlledInstagramGraph(input, init) ??
          fixture.backend.transport(input, init)
        );
      };
      let original: Promise<Response> | undefined;
      try {
        await n2Due(fixture.owner.workspaceId);
        if (lateAt === "publish") {
          const first = await n2Run();
          expect(first.status).toBe(200);
          expect(creates).toBe(1);
          expect(publishes).toBe(0);
          await n2Due(fixture.owner.workspaceId, 61000);
        }
        original = n2Run();
        await Promise.race([
          atObserved,
          new Promise((_, reject) =>
            setTimeout(
              () =>
                reject(Error("actual_private_observation_pause_not_reached")),
              20000,
            ),
          ),
        ]);
        expect(paused).toBe(true);
        const [phase] =
          await h.client`SELECT p.id,p.job_fence,p.kind,p.request_digest,j.fence AS live_fence,j.lease_until::text,j.lease_until>clock_timestamp() AS live FROM publishing_pilot_post_phases p JOIN publishing_pilot_post_operations o ON o.workspace_id=p.workspace_id AND o.id=p.operation_id JOIN publishing_jobs j ON j.workspace_id=o.workspace_id AND j.id=o.job_id WHERE p.workspace_id=${fixture.owner.workspaceId} AND p.id=o.current_phase_id`;
        expect(phase.kind).toBe(lateAt);
        expect(phase.live).toBe(true);
        const next = await h.ownerFixture();
        await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${fixture.owner.workspaceId},${next.actor.userId})`;
        const [workspace] =
          await h.client`SELECT version FROM identity_workspaces WHERE id=${fixture.owner.workspaceId}`;
        await transferN3Ownership(
          h.db,
          fixture.actor,
          fixture.owner.workspaceId,
          next.actor.userId,
          workspace.version,
        );
        bound.clerkId = next.actor.clerkUserId;
        const nextActor = await requireActor();
        expect(nextActor.userId).toBe(next.actor.userId);
        if (lateAt === "initialize")
          await removeN3Member(
            h.db,
            nextActor,
            fixture.owner.workspaceId,
            fixture.actor.userId,
          );
        await n2Due(fixture.owner.workspaceId, 61000);
        const progressed = await n2Run();
        expect(progressed.status).toBe(200);
        const [afterLease] =
          await h.client`SELECT fence,lease_until>clock_timestamp() AS live,status FROM publishing_jobs WHERE workspace_id=${fixture.owner.workspaceId}`;
        expect(afterLease.live ?? false).toBe(false);
        if (lateAt === "publish")
          expect(Number(afterLease.fence)).toBeGreaterThan(
            Number(phase.job_fence),
          );
        release();
        const old = await original;
        expect(old.status, JSON.stringify(await old.clone().json())).toBe(200);
        original = undefined;
        const late =
          await h.client`SELECT e.id,e.fence,e.redacted_evidence->>'sourceKind' AS source_kind,e.redacted_evidence->>'phaseId' AS source_phase,e.redacted_evidence->>'sourceRequestDigest' AS source_digest FROM publishing_evidence_inbox e WHERE e.workspace_id=${fixture.owner.workspaceId} AND e.redacted_evidence->>'protocol'='pilot_publication_late_v3'`;
        expect(late).toHaveLength(1);
        expect(late[0]).toMatchObject({
          source_kind: lateAt,
          source_phase: phase.id,
          source_digest: phase.request_digest,
        });
        expect(Number(late[0].fence)).toBe(Number(phase.job_fence));
        let facts = await n2Facts(fixture.owner.workspaceId);
        expect(facts.usage).toEqual({ used: "0", held: "1" });
        expect(facts.operation.final_outcome_id).toBeNull();
        const delivery = await deliveryN3Route(
            new Request(
              `${origin}/api/publishing/workspaces/${fixture.owner.workspaceId}/placements/${review.placementId}/delivery`,
            ),
          ),
          view = await delivery.json();
        expect(delivery.status).toBe(200);
        expect(view.data.canRecheck).toBe(true);
        expect(view.data.canResume).toBe(false);
        const recheck = await recheckN2Route(
          n2Request(
            fixture.owner.workspaceId,
            `${review.placementId}/recheck`,
            {
              requestKey: randomUUID(),
              operationId: facts.operation.id,
              expectedVersion: facts.operation.version,
            },
          ),
        );
        expect(
          recheck.status,
          JSON.stringify(await recheck.clone().json()),
        ).toBe(200);
        await n2Due(fixture.owner.workspaceId);
        expect((await n2Run()).status).toBe(200);
        facts = await n2Facts(fixture.owner.workspaceId);
        expect(facts.phases).toContain("recover");
        expect(facts.operation.provider_operation_id).toBe("17910000000000001");
        expect(facts.operation.remote_id).toBe(
          lateAt === "publish" ? "17920000000000001" : null,
        );
        expect(creates).toBe(1);
        expect(publishes).toBe(lateAt === "publish" ? 1 : 0);
        expect(facts.usage).toEqual({ used: "0", held: "1" });
        const [observer] =
          await h.client`SELECT observer_user_id FROM publishing_pilot_post_operations WHERE workspace_id=${fixture.owner.workspaceId}`;
        expect(observer.observer_user_id).toBe(next.actor.userId);
        const manualStatuses = [recheck.status];
        if (lateAt === "publish") {
          const [currentWorkspace] =
            await h.client`SELECT version FROM identity_workspaces WHERE id=${fixture.owner.workspaceId}`;
          await transferN3Ownership(
            h.db,
            nextActor,
            fixture.owner.workspaceId,
            fixture.actor.userId,
            currentWorkspace.version,
          );
          bound.clerkId = fixture.owner.actor.clerkUserId;
          const returned = await requireActor();
          expect(returned.userId).toBe(fixture.actor.userId);
          for (let i = 0; i < 2; i++) {
            facts = await n2Facts(fixture.owner.workspaceId);
            const nextRead = await recheckN2Route(
              n2Request(
                fixture.owner.workspaceId,
                `${review.placementId}/recheck`,
                {
                  requestKey: randomUUID(),
                  operationId: facts.operation.id,
                  expectedVersion: facts.operation.version,
                },
              ),
            );
            expect(nextRead.status).toBe(200);
            manualStatuses.push(nextRead.status);
            await n2Due(fixture.owner.workspaceId);
            expect((await n2Run()).status).toBe(200);
          }
          facts = await n2Facts(fixture.owner.workspaceId);
          const fourth = await recheckN2Route(
            n2Request(
              fixture.owner.workspaceId,
              `${review.placementId}/recheck`,
              {
                requestKey: randomUUID(),
                operationId: facts.operation.id,
                expectedVersion: facts.operation.version,
              },
            ),
          );
          expect(fourth.status).toBe(409);
          manualStatuses.push(fourth.status);
          expect(creates).toBe(1);
          expect(publishes).toBe(1);
          const [audits] =
            await h.client`SELECT count(*)::int AS n,min(created_at)::text AS first_at FROM identity_audit_events WHERE workspace_id=${fixture.owner.workspaceId} AND action='publishing.post.rechecked' AND target_type='publication_operation' AND target_id=${facts.operation.id}`;
          expect(audits.n).toBe(3);
          expect(facts.usage).toEqual({ used: "0", held: "1" });
          const [persistedObserver] =
            await h.client`SELECT observer_user_id FROM publishing_pilot_post_operations WHERE workspace_id=${fixture.owner.workspaceId}`;
          expect(persistedObserver.observer_user_id).toBe(next.actor.userId);
        }
        saveN2Evidence(
          `${process.env.V3_NEGATIVE_EVIDENCE_DIR}/late-${lateAt}.json`,
          JSON.stringify(
            {
              scope:
                "Actual original private HTTP observation; test-only scheduling pause BEFORE original writer; actual61s lease expiry, default worker, real Identity ownership/removal, exact original late inbox→mounted readonly recover; no phase/lease/fence/time/provider-ID mutation",
              namespace: h.namespace,
              lateAt,
              sourcePhase: phase.id,
              sourceFence: String(phase.job_fence),
              fenceAfterOtherWorker: String(afterLease.fence),
              late,
              manualStatuses,
              creates,
              publishes,
              facts,
            },
            null,
            2,
          ) + "\n",
        );
      } finally {
        release();
        if (original) await original;
        Reflect.deleteProperty(globalThis, symbol);
      }
    },
    300000,
  );
});
