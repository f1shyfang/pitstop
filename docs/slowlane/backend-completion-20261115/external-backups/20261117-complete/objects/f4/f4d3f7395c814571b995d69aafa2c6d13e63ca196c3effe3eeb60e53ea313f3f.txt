import { randomBytes, randomUUID } from "node:crypto";
import { writeFileSync as saveRaceEvidence } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as confirmRoute } from "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route";
import { POST as reviewRoute } from "@/app/api/publishing/workspaces/[workspaceId]/placements/review/route";
import type { AppDb } from "@/lib/db";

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
  it("AUTHOR V3 serializes genuine fiftieth/fifty-first confirmations on the original shared lifetime50", async () => {
    const fixture = await createGenuineInstagramReviewFixture(h, bound);
    let graphGets = 0,
      mutationHttp = 0;
    bound.transport = async (input, init) => {
      const u = new URL(input instanceof Request ? input.url : String(input));
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      if (method !== "GET") {
        mutationHttp++;
        throw new Error(
          "No worker/provider mutation is authorized in this admission fixture",
        );
      }
      if (u.origin === "https://graph.facebook.com") {
        graphGets++;
        const response = controlledInstagramGraph(input, init);
        if (response) return response;
      }
      throw new Error("unowned_admission_fixture_HTTP");
    };
    const send = (path: string, body: unknown) =>
      new Request(
        `${origin}/api/publishing/workspaces/${fixture.owner.workspaceId}/placements/${path}`,
        {
          method: "POST",
          headers: {
            origin,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        },
      );
    const prepare = async () => {
      const response = await reviewRoute(send("review", fixture.reviewInput()));
      const result = await response.json();
      expect(response.status, JSON.stringify(result)).toBe(200);
      return result.data;
    };
    const confirm = (
      review: Awaited<ReturnType<typeof prepare>>,
      key: string,
    ) =>
      confirmRoute(
        send("confirm", {
          requestKey: key,
          placementId: review.placementId,
          expectedRevision: review.revision,
          reviewDigest: review.digest,
        }),
      );
    for (let i = 0; i < 49; i++) {
      const review = await prepare();
      const response = await confirm(review, randomUUID());
      expect(
        response.status,
        JSON.stringify(await response.clone().json()),
      ).toBe(200);
    }
    expect(
      await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${fixture.owner.workspaceId} AND meter='publishing.posts'`,
    ).toEqual([{ used: "0", held: "49" }]);
    const reviews = [await prepare(), await prepare()],
      keys = [randomUUID(), randomUUID()],
      readsBefore = graphGets;
    const responses = await Promise.all(
        reviews.map((review, index) => confirm(review, keys[index])),
      ),
      bodies = await Promise.all(responses.map((response) => response.json()));
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 429,
    ]);
    const winner = responses.findIndex((response) => response.status === 200),
      loser = 1 - winner;
    expect(bodies[loser].error.code).toBe("RATE_LIMITED");
    expect(graphGets).toBe(readsBefore);
    expect(mutationHttp).toBe(0);
    const [counts] =
      await h.client`SELECT (SELECT count(*)::int FROM publishing_pilot_post_operations WHERE workspace_id=${fixture.owner.workspaceId}) AS originals,(SELECT count(*)::int FROM publishing_jobs WHERE workspace_id=${fixture.owner.workspaceId}) AS jobs,(SELECT count(*)::int FROM billing_pilot_reservations r JOIN publishing_pilot_post_operations o ON o.workspace_id=r.workspace_id AND o.reservation_id=r.id WHERE r.workspace_id=${fixture.owner.workspaceId} AND r.state='held') AS held_original_reservations,(SELECT sum(l.requested)::text FROM billing_pilot_reservation_lines l JOIN publishing_pilot_post_operations o ON o.workspace_id=l.workspace_id AND o.reservation_id=l.reservation_id WHERE o.workspace_id=${fixture.owner.workspaceId} AND l.meter='publishing.posts') AS requested`;
    expect(counts).toEqual({
      originals: 50,
      jobs: 50,
      held_original_reservations: 50,
      requested: "50",
    });
    expect(
      await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${fixture.owner.workspaceId} AND meter='publishing.posts'`,
    ).toEqual([{ used: "0", held: "50" }]);
    const replay = await confirm(reviews[winner], keys[winner]);
    expect(replay.status, JSON.stringify(await replay.clone().json())).toBe(
      200,
    );
    expect((await replay.json()).data).toEqual(bodies[winner].data);
    expect(
      await h.client`SELECT count(*)::int AS n FROM publishing_pilot_post_operations WHERE workspace_id=${fixture.owner.workspaceId}`,
    ).toEqual([{ n: 50 }]);
    expect(mutationHttp).toBe(0);
    expect(graphGets).toBe(readsBefore);
    saveRaceEvidence(
      `${process.env.V3_RACE_EVIDENCE_DIR}/admission-limits.json`,
      JSON.stringify(
        {
          scope:
            "AUTHOR genuine mounted V3 review/confirm shared50 boundary; no worker/provider mutations",
          namespace: h.namespace,
          statuses: responses.map((r) => r.status),
          loserCode: bodies[loser].error.code,
          counts,
          usage: { used: "0", held: "50" },
          mutationHttp,
          graphGets,
          winningStoredKeyReplay: replay.status,
        },
        null,
        2,
      ) + "\n",
    );
  }, 240000);
});
