import { randomBytes, randomUUID } from "node:crypto";
import { writeFileSync as saveN1Evidence } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import { createAnnotationService } from "@/modules/creative/application/annotations";

import { createInstagramCopyBudget } from "@/modules/creative/infrastructure/instagram-copy-budget";
import { createInstagramCopyIdentity } from "@/modules/creative/infrastructure/instagram-copy-identity";

import { postgresAnnotationRepository } from "@/modules/creative/infrastructure/postgres-annotation-repository";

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
  function n1Request(workspaceId: string, input: unknown) {
    return new Request(
      `${origin}/api/publishing/workspaces/${workspaceId}/placements/review`,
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
  async function n1Counts(workspaceId: string) {
    const [row] =
      await h.client`SELECT (SELECT count(*)::int FROM publishing_instagram_review_requests WHERE workspace_id=${workspaceId}) AS requests,(SELECT count(*)::int FROM publishing_instagram_hashtag_attempts WHERE workspace_id=${workspaceId}) AS attempts,(SELECT count(*)::int FROM publishing_instagram_review_receipts WHERE workspace_id=${workspaceId}) AS receipts,(SELECT count(*)::int FROM publishing_placements WHERE workspace_id=${workspaceId}) AS placements,(SELECT count(*)::int FROM publishing_jobs WHERE workspace_id=${workspaceId}) AS jobs,(SELECT used::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='publishing.posts') AS used,(SELECT held::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='publishing.posts') AS held`;
    return row;
  }
  function n1Save(name: string, value: unknown) {
    saveN1Evidence(
      `${process.env.V3_NEGATIVE_EVIDENCE_DIR}/${name}.json`,
      JSON.stringify(value, null, 2) + "\n",
    );
  }
  it("N1 keeps concurrent original review identity and replays without provider configuration or new effects", async () => {
    const fixture = await createGenuineInstagramReviewFixture(h, bound),
      input = fixture.reviewInput(),
      savedSession = bound.sessionId;
    let graphReads = 0,
      release!: () => void,
      arrived!: () => void;
    const blocked = new Promise<void>((resolve) => (release = resolve)),
      atFirstGraph = new Promise<void>((resolve) => (arrived = resolve));
    bound.transport = async (url, init) => {
      graphReads++;
      if (graphReads === 1) {
        arrived();
        await blocked;
      }
      const response = controlledInstagramGraph(url, init);
      if (!response) throw Error("unexpected_N1_controlled_request");
      return response;
    };
    const original = reviewRoute(n1Request(fixture.owner.workspaceId, input));
    let pendingStatus: number | undefined;
    try {
      await Promise.race([
        atFirstGraph,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(Error("genuine_first_Graph_not_reached")),
            12000,
          ),
        ),
      ]);
      const pending = await reviewRoute(
          n1Request(fixture.owner.workspaceId, input),
        ),
        body = await pending.json();
      pendingStatus = pending.status;
      expect(pending.status, JSON.stringify(body)).toBe(409);
      expect(body.error.fields.instagramReview).toBe("in_progress");
      expect(graphReads).toBe(1);
    } finally {
      release();
    }
    const first = await original,
      firstBody = await first.json();
    expect(first.status, JSON.stringify(firstBody)).toBe(200);
    const counts = await n1Counts(fixture.owner.workspaceId),
      reads = graphReads;
    vi.stubEnv("PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON", "");
    const replay = await reviewRoute(
      n1Request(fixture.owner.workspaceId, input),
    );
    expect(replay.status).toBe(200);
    expect((await replay.json()).data).toEqual(firstBody.data);
    expect(graphReads).toBe(reads);
    expect(await n1Counts(fixture.owner.workspaceId)).toEqual(counts);
    const changed = await reviewRoute(
      n1Request(fixture.owner.workspaceId, {
        ...input,
        caption: input.caption + " changed",
      }),
    );
    expect(changed.status).toBe(403);
    expect(graphReads).toBe(reads);
    bound.sessionId = savedSession + "-new";
    const otherSession = await reviewRoute(
      n1Request(fixture.owner.workspaceId, input),
    );
    expect(otherSession.status).toBe(403);
    bound.sessionId = savedSession;
    const originalKeys = JSON.parse(process.env.PUBLISHING_KEYRING_KEYS!),
      oldKey = process.env.PUBLISHING_KEYRING_ACTIVE_ID!;
    vi.stubEnv(
      "PUBLISHING_KEYRING_KEYS",
      JSON.stringify({
        ...originalKeys,
        "n1-rotated-key": randomBytes(32).toString("base64"),
      }),
    );
    vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "n1-rotated-key");
    const retained = await reviewRoute(
      n1Request(fixture.owner.workspaceId, input),
    );
    expect(retained.status).toBe(200);
    expect((await retained.json()).data).toEqual(firstBody.data);
    vi.stubEnv(
      "PUBLISHING_KEYRING_KEYS",
      JSON.stringify({ "n1-rotated-key": randomBytes(32).toString("base64") }),
    );
    const removed = await reviewRoute(
      n1Request(fixture.owner.workspaceId, input),
    );
    expect(removed.status).toBe(503);
    expect(graphReads).toBe(reads);
    expect(await n1Counts(fixture.owner.workspaceId)).toEqual(counts);
    expect(counts).toMatchObject({
      requests: 1,
      attempts: 1,
      receipts: 1,
      placements: 1,
      jobs: 0,
      used: "0",
      held: "0",
    });
    n1Save("same-key-replay", {
      scope:
        "genuine current Actor/AppTx/mounted review, one held Graph barrier; exact original key replay and session/key checks; no credential DTO or provider fact seeded",
      namespace: h.namespace,
      pendingStatus,
      firstStatus: first.status,
      reads,
      counts,
      oldKeyRetainedReplay: true,
      removedOriginalKeyDenied: true,
    });
  }, 120000);
  it.each(["provider-rate-limit", "annotation-changed"] as const)(
    "N1 retains committed attempted tag with no receipt or post hold: %s",
    async (mode) => {
      const fixture = await createGenuineInstagramReviewFixture(h, bound),
        input = fixture.reviewInput();
      let graphReads = 0,
        changed = false;
      bound.transport = async (url, init) => {
        const parsed = new URL(url instanceof Request ? url.url : String(url));
        graphReads++;
        if (
          mode === "provider-rate-limit" &&
          parsed.pathname.endsWith("/content_publishing_limit")
        )
          return new Response(
            JSON.stringify({
              error: {
                code: 4,
                message: "controlled provider rate unavailable",
              },
            }),
            { status: 429, headers: { "content-type": "application/json" } },
          );
        if (
          mode === "annotation-changed" &&
          parsed.pathname.endsWith("/top_media")
        ) {
          const [head] =
            await h.client`SELECT version FROM creative_annotation_heads WHERE workspace_id=${fixture.owner.workspaceId} AND variant_id=${fixture.creativeVersionId}`;
          const identity = createInstagramCopyIdentity(
            h.db,
            fixture.owner.workspaceId,
            createInstagramCopyBudget(),
          );
          await identity.withWorkspaceMutation(
            request(fixture.owner.workspaceId, "annotations", {}),
            "member",
            async (principal, tx) =>
              createAnnotationService(postgresAnnotationRepository).append(
                tx,
                principal,
                fixture.creativeVersionId,
                {
                  expectedVersion: Number(head.version),
                  caption: fixture.caption + " revised",
                  feedback: null,
                },
              ),
          );
          changed = true;
        }
        const response = controlledInstagramGraph(url, init);
        if (!response) throw Error("unexpected_N1_controlled_request");
        return response;
      };
      const response = await reviewRoute(
          n1Request(fixture.owner.workspaceId, input),
        ),
        body = await response.json(),
        counts = await n1Counts(fixture.owner.workspaceId);
      expect(response.status, JSON.stringify(body)).toBe(
        mode === "annotation-changed" ? 409 : 503,
      );
      if (mode === "annotation-changed") expect(changed).toBe(true);
      expect(graphReads).toBeGreaterThan(0);
      expect(counts).toMatchObject({
        requests: 1,
        attempts: 1,
        receipts: 0,
        placements: 0,
        jobs: 0,
        used: "0",
        held: "0",
      });
      const reads = graphReads,
        replay = await reviewRoute(n1Request(fixture.owner.workspaceId, input));
      expect([403, 409]).toContain(replay.status);
      expect(graphReads).toBe(reads);
      expect(await n1Counts(fixture.owner.workspaceId)).toEqual(counts);
      n1Save(mode, {
        namespace: h.namespace,
        status: response.status,
        replayStatus: replay.status,
        graphReads,
        changed,
        counts,
        scope:
          "actual fixed Graph rate response or actual annotation append via current Actor/Creative service, original immutable attempted tag retained",
      });
    },
    120000,
  );
  it("N1 original ten-second TxA COMMIT acknowledgement cannot start provider GET", async () => {
    const fixture = await createGenuineInstagramReviewFixture(h, bound),
      input = fixture.reviewInput(),
      actualDb = h.db;
    let graphReads = 0,
      delayed = false;
    bound.transport = async () => {
      graphReads++;
      throw Error("N1_HTTP_after_original_deadline");
    };
    bound.db = new Proxy(actualDb, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (property === "transaction")
          return async (
            run: Parameters<typeof actualDb.transaction>[0],
            options: Parameters<typeof actualDb.transaction>[1],
          ) => {
            const result = await actualDb.transaction(run, options);
            if (!delayed) {
              const [row] =
                await h.client`SELECT count(*)::int AS n FROM publishing_instagram_review_requests WHERE workspace_id=${fixture.owner.workspaceId} AND execution_state='prepared'`;
              if (Number(row.n) === 1) {
                delayed = true;
                await new Promise((resolve) => setTimeout(resolve, 10250));
              }
            }
            return result;
          };
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const began = performance.now();
    try {
      const response = await reviewRoute(
          n1Request(fixture.owner.workspaceId, input),
        ),
        body = await response.json(),
        counts = await n1Counts(fixture.owner.workspaceId);
      expect(delayed).toBe(true);
      expect(response.status, JSON.stringify(body)).toBe(503);
      expect(graphReads).toBe(0);
      expect(performance.now() - began).toBeGreaterThanOrEqual(10250);
      expect(counts).toMatchObject({
        requests: 1,
        attempts: 1,
        receipts: 0,
        placements: 0,
        jobs: 0,
        used: "0",
        held: "0",
      });
      n1Save("TxA-original-deadline", {
        namespace: h.namespace,
        status: response.status,
        graphReads,
        physicalElapsedMs: performance.now() - began,
        counts,
        actualCommittedTransaction: true,
      });
    } finally {
      bound.db = actualDb;
    }
  }, 120000);
  it("N1 post-provider workspace lock retains original ten-second deadline and rolls back receipt", async () => {
    const fixture = await createGenuineInstagramReviewFixture(h, bound),
      input = fixture.reviewInput();
    let graphReads = 0,
      release!: () => void,
      locked = false,
      lockDone: Promise<unknown> | undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    bound.transport = async (url, init) => {
      const parsed = new URL(url instanceof Request ? url.url : String(url));
      graphReads++;
      if (parsed.pathname.endsWith("/top_media")) {
        let acquired!: () => void;
        const barrier = new Promise<void>((resolve) => (acquired = resolve));
        lockDone = h.client.begin(async (tx) => {
          await tx`SELECT id FROM identity_workspaces WHERE id=${fixture.owner.workspaceId} FOR UPDATE`;
          locked = true;
          acquired();
          await held;
        });
        await barrier;
      }
      const response = controlledInstagramGraph(url, init);
      if (!response) throw Error("unexpected_N1_controlled_request");
      return response;
    };
    const began = performance.now();
    try {
      const response = await reviewRoute(
          n1Request(fixture.owner.workspaceId, input),
        ),
        body = await response.json(),
        counts = await n1Counts(fixture.owner.workspaceId);
      expect(locked).toBe(true);
      expect(response.status, JSON.stringify(body)).toBe(503);
      expect(performance.now() - began).toBeLessThan(13000);
      expect(graphReads).toBe(6);
      expect(counts).toMatchObject({
        requests: 1,
        attempts: 1,
        receipts: 0,
        placements: 0,
        jobs: 0,
        used: "0",
        held: "0",
      });
      n1Save("TxB-original-deadline", {
        namespace: h.namespace,
        status: response.status,
        physicalElapsedMs: performance.now() - began,
        graphReads,
        lockStillHeldAtResponse: locked,
        counts,
        scope:
          "actual workspace FOR UPDATE on independent native transaction; no timestamp mutation or fresh deadline",
      });
    } finally {
      release();
      await lockDone;
    }
  }, 120000);
});
