import { execFile } from "node:child_process";
/** TEST ONLY: genuine mounted OAuth/Planning plus real generated-parent/copy/approval producers. No technical, campaign, receipt, snapshot, job or quota-success rows are seeded. Legacy generation-credit prerequisites are explicitly controlled setup, never Publishing entitlement. */
import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { expect, vi } from "vitest";
import { requireActor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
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
import type { ResearchFixture } from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import type { PublishingOwnerContext } from "@/modules/publishing/application/ports";
import { listPlanningOrganicAccountsInTransaction } from "@/modules/publishing/composition";
import {
  connectOwnedInstagram,
  controlledInstagramGraph,
} from "./connect-owned-instagram";
import { createControlledInstagramR2 } from "./controlled-r2";
import { createApprovedInstagramCampaign } from "./create-approved-instagram-campaign";
import {
  createNativeArtifactRoot,
  nativeRepositoryRoot,
} from "./native-environment";
import { produceReadyVideo } from "./produce-generated-parent.mjs";
export async function createGenuineInstagramReviewFixture(
  h: ResearchFixture,
  bound: {
    clerkId: string;
    transport: typeof fetch | null;
    sdkRequestHandler?: unknown;
  },
  caption = "Approved generated parent #campaign",
) {
  const root = nativeRepositoryRoot(),
    work = await createNativeArtifactRoot(),
    origin = process.env.APP_ORIGIN;
  if (!origin) throw new Error("owned_origin_required");
  function request(
    wid: string,
    path: string,
    body?: unknown,
    key: string = randomUUID(),
  ) {
    return new Request(`${origin}/api/workspaces/${wid}/creative/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        origin: origin!,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        "Idempotency-Key": key,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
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
        { expectedVersion: 1, caption, feedback: null },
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
    listPlanningOrganicAccountsInTransaction(tx, ctx.actor, owner.workspaceId),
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

  return {
    owner,
    actor,
    creativeVersionId: material.variantId,
    media,
    derivedApprovalId: id,
    accountId: connected.accountId,
    accountSourceVersion: organicAccount.version,
    campaign,
    caption,
    backend,
    userContext,
    ready,
    reviewInput(selectedHashtag = "#campaign") {
      return {
        requestKey: randomUUID(),
        creativeVersionId: material.variantId,
        mediaId: media.id,
        assetVersion: String(media.version),
        campaignId: campaign.campaignId,
        accountId: connected.accountId,
        mode: "instagram_reels" as const,
        caption,
        audience: "public" as const,
        disclosures: ["synthetic_media"],
        providerOptions: {},
        localDateTime: new Date(Date.now() + 3600000)
          .toISOString()
          .slice(0, 16),
        timeZone: "UTC",
        instagramReview: {
          derivedApprovalId: id,
          selectedHashtag,
          expectedAccountRevision: "1",
        },
      };
    },
  };
}
