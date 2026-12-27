import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as providerMediaRoute } from "@/app/api/creative/provider-media/route";
import { POST as workerRoute } from "@/app/api/internal/jobs/publishing/run/route";
import { POST as confirmRoute } from "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route";
import { POST as reviewRoute } from "@/app/api/publishing/workspaces/[workspaceId]/placements/review/route";
import type { AppDb, AppTx } from "@/lib/db";
import {
  removeMemberWithDb,
  transferOwnershipWithDb,
} from "@/modules/identity/application/workspaces";
import type { PublishingOwnerContext } from "@/modules/publishing/application/ports";
import { listPlanningOrganicAccountsInTransaction } from "@/modules/publishing/composition";
import {
  connectOwnedInstagram,
  controlledInstagramGraph,
} from "../../src/test/instagram-v3/connect-owned-instagram";
import { createApprovedInstagramCampaign } from "../../src/test/instagram-v3/create-approved-instagram-campaign";
import {
  cleanupNativeArtifacts,
  createNativeArtifactRoot,
  nativeEvidenceDirectory,
  nativeEvidencePath,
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
import { createAnnotationService } from "@/modules/creative/application/annotations";
import {
  createCreativeService,
  hashCreativeInput,
} from "@/modules/creative/application/creative-service";
import { createInstagramCopyHandler } from "@/modules/creative/infrastructure/instagram-copy";
import { createInstagramCopyApprovalHandlers } from "@/modules/creative/infrastructure/instagram-copy-approval";
import { createInstagramCopyBudget } from "@/modules/creative/infrastructure/instagram-copy-budget";
import { createInstagramCopyIdentity } from "@/modules/creative/infrastructure/instagram-copy-identity";
import {
  listInstagramPublishingMediaOptionsInTransaction,
  loadReadyInstagramCopyInTransaction,
} from "@/modules/creative/infrastructure/instagram-derived-distribution";
import { postgresAnnotationRepository } from "@/modules/creative/infrastructure/postgres-annotation-repository";
import { createPostgresCreativeRepository } from "@/modules/creative/infrastructure/postgres-creative-repository";
import { type ResearchFixture } from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { createControlledInstagramR2 } from "../../src/test/instagram-v3/controlled-r2";
import { produceReadyVideo } from "../../src/test/instagram-v3/produce-generated-parent.mjs";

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
  it("settles one genuine original public proof and releases retention after current authority and provider configuration loss without network", async () => {
    const owner = await h.ownerFixture({ includePlanning: true });
    bound.clerkId = owner.actor.clerkUserId;
    bound.transport = async (input, init) => {
      const response = controlledInstagramGraph(input, init);
      if (!response) throw new Error("unexpected_fixture_http");
      return response;
    };
    const connected = await connectOwnedInstagram(owner.workspaceId);
    const actor = await requireActor();
    expect(actor.userId).toBe(owner.actor.userId);
    const identity = createInstagramCopyIdentity(
      h.db,
      owner.workspaceId,
      createInstagramCopyBudget(),
    );
    const material = await identity.withWorkspaceMutation(
      request(owner.workspaceId, "creatives", {}),
      "member",
      async (principal, tx) => {
        const creatives = createCreativeService(
          createPostgresCreativeRepository(),
        );
        const creative = await creatives.createCreative(tx, principal, {
          title: "Genuine generated parent",
          formatKey: "ai",
          modeKey: "ai:video",
          origin: { source: "controlled_actual_generation_prerequisites" },
        });
        const variant = await creatives.createVariant(
          tx,
          principal,
          creative.id,
          { input: {}, language: "en" },
        );
        await createAnnotationService(postgresAnnotationRepository).append(
          tx,
          principal,
          variant.id,
          {
            expectedVersion: 1,
            caption: "Approved generated parent #campaign",
            feedback: null,
          },
        );
        return { creativeId: creative.id, variantId: variant.id };
      },
    );
    // Existing legacy generation-credit prerequisites are controlled setup only;
    // the parent itself is produced by the actual factory/runner. No ready rows,
    // captured quota/evidence, grant or copied approval is seeded.
    const catalog = "derived-parent-" + randomUUID(),
      action = {
        feature: "creative_generation",
        units: "7",
        inputSchema: {
          type: "object",
          properties: {
            inputHash: { type: "string", minLength: 64, maxLength: 64 },
            capabilityVersion: { type: "string", minLength: 1, maxLength: 80 },
            operation: { type: "string", minLength: 1, maxLength: 80 },
          },
          required: ["inputHash", "capabilityVersion", "operation"],
          additionalProperties: false,
        },
        outputPolicy: { mode: "fixed", outputCount: 1 },
      },
      snapshot = {
        features: { creative_generation: true },
        generationActions: { "creative.video": action },
      };
    const [account] =
      await h.client`INSERT INTO billing_accounts(owner_actor_id,state,financial_hold) VALUES(${actor.userId},'active',false) RETURNING id`;
    await h.client`INSERT INTO billing_workspace_links(account_id,workspace_id,ownership_version,state) VALUES(${account.id},${owner.workspaceId},${actor.userId},'active')`;
    await h.client`INSERT INTO billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at) VALUES(${catalog},${JSON.stringify(snapshot)}::jsonb,${hashCreativeInput(snapshot)},'controlled-original-generation',clock_timestamp(),clock_timestamp())`;
    await h.client`INSERT INTO billing_subscriptions(account_id,provider,status,catalog_version,plan_key,paid_period_start,paid_period_end,cancel_at_end) VALUES(${account.id},'controlled_gen_fixture','active',${catalog},'controlled_gen_fixture',clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 day',false)`;
    await h.client`INSERT INTO billing_credit_lots(account_id,origin_kind,origin_key,grant_period,units,available,reserved,captured,expired,revoked) VALUES(${account.id},'controlled_gen_fixture',${catalog},'controlled-original',100,100,0,0,0,0)`;
    const dir = work + "/evidence/generated-parent-" + randomUUID();
    await mkdir(dir, { recursive: true });
    const filepath = dir + "/parent.mp4";
    await promisify(execFile)("/usr/bin/ffmpeg", [
      "-nostdin",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=64x64:rate=24",
      "-t",
      "3.1",
      "-c:v",
      "libx264",
      "-threads",
      "1",
      "-pix_fmt",
      "yuv420p",
      filepath,
    ]);
    const bytes = await readFile(filepath),
      manifest = dir + "/actual-parent-storage.json";
    const originalScopes = process.env.INTERNAL_JOB_SCOPES,
      originalToken = process.env.INTERNAL_JOB_TOKEN;
    const parent = await produceReadyVideo({
      root,
      database: h.db,
      actor,
      workspaceId: owner.workspaceId,
      creativeId: material.creativeId,
      variantId: material.variantId,
      bytes,
      filepath,
      objectManifestPath: manifest,
    });
    vi.stubEnv("INTERNAL_JOB_SCOPES", originalScopes);
    vi.stubEnv("INTERNAL_JOB_TOKEN", originalToken);
    const [before] =
      await h.client`SELECT * FROM creative_media WHERE workspace_id=${owner.workspaceId} AND id=${parent.object.assetId}`;
    expect(before.source_job_id).toBe(parent.jobId);
    expect(before.quota_state).toBe("committed");
    const backend = createControlledInstagramR2();
    bound.sdkRequestHandler = backend.sdkRequestHandler;
    await backend.loadProducedObject(manifest);
    bound.transport = async (input, init) =>
      controlledInstagramGraph(input, init) ?? backend.transport(input, init);
    const copy = createInstagramCopyHandler({
      db: h.db,
      storageFactory: (budget) =>
        backend.createStorage({
          deadlineAtMs: Date.now() + budget.remaining(),
          signal: budget.signal,
        }),
    });
    const copyResponse = await copy(
      request(owner.workspaceId, `media/${before.id}/instagram-copy`, {
        expectedVersion: before.version,
        sourceCreativeVersionId: material.variantId,
        consent: "prepare_new_instagram_compatible_copy_v1",
      }),
    );
    const copied = await copyResponse.json();
    expect(copyResponse.status, JSON.stringify(copied)).toBe(200);
    const media = copied.data.media;
    expect(media.id).not.toBe(before.id);
    const [stored] =
      await h.client`SELECT source_job_id,reservation_id,quota_ledger_family,status FROM creative_media WHERE workspace_id=${owner.workspaceId} AND id=${media.id}`;
    expect(stored.source_job_id).toBeNull();
    expect(stored.quota_ledger_family).toBe("pilot");
    expect(stored.status).toBe("ready");
    const approvals = createInstagramCopyApprovalHandlers(h.db),
      previewRequest = () =>
        request(
          owner.workspaceId,
          `media/${media.id}/instagram-copy/approval?creativeVersionId=${material.variantId}`,
        );
    const preview = await approvals.GET(previewRequest()),
      previewData = await preview.json();
    expect(preview.status, JSON.stringify(previewData)).toBe(200);
    const p = previewData.data;
    expect(p.mandatoryDisclosures).toEqual(["synthetic_media"]);
    const userContext = async <T>(
      run: (
        tx: AppTx,
        context: Extract<PublishingOwnerContext, { kind: "user" }>,
      ) => Promise<T>,
    ) =>
      createInstagramCopyIdentity(
        h.db,
        owner.workspaceId,
        createInstagramCopyBudget(),
      ).withWorkspaceRead(previewRequest(), async (_principal, tx) => {
        if (!tx.appTx || !tx.workspaceContext)
          throw new Error("real_app_tx_required");
        return run(tx.appTx, {
          kind: "user",
          actor: tx.workspaceContext.actor,
          workspace: tx.workspaceContext,
        });
      });
    expect(
      await userContext((tx, ctx) =>
        listInstagramPublishingMediaOptionsInTransaction(tx, ctx, {
          creativeVersionId: material.variantId,
        }),
      ),
    ).toEqual([]);
    const key = randomUUID(),
      body = {
        creativeVersionId: material.variantId,
        expectedVariantVersion: p.variantVersion,
        expectedAnnotationRevisionId: p.annotationRevisionId,
        expectedAnnotationHeadVersion: p.annotationHeadVersion,
        expectedSourceVersion: p.sourceVersion,
        consent: "approve_instagram_derived_copy_v1",
      };
    const approved = await approvals.POST(
        request(
          owner.workspaceId,
          `media/${media.id}/instagram-copy/approval`,
          body,
          key,
        ),
      ),
      approvedData = await approved.json();
    expect(approved.status, JSON.stringify(approvedData)).toBe(201);
    const id = approvedData.data.approvalId;
    expect(id).not.toBe(parent.quoteId);
    const ready = await userContext((tx, ctx) =>
      loadReadyInstagramCopyInTransaction(tx, ctx, {
        creativeVersionId: material.variantId,
        assetId: media.id,
        assetVersion: String(media.version),
        approvalId: id,
      }),
    );
    expect(ready.distributionProtocol).toBe("creative_instagram_derived_v1");
    expect(ready.executionApprovalId).toBe(id);
    expect(ready.provenance.sourceId).toBe(copied.data.preparationId);
    expect(ready.mandatoryDisclosures).toEqual(["synthetic_media"]);
    expect(
      await h.client`SELECT * FROM creative_jobs WHERE workspace_id=${owner.workspaceId}`,
    ).toHaveLength(1);
    const originalAfter =
      await h.client`SELECT * FROM creative_media WHERE workspace_id=${owner.workspaceId} AND id=${before.id}`;
    expect(originalAfter[0]).toEqual(before);
    const usageBefore = JSON.stringify(
        await h.client`SELECT * FROM billing_pilot_usage WHERE workspace_id=${owner.workspaceId} ORDER BY meter`,
      ),
      calls = backend.calls.length;
    const replay = await approvals.POST(
      request(
        owner.workspaceId,
        `media/${media.id}/instagram-copy/approval`,
        body,
        key,
      ),
    );
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(approvedData);
    expect(backend.calls).toHaveLength(calls);
    expect(
      JSON.stringify(
        await h.client`SELECT * FROM billing_pilot_usage WHERE workspace_id=${owner.workspaceId} ORDER BY meter`,
      ),
    ).toBe(usageBefore);

    const accounts = await userContext((tx, ctx) =>
      listPlanningOrganicAccountsInTransaction(
        tx,
        ctx.actor,
        owner.workspaceId,
      ),
    );
    const organicAccount = accounts.items.find(
      (a) => a.id === connected.accountId,
    );
    expect(organicAccount?.usable).toBe(true);
    if (!organicAccount) throw new Error("actual_account_missing");
    const campaign = await createApprovedInstagramCampaign({
      actor,
      workspaceId: owner.workspaceId,
      accountId: connected.accountId,
      accountSourceVersion: organicAccount.version,
    });
    const reviewInput = {
      requestKey: randomUUID(),
      creativeVersionId: material.variantId,
      mediaId: media.id,
      assetVersion: String(media.version),
      campaignId: campaign.campaignId,
      accountId: connected.accountId,
      mode: "instagram_reels",
      caption: "Approved generated parent #campaign",
      audience: "public",
      disclosures: ["synthetic_media"],
      providerOptions: {},
      localDateTime: new Date(Date.now() + 2000).toISOString().slice(0, 23),
      timeZone: "UTC",
      instagramReview: {
        derivedApprovalId: id,
        selectedHashtag: "#campaign",
        expectedAccountRevision: "1",
      },
    };
    const reviewRequest = () =>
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
          body: JSON.stringify(reviewInput),
        },
      );
    const beforeReview =
      await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${owner.workspaceId} AND meter='publishing.posts'`;
    const reviewed = await reviewRoute(reviewRequest()),
      reviewedData = await reviewed.json();
    expect(reviewed.status, JSON.stringify(reviewedData)).toBe(200);
    expect(reviewedData.data).toMatchObject({
      revision: 1,
      snapshot: { mode: "instagram_reels", audience: "public" },
    });
    expect(JSON.stringify(reviewedData)).not.toMatch(
      /controlled-original-user|objectKey|immutableObjectVersion|credentialFingerprint|actor_session_hash/,
    );
    expect(
      await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${owner.workspaceId} AND meter='publishing.posts'`,
    ).toEqual(beforeReview);
    expect(
      await h.client`SELECT * FROM publishing_instagram_review_requests WHERE workspace_id=${owner.workspaceId} AND execution_state='complete'`,
    ).toHaveLength(1);
    expect(
      await h.client`SELECT * FROM publishing_instagram_hashtag_attempts WHERE workspace_id=${owner.workspaceId}`,
    ).toHaveLength(1);
    const reviewReplay = await reviewRoute(reviewRequest());
    expect(reviewReplay.status).toBe(200);
    expect((await reviewReplay.json()).data).toEqual(reviewedData.data);

    const confirmedResponse = await confirmRoute(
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
            placementId: reviewedData.data.placementId,
            expectedRevision: reviewedData.data.revision,
            reviewDigest: reviewedData.data.digest,
          }),
        },
      ),
    );
    const confirmed = await confirmedResponse.json();
    expect(confirmedResponse.status, JSON.stringify(confirmed)).toBe(200);
    expect(
      await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${owner.workspaceId} AND meter='publishing.posts'`,
    ).toEqual([{ used: "0", held: "1" }]);
    const [original] =
      await h.client`SELECT id,protocol,provider FROM publishing_pilot_post_operations WHERE workspace_id=${owner.workspaceId}`;
    expect(original).toMatchObject({
      protocol: "pilot_publishing_post_v3",
      provider: "instagram",
    });
    let creates = 0,
      publishes = 0,
      sourceUrl: string | null = null;
    bound.transport = async (input, init) => {
      const u = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      );
      if (u.origin === "https://graph.facebook.com") {
        if (
          u.pathname === "/v27.0/17840000000000001/media" &&
          init?.method === "POST"
        ) {
          const form = new URLSearchParams(String(init.body));
          expect(form.get("media_type")).toBe("REELS");
          expect(form.get("caption")).toBe(
            "Approved generated parent #campaign",
          );
          expect(form.get("is_ai_generated")).toBe("true");
          sourceUrl = form.get("video_url");
          expect(
            sourceUrl?.startsWith(
              origin + "/api/creative/provider-media?t=ig1.",
            ),
          ).toBe(true);
          creates++;
          if (!sourceUrl) throw new Error("original_url_missing");
          const pulled = await providerMediaRoute(new Request(sourceUrl));
          expect(pulled.status).toBe(200);
          const pulledBytes = await pulled.arrayBuffer();
          expect(pulledBytes.byteLength).toBe(ready.byteLength);
          return Response.json({ id: "17910000000000001" });
        }
        if (u.pathname === "/v27.0/17910000000000001") {
          await new Promise((resolve) => setTimeout(resolve, 8500));
          return Response.json({
            id: "17910000000000001",
            status_code: "FINISHED",
          });
        }
        if (
          u.pathname === "/v27.0/17840000000000001/media_publish" &&
          init?.method === "POST"
        ) {
          expect(
            new URLSearchParams(String(init.body)).get("creation_id"),
          ).toBe("17910000000000001");
          publishes++;
          return Response.json({ id: "17920000000000001" });
        }
        if (u.pathname === "/v27.0/17920000000000001")
          return Response.json({
            id: "17920000000000001",
            owner: { id: "17840000000000001" },
            media_type: "VIDEO",
            media_product_type: "REELS",
            is_ai_generated: true,
          });
        if (u.pathname === "/v27.0/17890000000000001/top_media" && publishes)
          return Response.json({ data: [{ id: "17920000000000001" }] });
      }
      return (
        controlledInstagramGraph(input, init) ?? backend.transport(input, init)
      );
    };
    await new Promise((resolve) =>
      setTimeout(
        resolve,
        Math.max(
          0,
          Date.parse(reviewedData.data.snapshot.scheduledAt) - Date.now() + 10,
        ),
      ),
    );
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
    const firstDueEnd = performance.now() + 10000;
    let firstDue = false;
    while (performance.now() < firstDueEnd) {
      const [j] =
        await h.client`SELECT j.not_before<=clock_timestamp() AS due FROM publishing_jobs j JOIN publishing_pilot_post_operations o ON o.workspace_id=j.workspace_id AND o.job_id=j.id WHERE o.workspace_id=${owner.workspaceId} AND o.id=${original.id}`;
      if (j.due === true) {
        firstDue = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(firstDue).toBe(true);
    const first = await run();
    expect(first.status, JSON.stringify(await first.clone().json())).toBe(200);
    const phases =
      await h.client`SELECT kind FROM publishing_pilot_post_phases WHERE workspace_id=${owner.workspaceId} ORDER BY ordinal`;
    expect(phases.map((p) => p.kind)).toEqual([
      "preflight",
      "initialize",
      "probe",
    ]);
    expect(creates).toBe(1);
    expect(publishes).toBe(0);
    expect(sourceUrl).not.toBeNull();
    // At least one real minute passes. Wall-clock corrections can leave the
    // actual persisted job not due after a monotonic timer; a real scheduler
    // also waits for that database predicate. Never mutate its due timestamp.
    const cadenceStarted = performance.now(),
      cadenceWallStarted = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 61000));
    const dueWaitDeadline = performance.now() + 10000;
    let actualDue = false;
    while (performance.now() < dueWaitDeadline) {
      const [due] =
        await h.client`SELECT not_before<=clock_timestamp() AS due FROM publishing_jobs WHERE workspace_id=${owner.workspaceId} AND id=(SELECT job_id FROM publishing_pilot_post_operations WHERE workspace_id=${owner.workspaceId} AND id=${original.id})`;
      if (due?.due === true) {
        actualDue = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(actualDue).toBe(true);
    expect(performance.now() - cadenceStarted).toBeGreaterThanOrEqual(61000);
    console.log(
      "CONTROLLED_REAL_CADENCE",
      JSON.stringify({
        physicalMs: Math.round(performance.now() - cadenceStarted),
        wallMs: Date.now() - cadenceWallStarted,
        actualDue,
      }),
    );
    // A genuine row lock blocks ONLY the original accounting projection hop.
    // No production callback, capability, receipt or result is replaced.
    let announceLocked!: () => void, releaseUsage!: () => void;
    const usageLocked = new Promise<void>((yes) => (announceLocked = yes)),
      usageGate = new Promise<void>((yes) => (releaseUsage = yes));
    const heldTransaction = h.client.begin(async (tx) => {
      const rows =
        await tx`SELECT workspace_id FROM billing_pilot_usage WHERE workspace_id=${owner.workspaceId} AND meter='publishing.posts' FOR UPDATE`;
      if (rows.length !== 1)
        throw new Error("genuine_original_usage_row_required");
      announceLocked();
      await usageGate;
    });
    void heldTransaction.catch(() => undefined);
    let lockTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        usageLocked,
        heldTransaction.then(() => {
          throw new Error("usage_lock_ended_before_original_settlement");
        }),
        new Promise<never>((_resolve, reject) => {
          lockTimer = setTimeout(
            () => reject(new Error("usage_lock_not_acquired")),
            5000,
          );
        }),
      ]);
      clearTimeout(lockTimer);
      const second = await run();
      expect(second.status, JSON.stringify(await second.clone().json())).toBe(
        200,
      );
      expect(
        await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${owner.workspaceId} AND meter='publishing.posts'`,
      ).toEqual([{ used: "0", held: "1" }]);
      expect(
        await h.client`SELECT kind FROM publishing_pilot_post_outcomes WHERE workspace_id=${owner.workspaceId} AND kind='public'`,
      ).toHaveLength(1);
      expect(
        await h.client`SELECT id FROM publishing_instagram_public_receipts WHERE workspace_id=${owner.workspaceId}`,
      ).toHaveLength(1);
      expect(
        await h.client`SELECT reservation_id FROM billing_pilot_settlement_evidence WHERE workspace_id=${owner.workspaceId} AND reservation_id IN (SELECT reservation_id FROM publishing_pilot_post_operations WHERE workspace_id=${owner.workspaceId})`,
      ).toHaveLength(0);
      expect(
        await h.client`SELECT released_at FROM creative_instagram_copy_retentions WHERE workspace_id=${owner.workspaceId}`,
      ).toEqual([{ released_at: null }]);
    } finally {
      clearTimeout(lockTimer);
      releaseUsage();
      await heldTransaction;
    }
    const beforeTerminal = {
      phases:
        await h.client`SELECT id,request_digest,created_at::text FROM publishing_pilot_post_phases WHERE workspace_id=${owner.workspaceId} ORDER BY ordinal`,
      outcomes:
        await h.client`SELECT id,result_hash FROM publishing_pilot_post_outcomes WHERE workspace_id=${owner.workspaceId} ORDER BY created_at,id`,
      receipts:
        await h.client`SELECT id,result_hash FROM publishing_instagram_public_receipts WHERE workspace_id=${owner.workspaceId}`,
      reservationIds:
        await h.client`SELECT reservation_id FROM publishing_pilot_post_operations WHERE workspace_id=${owner.workspaceId}`,
      storageCalls: backend.calls.length,
    };
    const next = await h.ownerFixture();
    await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${owner.workspaceId},${next.actor.userId})`;
    const [workspace] =
      await h.client`SELECT version FROM identity_workspaces WHERE id=${owner.workspaceId}`;
    await transferOwnershipWithDb(
      h.db,
      actor,
      owner.workspaceId,
      next.actor.userId,
      workspace.version,
    );
    bound.clerkId = next.actor.clerkUserId;
    const nextActor = await requireActor();
    expect(nextActor.userId).toBe(next.actor.userId);
    await removeMemberWithDb(h.db, nextActor, owner.workspaceId, actor.userId);
    await h.db.transaction(async (tx) => {
      await tx.execute(
        (await import("drizzle-orm"))
          .sql`UPDATE billing_pilot_grants SET state='revoked',revoked_at=greatest(clock_timestamp(),created_at) WHERE workspace_id=${owner.workspaceId}::uuid`,
      );
    });
    expect(
      await h.client`SELECT user_id FROM identity_memberships WHERE workspace_id=${owner.workspaceId} AND user_id=${actor.userId}`,
    ).toHaveLength(0);
    expect(
      await h.client`SELECT state FROM billing_pilot_grants WHERE workspace_id=${owner.workspaceId}`,
    ).toEqual([{ state: "revoked" }]);
    let forbiddenHttp = 0;
    bound.transport = async () => {
      forbiddenHttp++;
      throw new Error("terminal_only_network_forbidden");
    };
    for (const name of [
      "META_APP_ID",
      "META_APP_SECRET",
      "META_GRAPH_VERSION",
      "PUBLISHING_KEYRING_ACTIVE_ID",
      "PUBLISHING_KEYRING_KEYS",
      "PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON",
      "PUBLISHING_INSTAGRAM_FETCH_POLICY",
    ])
      vi.stubEnv(name, "");
    const dueDeadline = performance.now() + 90000;
    let terminalDue = false;
    while (performance.now() < dueDeadline) {
      const [j] =
        await h.client`SELECT j.not_before<=clock_timestamp() AS due FROM publishing_jobs j JOIN publishing_pilot_post_operations o ON o.workspace_id=j.workspace_id AND o.job_id=j.id WHERE o.workspace_id=${owner.workspaceId} AND o.id=${original.id}`;
      if (j.due === true) {
        terminalDue = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(terminalDue).toBe(true);
    const terminal = await run();
    expect(terminal.status, JSON.stringify(await terminal.clone().json())).toBe(
      200,
    );
    expect(forbiddenHttp).toBe(0);
    expect(backend.calls).toHaveLength(beforeTerminal.storageCalls);
    expect(
      await h.client`SELECT id,request_digest,created_at::text FROM publishing_pilot_post_phases WHERE workspace_id=${owner.workspaceId} ORDER BY ordinal`,
    ).toEqual(beforeTerminal.phases);
    expect(
      await h.client`SELECT id,result_hash FROM publishing_pilot_post_outcomes WHERE workspace_id=${owner.workspaceId} ORDER BY created_at,id`,
    ).toEqual(beforeTerminal.outcomes);
    expect(
      await h.client`SELECT id,result_hash FROM publishing_instagram_public_receipts WHERE workspace_id=${owner.workspaceId}`,
    ).toEqual(beforeTerminal.receipts);
    expect(
      await h.client`SELECT reservation_id FROM publishing_pilot_post_operations WHERE workspace_id=${owner.workspaceId}`,
    ).toEqual(beforeTerminal.reservationIds);
    const [retentionAfter] =
      await h.client`SELECT released_at FROM creative_instagram_copy_retentions WHERE workspace_id=${owner.workspaceId}`;
    expect(retentionAfter.released_at).not.toBeNull();
    const afterCapture =
      await h.client`SELECT reservation_id,evidence_version::text,outcome,result_hash,created_at::text FROM billing_pilot_settlement_evidence WHERE workspace_id=${owner.workspaceId} AND reservation_id IN (SELECT reservation_id FROM publishing_pilot_post_operations WHERE workspace_id=${owner.workspaceId}) ORDER BY evidence_version`;
    expect(afterCapture).toHaveLength(1);
    expect(afterCapture[0].outcome).toBe("capture");
    const replayTerminal = await run();
    expect(replayTerminal.status).toBe(200);
    expect(forbiddenHttp).toBe(0);
    expect(backend.calls).toHaveLength(beforeTerminal.storageCalls);
    expect(
      await h.client`SELECT reservation_id,evidence_version::text,outcome,result_hash,created_at::text FROM billing_pilot_settlement_evidence WHERE workspace_id=${owner.workspaceId} AND reservation_id IN (SELECT reservation_id FROM publishing_pilot_post_operations WHERE workspace_id=${owner.workspaceId}) ORDER BY evidence_version`,
    ).toEqual(afterCapture);

    await (await import("node:fs/promises")).writeFile(
      nativeEvidencePath("terminal-witness.json"),
      JSON.stringify(
        {
          actualOriginalPublicPendingBeforeLoss: true,
          originalMemberRemoved: true,
          grantRevoked: true,
          optionalProviderConfigurationRemoved: true,
          forbiddenHttp,
          storageCallsBefore: beforeTerminal.storageCalls,
          storageCallsAfter: backend.calls.length,
          newPhases: 0,
          newOutcomes: 0,
          newReservations: 0,
          originalPublicReceiptUnchanged: true,
          terminalCaptureEvidenceRows: afterCapture.length,
          terminalOutcome: afterCapture[0].outcome,
          retentionReleased: true,
          defaultWorkerReplayIdempotent: true,
        },
        null,
        2,
      ) + "\n",
    );
    expect(creates).toBe(1);
    expect(publishes).toBe(1);
    expect(
      await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${owner.workspaceId} AND meter='publishing.posts'`,
    ).toEqual([{ used: "1", held: "0" }]);
    expect(
      await h.client`SELECT kind FROM publishing_pilot_post_outcomes WHERE workspace_id=${owner.workspaceId} AND kind='public'`,
    ).toHaveLength(1);
    await expect(
      h.client`UPDATE creative_instagram_copy_approvals SET source_version=${"0".repeat(64)} WHERE id=${id}`,
    ).rejects.toMatchObject({ code: "23514" });
  }, 240000);
});
