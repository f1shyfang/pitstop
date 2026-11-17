import { randomBytes, randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as workerRoute } from "@/app/api/internal/jobs/publishing/run/route";
import { POST as confirmRoute } from "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route";
import { POST as reviewRoute } from "@/app/api/publishing/workspaces/[workspaceId]/placements/review/route";
import type { AppDb } from "@/lib/db";
import {
  removeMemberWithDb,
  transferOwnershipWithDb,
} from "@/modules/identity/application/workspaces";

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
    blockedRetentions: new Set<string>(),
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
vi.mock(
  "@/modules/creative/infrastructure/instagram-distribution-media",
  async (original) => {
    const actual =
      await original<
        typeof import("@/modules/creative/infrastructure/instagram-distribution-media")
      >();
    return {
      ...actual,
      releaseOriginalInstagramCopyRetentionInTransaction: async (
        ...args: Parameters<
          typeof actual.releaseOriginalInstagramCopyRetentionInTransaction
        >
      ) => {
        if (bound.blockedRetentions.has(args[2].operationId))
          throw new Error("controlled_local_retention_release_blocked");
        return actual.releaseOriginalInstagramCopyRetentionInTransaction(
          ...args,
        );
      },
    };
  },
);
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
    bound.blockedRetentions.clear();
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
  it("fairly merges real queued terminal cleanup with regular work and advances past a failed older cleanup", async () => {
    const fixture = await createGenuineInstagramReviewFixture(h, bound);
    const owner = fixture.owner;
    const originals: { operationId: string; placementId: string }[] = [];
    const future = Date.now() + 65000;
    for (let index = 0; index < 3; index++) {
      const input = {
        ...fixture.reviewInput(),
        localDateTime: new Date(index === 2 ? future : Date.now() + 2000)
          .toISOString()
          .slice(0, 23),
      };
      const response = await reviewRoute(
        new Request(
          origin +
            `/api/publishing/workspaces/${owner.workspaceId}/placements/review`,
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
      );
      const data = await response.json();
      expect(response.status, JSON.stringify(data)).toBe(200);
      const confirmed = await confirmRoute(
        new Request(
          origin +
            `/api/publishing/workspaces/${owner.workspaceId}/placements/confirm`,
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
        confirmed.status,
        JSON.stringify(await confirmed.clone().json()),
      ).toBe(200);
      const [operation] =
        await h.client`SELECT id FROM publishing_pilot_post_operations WHERE workspace_id=${owner.workspaceId} AND placement_id=${data.data.placementId}`;
      originals.push({
        operationId: String(operation.id),
        placementId: data.data.placementId,
      });
    }
    expect(
      await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${owner.workspaceId} AND meter='publishing.posts'`,
    ).toEqual([{ used: "0", held: "3" }]);
    const next = await h.ownerFixture();
    // Ordinary fixture membership prerequisite only; ownership transfer and
    // initiator removal are the real Identity mutations with real Clerk actors.
    await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${owner.workspaceId},${next.actor.userId})`;
    const [workspace] =
      await h.client`SELECT version FROM identity_workspaces WHERE id=${owner.workspaceId}`;
    await transferOwnershipWithDb(
      h.db,
      fixture.actor,
      owner.workspaceId,
      next.actor.userId,
      workspace.version,
    );
    bound.clerkId = next.actor.clerkUserId;
    const nextActor = await requireActor();
    expect(nextActor.userId).toBe(next.actor.userId);
    await removeMemberWithDb(
      h.db,
      nextActor,
      owner.workspaceId,
      fixture.actor.userId,
    );
    bound.blockedRetentions.add(originals[0].operationId);
    bound.blockedRetentions.add(originals[1].operationId);
    const run = () =>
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
    async function waitDue(operationId: string) {
      const end = performance.now() + 12000;
      while (performance.now() < end) {
        const [j] =
          await h.client`SELECT j.not_before<=clock_timestamp() AS due FROM publishing_jobs j JOIN publishing_pilot_post_operations o ON o.workspace_id=j.workspace_id AND o.job_id=j.id WHERE o.workspace_id=${owner.workspaceId} AND o.id=${operationId}`;
        if (j.due === true) return;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error("actual_job_not_due_within_physical_bound");
    }
    for (let i = 0; i < 2; i++) {
      await waitDue(originals[i].operationId);
      const result = await run();
      expect(result.status).toBe(200);
    }
    const queued =
      await h.client`SELECT o.id,o.placement_id,r.state FROM publishing_pilot_post_operations o JOIN billing_pilot_reservations r ON r.id=o.reservation_id JOIN publishing_jobs j ON j.workspace_id=o.workspace_id AND j.id=o.job_id WHERE o.workspace_id=${owner.workspaceId} AND o.final_outcome_id IS NOT NULL ORDER BY j.not_before,j.id`;
    expect(queued).toHaveLength(2);
    expect(queued.every((r) => r.state === "released")).toBe(true);
    expect(
      await h.client`SELECT * FROM creative_instagram_copy_retentions WHERE workspace_id=${owner.workspaceId} AND released_at IS NULL`,
    ).toHaveLength(3);
    bound.blockedRetentions.delete(String(queued[1].id));
    const started = performance.now();
    await new Promise((r) => setTimeout(r, 66000));
    await waitDue(String(queued[0].id));
    await waitDue(originals[2].operationId);
    expect(performance.now() - started).toBeGreaterThanOrEqual(66000);
    const firstRetry = await run();
    expect(firstRetry.status).toBe(200);
    const [regular] =
      await h.client`SELECT final_outcome_id FROM publishing_pilot_post_operations WHERE workspace_id=${owner.workspaceId} AND id=${originals[2].operationId}`;
    expect(regular.final_outcome_id).toBeNull();
    const secondRetry = await run();
    expect(secondRetry.status).toBe(200);
    const [healthy] =
      await h.client`SELECT released_at FROM creative_instagram_copy_retentions WHERE workspace_id=${owner.workspaceId} AND placement_id=${queued[1].placement_id}`;
    const [blocked] =
      await h.client`SELECT released_at FROM creative_instagram_copy_retentions WHERE workspace_id=${owner.workspaceId} AND placement_id=${queued[0].placement_id}`;
    expect(healthy.released_at).not.toBeNull();
    expect(blocked.released_at).toBeNull();
    expect(
      await h.client`SELECT * FROM publishing_pilot_post_phases WHERE workspace_id=${owner.workspaceId}`,
    ).toHaveLength(0);
    expect(
      await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${owner.workspaceId} AND meter='publishing.posts'`,
    ).toEqual([{ used: "0", held: "1" }]);
  }, 120000);
});
