import { randomBytes, randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as providerMediaRoute } from "@/app/api/creative/provider-media/route";
import { POST as workerRoute } from "@/app/api/internal/jobs/publishing/run/route";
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
  it("denies new worker HTTP after actual authorization COMMIT-ACK configuration loss and permits the restored original configuration", async () => {
    const fixture = await createGenuineInstagramReviewFixture(h, bound),
      owner = fixture.owner;
    const originalDb = h.db,
      originalUse = process.env.PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON!,
      originalKeys = process.env.PUBLISHING_KEYRING_KEYS!;
    let targetId = "",
      mode = "unchanged",
      commits = 0,
      changed = false,
      graphReads = 0,
      absentAtFetch = false,
      creates = 0;
    bound.db = new Proxy(originalDb, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (property === "transaction")
          return async (
            run: Parameters<typeof originalDb.transaction>[0],
            options: Parameters<typeof originalDb.transaction>[1],
          ) => {
            const result = await originalDb.transaction(run, options);
            if (targetId && !changed) {
              const [row] =
                await h.client`SELECT p.id FROM publishing_pilot_post_operations o JOIN publishing_pilot_post_phases p ON p.workspace_id=o.workspace_id AND p.id=o.current_phase_id WHERE o.workspace_id=${owner.workspaceId} AND o.id=${targetId} AND o.state='dispatched' AND p.kind='preflight'`;
              if (row && ++commits === 2 && mode !== "unchanged") {
                changed = true;
                if (mode === "remove-use")
                  vi.stubEnv("PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON", "");
                else if (mode === "change-use") {
                  const manifest = JSON.parse(originalUse);
                  manifest.allowedDiscoveryUseEvidenceSha256 = "d".repeat(64);
                  vi.stubEnv(
                    "PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON",
                    JSON.stringify(manifest),
                  );
                } else vi.stubEnv("PUBLISHING_KEYRING_KEYS", "");
              }
            }
            return result;
          };
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    bound.transport = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin === "https://graph.facebook.com") {
        graphReads++;
        absentAtFetch ||=
          !process.env.PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON ||
          !process.env.PUBLISHING_KEYRING_KEYS;
        if (
          url.pathname === "/v27.0/17840000000000001/media" &&
          init?.method === "POST"
        ) {
          creates++;
          const source = new URLSearchParams(String(init.body)).get(
            "video_url",
          );
          if (!source) throw new Error("genuine_original_source_missing");
          const response = await providerMediaRoute(new Request(source));
          expect(response.status).toBe(200);
          expect((await response.arrayBuffer()).byteLength).toBe(
            fixture.ready.byteLength,
          );
          return Response.json({ id: "17910000000000001" });
        }
        if (url.pathname === "/v27.0/17910000000000001")
          return Response.json({
            id: "17910000000000001",
            status_code: "FINISHED",
          });
        const actual = controlledInstagramGraph(input, init);
        if (actual) return actual;
      }
      return fixture.backend.transport(input, init);
    };
    async function waitDue(id: string) {
      const cutoff = performance.now() + 12000;
      while (performance.now() < cutoff) {
        const [j] =
          await h.client`SELECT j.not_before<=clock_timestamp() AS due FROM publishing_jobs j JOIN publishing_pilot_post_operations o ON o.workspace_id=j.workspace_id AND o.job_id=j.id WHERE o.workspace_id=${owner.workspaceId} AND o.id=${id}`;
        if (j.due === true) return;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error("actual_db_due_not_observed");
    }
    try {
      for (const nextMode of [
        "remove-use",
        "change-use",
        "remove-keyring",
        "unchanged",
      ]) {
        mode = nextMode;
        vi.stubEnv("PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON", originalUse);
        vi.stubEnv("PUBLISHING_KEYRING_KEYS", originalKeys);
        targetId = "";
        commits = 0;
        changed = false;
        graphReads = 0;
        absentAtFetch = false;
        const input = {
          ...fixture.reviewInput(),
          localDateTime: new Date(Date.now() + 2000).toISOString().slice(0, 23),
        };
        const review = await reviewRoute(
            new Request(
              `${origin}/api/publishing/workspaces/${owner.workspaceId}/placements/review`,
              {
                method: "POST",
                headers: {
                  origin,
                  "sec-fetch-site": "same-origin",
                  "content-type": "application/json",
                },
                body: JSON.stringify(input),
              },
            ),
          ),
          data = await review.json();
        expect(review.status, JSON.stringify(data)).toBe(200);
        const confirm = await confirmRoute(
          new Request(
            `${origin}/api/publishing/workspaces/${owner.workspaceId}/placements/confirm`,
            {
              method: "POST",
              headers: {
                origin,
                "sec-fetch-site": "same-origin",
                "content-type": "application/json",
              },
              body: JSON.stringify({
                requestKey: randomUUID(),
                placementId: data.data.placementId,
                expectedRevision: 1,
                reviewDigest: data.data.digest,
              }),
            },
          ),
        );
        expect(
          confirm.status,
          JSON.stringify(await confirm.clone().json()),
        ).toBe(200);
        const [op] =
          await h.client`SELECT id FROM publishing_pilot_post_operations WHERE workspace_id=${owner.workspaceId} AND placement_id=${data.data.placementId}`;
        targetId = String(op.id);
        graphReads = 0;
        await waitDue(targetId);
        const response = await workerRoute(
          new Request(origin + "/api/internal/jobs/publishing/run", {
            method: "POST",
            headers: {
              authorization: "Bearer " + process.env.INTERNAL_JOB_TOKEN,
              "content-type": "application/json",
            },
            body: JSON.stringify({ maxJobs: 1 }),
          }),
        );
        expect(
          response.status,
          JSON.stringify(await response.clone().json()),
        ).toBe(200);
        const outcomes =
          await h.client`SELECT r.kind,r.reason FROM publishing_pilot_post_outcomes r WHERE workspace_id=${owner.workspaceId} AND operation_id=${targetId}`;
        if (mode === "unchanged") {
          expect(changed).toBe(false);
          expect(graphReads).toBeGreaterThan(0);
          expect(creates).toBe(1);
          expect(outcomes.some((r) => r.kind === "container")).toBe(true);
        } else {
          expect(changed).toBe(true);
          expect(commits).toBe(2);
          expect(graphReads).toBe(0);
          expect(absentAtFetch).toBe(false);
          expect(outcomes).toEqual([
            {
              kind: "nonsubmitted",
              reason: "local_precondition_before_dispatch",
            },
          ]);
        }
      }
      const frozen = Reflect.get(
        globalThis,
        Symbol.for("slowlane.instagram.observation.frozen"),
      );
      expect(Array.isArray(frozen)).toBe(true);
      expect(frozen.length).toBeGreaterThanOrEqual(6);
      expect(
        frozen.every((entry: { ownedFrozen: boolean }) => entry.ownedFrozen),
      ).toBe(true);
      expect(
        await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${owner.workspaceId} AND meter='publishing.posts'`,
      ).toEqual([{ used: "0", held: "4" }]);
      expect(
        await h.client`SELECT * FROM creative_instagram_copy_retentions WHERE workspace_id=${owner.workspaceId} AND released_at IS NULL`,
      ).toHaveLength(4);
    } finally {
      bound.db = originalDb;
      vi.stubEnv("PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON", originalUse);
      vi.stubEnv("PUBLISHING_KEYRING_KEYS", originalKeys);
    }
  }, 120000);
});
