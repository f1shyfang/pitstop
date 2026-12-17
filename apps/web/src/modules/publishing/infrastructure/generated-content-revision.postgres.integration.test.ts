import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb, AppTx } from "@/lib/db";
import type { GeneratedOutputStoragePort } from "@/modules/creative/application/generated-output-storage";
import {
  createDeletionNativeDatabase,
  createDeletionWorkspace,
  type DeletionDatabase,
  mutationRequest,
} from "@/modules/creative/infrastructure/generated-output-deletion.native-fixture";
import { openResearchFixture } from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import {
  appendDistributionAnnotation,
  distributionCommand,
  distributionReview,
  generatedOriginalProof,
  generationCaptureProof,
  publishDistributionRevision,
} from "./generated-content-revision.test-fixture";
import {
  configureLinkedWorkflow,
  linkedData,
  linkedRequest,
  observeProducedObjectReads,
  produceLinkedSource,
} from "./linked-draft-workflow.test-fixture";
import {
  configureGeneratedTikTokTransport,
  connectGeneratedTikTokAccount,
} from "./tiktok-generated-content.test-fixture";

const bound = vi.hoisted(() => ({
  database: undefined as AppDb | undefined,
  clerkUserId: "",
  fetch: undefined as typeof fetch | undefined,
  storage: undefined as GeneratedOutputStoragePort | undefined,
  errors: [] as string[],
  beforeCommit: undefined as ((tx: AppTx) => Promise<void>) | undefined,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb: () => {
    if (!bound.database) throw Error("owned_linked_database_required");
    return new Proxy(bound.database, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver);
        if (key !== "transaction") return value;
        return (run: (tx: AppTx) => Promise<unknown>, ...options: unknown[]) =>
          (
            Reflect.apply(value, target, [
              async (tx: AppTx) => {
                const result = await run(tx);
                const fault = bound.beforeCommit;
                if (fault) {
                  bound.beforeCommit = undefined;
                  await fault(tx);
                }
                return result;
              },
              ...options,
            ]) as Promise<unknown>
          ).catch((error: unknown) => {
            const e = error as {
              message?: string;
              cause?: { message?: string; code?: string };
            };
            bound.errors.push(`${e.message} ${e.cause?.message}`);
            console.info(
              "W06 actual transaction error",
              JSON.stringify({
                message: e.message,
                causeMessage: e.cause?.message,
                causeCode: e.cause?.code,
              }),
            );
            throw error;
          });
      },
    });
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: bound.clerkUserId,
    sessionId: "owned-linked-native",
  }),
}));
vi.mock(
  "@/modules/creative/infrastructure/providers/replicate-provider",
  async (original) => {
    const real =
      await original<
        typeof import("@/modules/creative/infrastructure/providers/replicate-provider")
      >();
    return {
      ...real,
      createReplicateProviderFromEnv: () =>
        new real.ReplicateGenerationProvider({
          apiToken: "controlled-native-token",
          manualUncertaintyReconciliation: true,
          models: [
            {
              key: "replicate-video",
              version: "c".repeat(64),
              operation: "video",
              allowedOptionKeys: [],
            },
          ],
          fetch: bound.fetch,
        }),
    };
  },
);
vi.mock(
  "@/modules/creative/infrastructure/media/r2-generated-output-storage",
  async (original) => ({
    ...(await original<object>()),
    createR2GeneratedOutputStorageFromEnv: () => bound.storage,
  }),
);
// Existing controlled tiny-byte/probe boundary; no decoder/live-media claim.
vi.mock(
  "@/modules/creative/infrastructure/media/configured-media-probe",
  () => ({
    createConfiguredMediaProbe: () => ({
      inspect: async (_bytes: Uint8Array, mime: string) => ({
        kind: "video",
        mime,
        width: 16,
        height: 16,
        durationMs: 1000,
      }),
    }),
  }),
);

const url = process.env.CREATIVE_DELETION_TEST_DATABASE_URL;
if (process.env.CREATIVE_DELETION_NATIVE_REQUIRED === "true" && !url)
  throw Error("explicit_generated_content_revision_native_URL_required");
const native = url ? describe : describe.skip;
native("generated same-source distribution caption revision", () => {
  let db: DeletionDatabase;
  let transport: ReturnType<typeof configureLinkedWorkflow>;
  beforeEach(async () => {
    if (!url) throw Error("explicit_URL");
    transport = configureLinkedWorkflow();
    db = await createDeletionNativeDatabase(url);
    bound.database = db.database;
    bound.fetch = transport.fetch;
    bound.storage = transport.generation.storage;
    bound.errors = [];
    bound.beforeCommit = undefined;
    vi.resetModules();
  }, 120000);
  afterEach(async () => {
    bound.database = undefined;
    bound.beforeCommit = undefined;
    bound.fetch = undefined;
    bound.storage = undefined;
    if (db) await db.close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }, 30000);
  it("publishes a genuine generated TikTok caption revision through linked draft, creator consent and the default terminal worker", async () => {
    const tiktok = configureGeneratedTikTokTransport(transport);
    bound.fetch = tiktok.fetch;
    const owner = await createDeletionWorkspace(db);
    bound.clerkUserId = owner.actor.clerkUserId;
    const account = await connectGeneratedTikTokAccount(owner, tiktok.subject);
    const f = await produceLinkedSource(
      db,
      (id) => {
        bound.clerkUserId = id;
      },
      transport,
      { owner, accountId: account.accountId },
    );
    const [media] =
      await db.client`SELECT object_key,storage_version,checksum_sha256,byte_size::text FROM creative_media WHERE workspace_id=${f.id} AND id=${f.mediaId}`;
    const produced = [...transport.generation.objects.entries()].find(
      ([path]) => path.endsWith(`/${media.object_key}`),
    )?.[1];
    if (!produced) throw Error("actual_generated_object_required");
    tiktok.expectSource(produced.bytes);
    const original = await generationCaptureProof(db, f.id);
    const originalCreativeOccupancy = async () => ({
      reservations: [
        ...(await db.client`SELECT to_jsonb(r) AS row FROM billing_pilot_reservations r WHERE workspace_id=${f.id} AND producer='creative' ORDER BY id`),
      ],
      lines: [
        ...(await db.client`SELECT to_jsonb(l) AS row FROM billing_pilot_reservation_lines l JOIN billing_pilot_reservations r ON r.workspace_id=l.workspace_id AND r.id=l.reservation_id WHERE r.workspace_id=${f.id} AND r.producer='creative' ORDER BY l.reservation_id,l.meter`),
      ],
      storage: [
        ...(await db.client`SELECT to_jsonb(u) AS row FROM billing_pilot_usage u WHERE workspace_id=${f.id} AND meter='storage.bytes'`),
      ],
    });
    const originalOccupancy = await originalCreativeOccupancy();
    const providerCalls = transport.generation.providerRequests.length;
    const puts = transport.generation.storageRequests.filter(
      (r) => r.method === "PUT",
    ).length;
    const reads = observeProducedObjectReads(transport);
    try {
      const caption = "Revised generated TikTok caption selected after capture";
      const annotation = await appendDistributionAnnotation(db, f, caption);
      const revisions = await import(
        "@/app/api/workspaces/[workspaceId]/creative/distribution-revisions/route"
      );
      const revision = await linkedData(
        await revisions.POST(
          mutationRequest(
            f,
            "distribution-revisions",
            distributionCommand(f, annotation.revisionId),
          ),
        ),
      );
      const drafts = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/drafts/route"
      );
      const saved = await linkedData(
        await drafts.POST(
          linkedRequest(f.id, "drafts", {
            requestKey: randomUUID(),
            caption,
            creativeVersionId: f.variantId,
            mediaId: f.mediaId,
            assetVersion: f.assetVersion,
            distributionRevisionId: revision.id,
          }),
        ),
      );
      const [accountVersion] =
        await db.client`SELECT revision::text FROM publishing_accounts WHERE workspace_id=${f.id} AND id=${account.accountId}`;
      const creator = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/accounts/[accountId]/tiktok-creator-review/route"
      );
      const creatorReceipt = await linkedData(
        await creator.POST(
          linkedRequest(
            f.id,
            `accounts/${account.accountId}/tiktok-creator-review`,
            {
              requestKey: randomUUID(),
              expectedAccountRevision: accountVersion.revision,
            },
          ),
        ),
      );
      const review = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/review/route"
      );
      const reviewCommand = {
        requestKey: randomUUID(),
        draft: { id: saved.id, expectedRevision: saved.revision },
        creativeVersionId: f.variantId,
        mediaId: f.mediaId,
        assetVersion: f.assetVersion,
        distributionRevisionId: revision.id,
        campaignId: null,
        accountId: account.accountId,
        mode: "tiktok_direct",
        caption,
        audience: "public",
        disclosures: ["synthetic_media"],
        providerOptions: {
          disableComments: true,
          disableDuet: true,
          disableStitch: true,
        },
        tiktokDirectConsent: {
          creatorReceiptId: creatorReceipt.receiptId,
          creatorReceiptDigest: creatorReceipt.digest,
          privacyLevel: "PUBLIC_TO_EVERYONE",
          allowComment: false,
          allowDuet: false,
          allowStitch: false,
          commercialContent: false,
          brandOrganic: false,
          brandContent: false,
          musicUsageConfirmed: true,
          brandedContentTermsConfirmed: false,
        },
        localDateTime: new Date(Date.now() + 5000).toISOString().slice(0, 19),
        timeZone: "UTC",
      };
      const response = await review.POST(
        linkedRequest(f.id, "placements/review", reviewCommand),
      );
      const body = await response.json();
      expect(response.status, JSON.stringify(body.error ?? null)).toBe(200);
      const reviewed = body.data;
      expect(reviewed).toMatchObject({
        placementId: saved.id,
        revision: saved.revision + 1,
        snapshot: {
          mode: "tiktok_direct",
          caption,
          distributionRevisionId: revision.id,
          distributionContentDigest: revision.contentDigest,
        },
      });
      expect(
        await linkedData(
          await review.POST(
            linkedRequest(f.id, "placements/review", reviewCommand),
          ),
        ),
      ).toEqual(reviewed);
      expect(
        await db.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts'`,
      ).toEqual([{ used: "0", held: "0" }]);
      const confirm = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route"
      );
      const confirmation = {
        requestKey: randomUUID(),
        placementId: saved.id,
        expectedRevision: reviewed.revision,
        reviewDigest: reviewed.digest,
      };
      const confirmed = await linkedData(
        await confirm.POST(
          linkedRequest(f.id, "placements/confirm", confirmation),
        ),
      );
      expect(
        await linkedData(
          await confirm.POST(
            linkedRequest(f.id, "placements/confirm", confirmation),
          ),
        ),
      ).toEqual(confirmed);
      expect(
        await db.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts'`,
      ).toEqual([{ used: "0", held: "1" }]);
      const runner = await import(
        "@/app/api/internal/jobs/publishing/run/route"
      );
      const run = () =>
        runner.POST(
          new Request(
            "https://creative-deletion.test.invalid/api/internal/jobs/publishing/run",
            {
              method: "POST",
              headers: {
                authorization: `Bearer ${process.env.INTERNAL_JOB_TOKEN}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ maxJobs: 1 }),
            },
          ),
        );
      if (Date.parse(reviewed.snapshot.scheduledAt) > Date.now()) {
        await linkedData(await run());
        expect(tiktok.initializeBodies).toHaveLength(0);
      }
      const wait = Math.max(
        0,
        Date.parse(reviewed.snapshot.scheduledAt) - Date.now() + 20,
      );
      expect(wait).toBeLessThan(6000);
      await new Promise((done) => setTimeout(done, wait));
      for (let attempt = 0; attempt < 8; attempt++) {
        await db.client`UPDATE publishing_jobs SET not_before=clock_timestamp() WHERE id=${confirmed.jobId} AND status='waiting'`;
        await linkedData(await run());
        const [state] =
          await db.client`SELECT state FROM publishing_pilot_post_operations WHERE workspace_id=${f.id} AND placement_id=${saved.id}`;
        if (state?.state === "published") break;
      }
      const [operation] =
        await db.client`SELECT protocol,provider,state,provider_operation_id,remote_id,final_outcome_id FROM publishing_pilot_post_operations WHERE workspace_id=${f.id} AND placement_id=${saved.id}`;
      expect(operation).toMatchObject({
        protocol: "pilot_publishing_post_v2",
        provider: "tiktok",
        state: "published",
        provider_operation_id: tiktok.publishId,
        remote_id: tiktok.publicId,
      });
      expect(operation.final_outcome_id).toBeTruthy();
      expect(tiktok.initializeBodies).toHaveLength(1);
      expect(tiktok.initializeBodies[0]?.post_info.title).toBe(caption);
      expect(tiktok.pulls).toEqual([produced.bytes]);
      expect(tiktok.statusReads).toBe(2);
      expect(tiktok.creatorReads).toBe(2);
      expect(reads.reads.length).toBeGreaterThan(0);
      expect(reads.reads.every((read) => read.key === media.object_key)).toBe(
        true,
      );
      expect(await generationCaptureProof(db, f.id)).toEqual(original);
      expect(await originalCreativeOccupancy()).toEqual(originalOccupancy);
      expect(transport.generation.providerRequests).toHaveLength(providerCalls);
      expect(
        transport.generation.storageRequests.filter((r) => r.method === "PUT"),
      ).toHaveLength(puts);
      expect(
        await db.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts'`,
      ).toEqual([{ used: "1", held: "0" }]);
      const [retained] =
        await db.client`SELECT distribution_revision_id,distribution_content_digest,source_job_id,media_id,object_version,released_at FROM creative_distribution_retentions WHERE workspace_id=${f.id} AND placement_id=${saved.id}`;
      expect(retained).toMatchObject({
        distribution_revision_id: revision.id,
        distribution_content_digest: revision.contentDigest,
        source_job_id: f.jobId,
        media_id: f.mediaId,
        object_version: media.storage_version,
        released_at: null,
      });
      const calls = tiktok.calls.length;
      await linkedData(await run());
      expect(tiktok.calls).toHaveLength(calls);
      expect(await db.client`SELECT id FROM billing_accounts`).toHaveLength(0);
      expect(
        await db.client`SELECT id FROM billing_subscriptions`,
      ).toHaveLength(0);
    } finally {
      reads.restore();
    }
  }, 45000);

  it("publishes an actual same-source distribution revision with its new caption and unchanged generation capture", async () => {
    const f = await produceLinkedSource(
      db,
      (id) => {
        bound.clerkUserId = id;
      },
      transport,
    );
    const drafts = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/drafts/route"
    );
    const originalBody = {
      requestKey: randomUUID(),
      caption: f.caption,
      creativeVersionId: f.variantId,
      mediaId: f.mediaId,
      assetVersion: f.assetVersion,
    };
    const original = await linkedData(
      await drafts.POST(linkedRequest(f.id, "drafts", originalBody)),
    );
    expect(original).toMatchObject({ state: "draft", revision: 1 });
    const proof = await generatedOriginalProof(db, f.id),
      providerCalls = transport.generation.providerRequests.length,
      puts = transport.generation.storageRequests.filter(
        (r) => r.method === "PUT",
      ).length;
    const caption =
      "New selected distribution title\nActually appended after generation";
    const annotation = await appendDistributionAnnotation(db, f, caption);
    expect(await generatedOriginalProof(db, f.id)).toEqual(proof);
    expect(transport.generation.providerRequests).toHaveLength(providerCalls);
    expect(
      transport.generation.storageRequests.filter((r) => r.method === "PUT"),
    ).toHaveLength(puts);
    const unchanged = await linkedData(
      await drafts.POST(
        linkedRequest(f.id, "drafts", {
          ...originalBody,
          requestKey: randomUUID(),
        }),
      ),
    );
    expect(unchanged).toMatchObject({ state: "draft", revision: 1 });
    const route = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/drafts/[draftId]/route"
    );
    const response = await route.PATCH(
      linkedRequest(
        f.id,
        `drafts/${original.id}`,
        {
          ...originalBody,
          requestKey: randomUUID(),
          expectedRevision: 1,
          caption,
        },
        "PATCH",
      ),
    );
    const body = await response.json();
    console.info(
      "GENERATED_DCR actual same-source caption RED",
      JSON.stringify({
        workspaceId: f.id,
        variantId: f.variantId,
        mediaId: f.mediaId,
        originalAnnotation: f.annotationId,
        selectedAnnotation: annotation.revisionId,
        status: response.status,
        body,
      }),
    );
    expect(await generatedOriginalProof(db, f.id)).toEqual(proof);
    expect(
      (
        await db.client`SELECT used::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='creative.video'`
      )[0].used,
    ).toBe("1");
    expect(response.status, JSON.stringify(body)).toBe(400);
    const newerAnnotation = await appendDistributionAnnotation(
      db,
      f,
      "Newer annotation intentionally not selected for distribution",
    );
    expect(newerAnnotation.revisionId).not.toBe(annotation.revisionId);
    expect(await generatedOriginalProof(db, f.id)).toEqual(proof);
    const revisions = await import(
      "@/app/api/workspaces/[workspaceId]/creative/distribution-revisions/route"
    );
    const command = distributionCommand(f, annotation.revisionId);
    const revision = await linkedData(
      await revisions.POST(
        mutationRequest(f, "distribution-revisions", command),
      ),
    );
    expect(revision).toMatchObject({
      creativeVersionId: f.variantId,
      mediaId: f.mediaId,
      assetVersion: f.assetVersion,
      annotationRevisionId: annotation.revisionId,
      caption,
      mandatoryFacts: { generated: true, syntheticMedia: true },
      policyRevision: 1,
    });
    expect(revision.contentDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(await generatedOriginalProof(db, f.id)).toEqual(proof);
    expect(
      await linkedData(
        await revisions.POST(
          mutationRequest(f, "distribution-revisions", command),
        ),
      ),
    ).toEqual(revision);
    const edit = {
      ...originalBody,
      requestKey: randomUUID(),
      expectedRevision: 1,
      caption,
      distributionRevisionId: revision.id,
    };
    const edited = await linkedData(
      await route.PATCH(
        linkedRequest(f.id, `drafts/${original.id}`, edit, "PATCH"),
      ),
    );
    expect(edited).toMatchObject({ id: original.id, revision: 2 });
    const reloaded = await linkedData(
      await route.GET(linkedRequest(f.id, `drafts/${original.id}`)),
    );
    expect(reloaded).toMatchObject({
      id: original.id,
      revision: 2,
      caption,
      source: {
        creativeVersionId: f.variantId,
        mediaId: f.mediaId,
        assetVersion: f.assetVersion,
        distributionRevisionId: revision.id,
        distributionContentDigest: revision.contentDigest,
      },
    });
    const review = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/placements/review/route"
    );
    const reviewCommand = distributionReview(f, caption, revision.id, {
      id: original.id,
      expectedRevision: 2,
    });
    const reviewed = await linkedData(
      await review.POST(
        linkedRequest(f.id, "placements/review", reviewCommand),
      ),
    );
    expect(reviewed).toMatchObject({
      placementId: original.id,
      revision: 3,
      snapshot: {
        caption,
        distributionRevisionId: revision.id,
        distributionContentDigest: revision.contentDigest,
      },
    });
    expect(
      await linkedData(
        await review.POST(
          linkedRequest(f.id, "placements/review", reviewCommand),
        ),
      ),
    ).toEqual(reviewed);
    const captured = await generationCaptureProof(db, f.id);
    const confirm = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route"
    );
    const confirmCommand = {
      requestKey: randomUUID(),
      placementId: original.id,
      expectedRevision: 3,
      reviewDigest: reviewed.digest,
    };
    const confirmed = await linkedData(
      await confirm.POST(
        linkedRequest(f.id, "placements/confirm", confirmCommand),
      ),
    );
    expect(
      await linkedData(
        await confirm.POST(
          linkedRequest(f.id, "placements/confirm", confirmCommand),
        ),
      ),
    ).toEqual(confirmed);
    await publishDistributionRevision(db, f, transport, reviewed, caption);
    expect(await generationCaptureProof(db, f.id)).toEqual(captured);
    expect(transport.generation.providerRequests).toHaveLength(providerCalls);
    expect(
      transport.generation.storageRequests.filter((r) => r.method === "PUT"),
    ).toHaveLength(puts);
    const [usage] =
      await db.client`SELECT (SELECT used::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='creative.video') AS generation_used,(SELECT used::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts') AS posts_used`;
    expect(usage).toMatchObject({ generation_used: "1", posts_used: "1" });
  }, 90000);
  it("birth and safe audit roll back together, then member replay survives optional config loss but removed membership denies", async () => {
    const f = await produceLinkedSource(
      db,
      (id) => {
        bound.clerkUserId = id;
      },
      transport,
    );
    const annotation = await appendDistributionAnnotation(
      db,
      f,
      "Member selected caption",
    );
    const proof = await generatedOriginalProof(db, f.id);
    const member = await createDeletionWorkspace(db);
    await db.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.id},${member.actor.userId})`;
    bound.clerkUserId = member.actor.clerkUserId;
    let route = await import(
      "@/app/api/workspaces/[workspaceId]/creative/distribution-revisions/route"
    );
    const command = distributionCommand(f, annotation.revisionId);
    const post = (input: unknown = command) =>
      route.POST(mutationRequest(f, "distribution-revisions", input));
    await db.client.unsafe(
      `CREATE FUNCTION ${db.namespace}.dcr_audit_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.workspace_id='${f.id}'::uuid AND NEW.action='creative.distribution_revision.created' THEN RAISE EXCEPTION 'controlled_dcr_audit_fault'; END IF; RETURN NEW; END $$; CREATE TRIGGER dcr_audit_fault BEFORE INSERT ON identity_audit_events FOR EACH ROW EXECUTE FUNCTION ${db.namespace}.dcr_audit_fault();`,
    );
    expect((await post()).status).toBe(500);
    expect(
      bound.errors.some((e) => e.includes("controlled_dcr_audit_fault")),
    ).toBe(true);
    expect(
      await db.client`SELECT id FROM creative_distribution_content_revisions WHERE workspace_id=${f.id}`,
    ).toHaveLength(0);
    expect(
      await db.client`SELECT id FROM identity_audit_events WHERE workspace_id=${f.id} AND action='creative.distribution_revision.created'`,
    ).toHaveLength(0);
    await db.client.unsafe(
      "DROP TRIGGER dcr_audit_fault ON identity_audit_events; DROP FUNCTION dcr_audit_fault();",
    );
    let observedBirth: { id: string; birth_audit_id: string } | undefined;
    let observedConstraintError:
      | { code?: string; message?: string }
      | undefined;
    bound.beforeCommit = async (tx) => {
      const [birth] = await tx.execute(sql`
        SELECT r.id,r.birth_audit_id FROM creative_distribution_content_revisions r
        JOIN identity_audit_events a ON a.id=r.birth_audit_id
        WHERE r.workspace_id=${f.id}::uuid AND r.created_by=${member.actor.userId}::uuid
          AND r.request_key=${command.requestKey}::uuid
          AND a.action='creative.distribution_revision.created'
          AND a.target_id=r.id::text
      `);
      expect(birth).toBeDefined();
      observedBirth = birth as { id: string; birth_audit_id: string };
      const removed = await tx.execute(sql`
        DELETE FROM identity_memberships
        WHERE workspace_id=${f.id}::uuid AND user_id=${member.actor.userId}::uuid
        RETURNING user_id
      `);
      expect(removed).toHaveLength(1);
      try {
        await tx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
      } catch (error) {
        let cause = error as {
          code?: string;
          message?: string;
          cause?: unknown;
        };
        while (cause.cause) cause = cause.cause as typeof cause;
        observedConstraintError = cause;
        throw error;
      }
    };
    expect((await post()).status).toBe(500);
    expect(observedBirth).toBeDefined();
    expect(observedConstraintError).toMatchObject({
      code: "23514",
      message:
        "Distribution content requires current generated proof, member and original audit",
    });
    expect(
      await db.client`SELECT id FROM creative_distribution_content_revisions WHERE workspace_id=${f.id}`,
    ).toHaveLength(0);
    expect(
      await db.client`SELECT id FROM identity_audit_events WHERE workspace_id=${f.id} AND action='creative.distribution_revision.created'`,
    ).toHaveLength(0);
    expect(
      await db.client`SELECT user_id FROM identity_memberships WHERE workspace_id=${f.id} AND user_id=${member.actor.userId}`,
    ).toHaveLength(1);
    expect(await generatedOriginalProof(db, f.id)).toEqual(proof);
    const revision = await linkedData(await post());
    expect(revision.caption).toBe(annotation.caption);
    const exact = await import(
      "@/app/api/workspaces/[workspaceId]/creative/distribution-revisions/[revisionId]/route"
    );
    const get = (workspaceId: string, revisionId = revision.id) =>
      exact.GET(
        new Request(
          `https://creative-deletion.test.invalid/api/workspaces/${workspaceId}/creative/distribution-revisions/${revisionId}`,
        ),
      );
    expect(await linkedData(await get(f.id))).toEqual(revision);
    expect((await get(f.id, randomUUID())).status).toBe(404);
    // The actor is a current member of both workspaces: the ID alone cannot cross scope.
    expect((await get(member.id)).status).toBe(404);
    vi.stubEnv("CREATIVE_MEDIA_R2_BUCKET", "");
    vi.resetModules();
    route = await import(
      "@/app/api/workspaces/[workspaceId]/creative/distribution-revisions/route"
    );
    expect(await linkedData(await post())).toEqual(revision);
    expect(
      (await post({ ...command, annotationRevisionId: f.annotationId })).status,
    ).toBe(409);
    expect(
      await db.client`SELECT id FROM creative_distribution_content_revisions WHERE workspace_id=${f.id}`,
    ).toHaveLength(1);
    const audits =
      await db.client`SELECT metadata FROM identity_audit_events WHERE workspace_id=${f.id} AND action='creative.distribution_revision.created'`;
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits)).not.toContain(annotation.caption);
    await db.client`DELETE FROM identity_memberships WHERE workspace_id=${f.id} AND user_id=${member.actor.userId}`;
    expect((await post()).status).toBe(404);
    expect((await get(f.id)).status).toBe(404);
    expect(await generatedOriginalProof(db, f.id)).toEqual(proof);
  }, 90000);
  it("denies invented captions, caller digests, unrelated annotations, stale media and unsupported DCR modes before writes", async () => {
    const f = await produceLinkedSource(
      db,
      (id) => {
        bound.clerkUserId = id;
      },
      transport,
    );
    const annotation = await appendDistributionAnnotation(
      db,
      f,
      "Bound generated distribution caption",
    );
    const proof = await generatedOriginalProof(db, f.id);
    const route = await import(
      "@/app/api/workspaces/[workspaceId]/creative/distribution-revisions/route"
    );
    const command = distributionCommand(f, annotation.revisionId);
    const post = (body: unknown) =>
      route.POST(mutationRequest(f, "distribution-revisions", body));
    for (const extra of [
      { caption: "caller text" },
      { contentDigest: "a".repeat(64) },
      { mandatoryFacts: { generated: false } },
      { policyRevision: 999 },
    ])
      expect(
        (await post({ ...command, requestKey: randomUUID(), ...extra })).status,
      ).toBe(400);
    for (const patch of [
      { annotationRevisionId: randomUUID() },
      { mediaId: randomUUID() },
      { creativeVersionId: randomUUID() },
      { assetVersion: String(Number(f.assetVersion) + 1) },
    ]) {
      const response = await post({
        ...command,
        requestKey: randomUUID(),
        ...patch,
      });
      expect(response.status, await response.text()).toBe(409);
    }
    expect(
      await db.client`SELECT id FROM creative_distribution_content_revisions WHERE workspace_id=${f.id}`,
    ).toHaveLength(0);
    const revision = await linkedData(await post(command));
    const drafts = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/drafts/route"
    );
    const linked = {
      requestKey: randomUUID(),
      creativeVersionId: f.variantId,
      mediaId: f.mediaId,
      assetVersion: f.assetVersion,
      distributionRevisionId: revision.id,
      caption: annotation.caption,
    };
    const unboundCaption = await drafts.POST(
      linkedRequest(f.id, "drafts", {
        ...linked,
        caption: "unbound caption",
      }),
    );
    expect(unboundCaption.status).toBe(409);
    expect(await unboundCaption.json()).toMatchObject({
      error: {
        code: "CONFLICT",
        message: "The selected distribution content changed.",
      },
    });
    const saved = await linkedData(
      await drafts.POST(linkedRequest(f.id, "drafts", linked)),
    );
    const review = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/placements/review/route"
    );
    for (const mode of ["instagram_reels"]) {
      const response = await review.POST(
        linkedRequest(f.id, "placements/review", {
          ...distributionReview(f, annotation.caption, revision.id, {
            id: saved.id,
            expectedRevision: 1,
          }),
          mode,
        }),
      );
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        error: {
          code: "PROVIDER_UNAVAILABLE",
          message:
            "Distribution content revisions are available only for YouTube Shorts and TikTok Direct.",
        },
      });
    }
    expect(
      await db.client`SELECT placement_id FROM publishing_placement_snapshots WHERE workspace_id=${f.id}`,
    ).toHaveLength(0);
    expect(
      await db.client`SELECT id FROM publishing_jobs WHERE workspace_id=${f.id}`,
    ).toHaveLength(0);
    expect(await generatedOriginalProof(db, f.id)).toEqual(proof);
  }, 90000);
  it.each(["archive", "delete"] as const)(
    "DCR is not a byte hold: actual %s invalidates fresh review but preserves immutable command replay",
    async (kind) => {
      const f = await produceLinkedSource(
        db,
        (id) => {
          bound.clerkUserId = id;
        },
        transport,
      );
      const annotation = await appendDistributionAnnotation(
        db,
        f,
        "Selected caption before unavailability",
      );
      const revisions = await import(
        "@/app/api/workspaces/[workspaceId]/creative/distribution-revisions/route"
      );
      const command = distributionCommand(f, annotation.revisionId);
      const create = () =>
        revisions.POST(mutationRequest(f, "distribution-revisions", command));
      const revision = await linkedData(await create());
      const drafts = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/drafts/route"
      );
      const draftCommand = {
        requestKey: randomUUID(),
        creativeVersionId: f.variantId,
        mediaId: f.mediaId,
        assetVersion: f.assetVersion,
        caption: annotation.caption,
        distributionRevisionId: revision.id,
      };
      const save = () =>
        drafts.POST(linkedRequest(f.id, "drafts", draftCommand));
      const saved = await linkedData(await save());
      const proof = await generationCaptureProof(db, f.id);
      delete proof.creative_media;
      if (kind === "archive") {
        const archive = await import(
          "@/app/api/workspaces/[workspaceId]/creative/creatives/[creativeId]/route"
        );
        const [creative] =
          await db.client`SELECT version FROM creative_creatives WHERE workspace_id=${f.id} AND id=${f.creativeId}`;
        await linkedData(
          await archive.DELETE(
            mutationRequest(
              f,
              `creatives/${f.creativeId}`,
              { expectedVersion: creative.version },
              randomUUID(),
              "DELETE",
            ),
            { params: Promise.resolve({ creativeId: f.creativeId }) },
          ),
        );
      } else {
        const deletion = await import(
          "@/app/api/workspaces/[workspaceId]/creative/media/[mediaId]/route"
        );
        await linkedData(
          await deletion.DELETE(
            mutationRequest(
              f,
              `media/${f.mediaId}`,
              { expectedVersion: Number(f.assetVersion) },
              randomUUID(),
              "DELETE",
            ),
            {
              params: Promise.resolve({
                workspaceId: f.id,
                mediaId: f.mediaId,
              }),
            },
          ),
        );
      }
      expect(await linkedData(await create())).toEqual(revision);
      expect(await linkedData(await save())).toEqual(saved);
      const fresh = await revisions.POST(
        mutationRequest(f, "distribution-revisions", {
          ...command,
          requestKey: randomUUID(),
        }),
      );
      expect(fresh.status, await fresh.text()).toBe(409);
      const review = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/review/route"
      );
      const response = await review.POST(
        linkedRequest(
          f.id,
          "placements/review",
          distributionReview(f, annotation.caption, revision.id, {
            id: saved.id,
            expectedRevision: 1,
          }),
        ),
      );
      expect(response.status, await response.text()).toBe(409);
      expect(
        await db.client`SELECT id FROM publishing_jobs WHERE workspace_id=${f.id}`,
      ).toHaveLength(0);
      expect(
        await db.client`SELECT placement_id FROM publishing_reviews WHERE workspace_id=${f.id}`,
      ).toHaveLength(0);
      const after = await generationCaptureProof(db, f.id);
      delete after.creative_media;
      if (kind === "delete") {
        const [originalJob] = proof.creative_jobs as {
          version: number;
          updated_at: string;
          materialization_intents: Record<string, Record<string, unknown>>;
        }[];
        const [deletedJob] = after.creative_jobs as (typeof originalJob)[];
        expect(Date.parse(deletedJob.updated_at)).toBeGreaterThan(
          Date.parse(originalJob.updated_at),
        );
        expect(deletedJob.version).toBe(originalJob.version + 1);
        const cleanupIntents = Object.fromEntries(
          Object.entries(originalJob.materialization_intents).map(
            ([index, intent]) => [
              index,
              { ...intent, cleanupState: "pending" },
            ],
          ),
        );
        expect(after).toEqual({
          ...proof,
          creative_jobs: [
            {
              ...originalJob,
              materialization_intents: cleanupIntents,
              version: originalJob.version + 1,
              updated_at: deletedJob.updated_at,
            },
          ],
        });
      } else expect(after).toEqual(proof);
      expect(
        (
          await db.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts'`
        )[0],
      ).toMatchObject({ used: "0", held: "0" });
    },
    90000,
  );
  async function reviewGeneratedCaption() {
    const f = await produceLinkedSource(
      db,
      (id) => {
        bound.clerkUserId = id;
      },
      transport,
    );
    const originalProof = await generationCaptureProof(db, f.id);
    const providerCalls = transport.generation.providerRequests.length;
    const puts = transport.generation.storageRequests.filter(
      (request) => request.method === "PUT",
    ).length;
    const annotation = await appendDistributionAnnotation(
      db,
      f,
      "Selected caption cancelled before dispatch",
    );
    const revisions = await import(
      "@/app/api/workspaces/[workspaceId]/creative/distribution-revisions/route"
    );
    const revision = await linkedData(
      await revisions.POST(
        mutationRequest(
          f,
          "distribution-revisions",
          distributionCommand(f, annotation.revisionId),
        ),
      ),
    );
    const drafts = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/drafts/route"
    );
    const saved = await linkedData(
      await drafts.POST(
        linkedRequest(f.id, "drafts", {
          requestKey: randomUUID(),
          creativeVersionId: f.variantId,
          mediaId: f.mediaId,
          assetVersion: f.assetVersion,
          caption: annotation.caption,
          distributionRevisionId: revision.id,
        }),
      ),
    );
    const review = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/placements/review/route"
    );
    const reviewed = await linkedData(
      await review.POST(
        linkedRequest(f.id, "placements/review", {
          ...distributionReview(f, annotation.caption, revision.id, {
            id: saved.id,
            expectedRevision: 1,
          }),
          localDateTime: new Date(Date.now() + 600000)
            .toISOString()
            .slice(0, 19),
        }),
      ),
    );
    expect(
      Date.parse(reviewed.snapshot.scheduledAt) - Date.now(),
    ).toBeGreaterThan(300000);
    const [reviewHold] =
      await db.client`SELECT to_jsonb(r) AS value FROM publishing_review_retentions r WHERE workspace_id=${f.id} AND placement_id=${saved.id} AND revision=2`;
    expect(reviewHold.value.released_at).toBeNull();
    return {
      f,
      originalProof,
      providerCalls,
      puts,
      revision,
      saved,
      reviewed,
      reviewHold,
    };
  }

  it("abandons an initial linked caption review without touching the generated original or post allowance", async () => {
    const {
      f,
      originalProof,
      providerCalls,
      puts,
      revision,
      saved,
      reviewHold,
    } = await reviewGeneratedCaption();
    const readProof = () =>
      db.client`SELECT to_jsonb(v) AS value FROM creative_distribution_content_revisions v WHERE workspace_id=${f.id} AND id=${revision.id}`;
    const readSnapshot = () =>
      db.client`SELECT to_jsonb(v) AS value FROM publishing_placement_snapshots v WHERE workspace_id=${f.id} AND placement_id=${saved.id}`;
    const proof = await readProof(),
      snap = await readSnapshot();
    expect(proof).toHaveLength(1);
    expect(snap).toEqual([
      {
        value: expect.objectContaining({
          distribution_revision_id: revision.id,
          distribution_content_digest: revision.contentDigest,
          revision: 2,
        }),
      },
    ]);
    vi.stubEnv("CREATIVE_MEDIA_R2_BUCKET", "");
    vi.resetModules();
    const editor = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/placements/[placementId]/editor/route"
    );
    const get = () =>
      editor.GET(linkedRequest(f.id, `placements/${saved.id}/editor`));
    expect(await linkedData(await get())).toMatchObject({
      state: "draft",
      revision: 2,
      canCancel: true,
      canReschedule: false,
    });
    const route = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/placements/cancel/route"
    );
    const command = {
      requestKey: randomUUID(),
      placementId: saved.id,
      expectedRevision: 2,
      expectedState: "draft",
    };
    const post = () =>
      route.POST(linkedRequest(f.id, "placements/cancel", command));
    const cancelled = await linkedData(await post());
    expect(cancelled).toEqual({
      placementId: saved.id,
      revision: 2,
      state: "cancelled",
    });
    expect(await linkedData(await post())).toEqual(cancelled);
    expect(await linkedData(await get())).toMatchObject({
      state: "cancelled",
      canCancel: false,
      canReschedule: false,
    });
    expect(await readProof()).toEqual(proof);
    expect(await readSnapshot()).toEqual(snap);
    expect(
      await db.client`SELECT to_jsonb(r) AS value FROM publishing_review_retentions r WHERE workspace_id=${f.id} AND placement_id=${saved.id}`,
    ).toEqual([
      { value: { ...reviewHold.value, released_at: expect.any(String) } },
    ]);
    for (const table of [
      "publishing_jobs",
      "publishing_pilot_post_operations",
      "creative_distribution_retentions",
      "publishing_attempts",
      "publishing_allowance_reservations",
    ])
      expect(
        await db.client`SELECT 1 FROM ${db.client(table)} WHERE workspace_id=${f.id}`,
        table,
      ).toHaveLength(0);
    expect(
      await db.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts'`,
    ).toEqual([{ used: "0", held: "0" }]);
    expect(await generationCaptureProof(db, f.id)).toEqual(originalProof);
    expect(transport.generation.providerRequests).toHaveLength(providerCalls);
    expect(
      transport.generation.storageRequests.filter((r) => r.method === "PUT"),
    ).toHaveLength(puts);
    expect(transport.publicationCalls).toHaveLength(0);
  }, 90000);

  it("cancels actual DCR scheduling after optional storage config loss and replays both hold releases without generation changes", async () => {
    const {
      f,
      originalProof,
      providerCalls,
      puts,
      revision,
      saved,
      reviewed,
      reviewHold,
    } = await reviewGeneratedCaption();
    const editor = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/placements/[placementId]/editor/route"
    );
    const reopened = await linkedData(
      await editor.GET(linkedRequest(f.id, `placements/${saved.id}/editor`)),
    );
    expect(reopened).toMatchObject({
      state: "draft",
      revision: 2,
      caption: reviewed.snapshot.caption,
      initialApproval: {
        digest: reviewed.digest,
        expiresAt: reviewed.expiresAt,
        creativeVersionId: f.variantId,
      },
    });
    const confirm = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route"
    );
    await linkedData(
      await confirm.POST(
        linkedRequest(f.id, "placements/confirm", {
          requestKey: randomUUID(),
          placementId: saved.id,
          expectedRevision: reopened.revision,
          reviewDigest: reopened.initialApproval.digest,
        }),
      ),
    );
    const usage = async () =>
      (
        await db.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts'`
      )[0];
    const holds = () =>
      db.client`SELECT 'distribution' AS kind,to_jsonb(r) AS value FROM creative_distribution_retentions r WHERE workspace_id=${f.id} AND placement_id=${saved.id} AND placement_revision=2 UNION ALL SELECT 'review' AS kind,to_jsonb(r) AS value FROM publishing_review_retentions r WHERE workspace_id=${f.id} AND placement_id=${saved.id} AND revision=2 ORDER BY kind`;
    const beforeHolds = await holds();
    expect(beforeHolds).toHaveLength(2);
    expect(beforeHolds[0].value.released_at).toBeNull();
    expect(beforeHolds[1]).toEqual({
      kind: "review",
      value: { ...reviewHold.value, released_at: expect.any(String) },
    });
    expect(beforeHolds[0].value).toMatchObject({
      distribution_revision_id: revision.id,
      distribution_content_digest: revision.contentDigest,
    });
    expect(await usage()).toEqual({ used: "0", held: "1" });
    vi.stubEnv("CREATIVE_MEDIA_R2_BUCKET", "");
    vi.resetModules();
    const cancel = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/placements/cancel/route"
    );
    const command = {
      requestKey: randomUUID(),
      placementId: saved.id,
      expectedRevision: 2,
    };
    const post = () =>
      cancel.POST(linkedRequest(f.id, "placements/cancel", command));
    const cancelled = await linkedData(await post());
    expect(cancelled).toEqual({
      placementId: saved.id,
      revision: 2,
      state: "cancelled",
    });
    const releasedHolds = await holds();
    expect(releasedHolds).toEqual(
      beforeHolds.map((hold) => ({
        ...hold,
        value:
          hold.kind === "distribution"
            ? { ...hold.value, released_at: expect.any(String) }
            : hold.value,
      })),
    );
    expect(await usage()).toEqual({ used: "0", held: "0" });
    const [operation] =
      await db.client`SELECT state,final_outcome_id FROM publishing_pilot_post_operations WHERE workspace_id=${f.id} AND placement_id=${saved.id}`;
    expect(operation).toMatchObject({ state: "cancelled" });
    expect(operation.final_outcome_id).toBeTruthy();
    const [job] =
      await db.client`SELECT status,reason,effect_started_at FROM publishing_jobs WHERE workspace_id=${f.id} AND placement_id=${saved.id}`;
    expect(job).toEqual({
      status: "complete",
      reason: "cancelled_by_member",
      effect_started_at: null,
    });
    expect(await linkedData(await post())).toEqual(cancelled);
    expect(await holds()).toEqual(releasedHolds);
    expect(await usage()).toEqual({ used: "0", held: "0" });
    expect(await generationCaptureProof(db, f.id)).toEqual(originalProof);
    expect(transport.generation.providerRequests).toHaveLength(providerCalls);
    expect(
      transport.generation.storageRequests.filter(
        (request) => request.method === "PUT",
      ),
    ).toHaveLength(puts);
    expect(transport.publicationCalls).toHaveLength(0);
  }, 90000);
  it("SQL rejects forged digests, immutable DCR mutations and partial or substituted snapshot/retention bindings", async () => {
    const f = await produceLinkedSource(
      db,
      (id) => {
        bound.clerkUserId = id;
      },
      transport,
    );
    const annotation = await appendDistributionAnnotation(
      db,
      f,
      "SQL-bound selected caption",
    );
    const revisions = await import(
      "@/app/api/workspaces/[workspaceId]/creative/distribution-revisions/route"
    );
    const revision = await linkedData(
      await revisions.POST(
        mutationRequest(
          f,
          "distribution-revisions",
          distributionCommand(f, annotation.revisionId),
        ),
      ),
    );
    const drafts = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/drafts/route"
    );
    const saved = await linkedData(
      await drafts.POST(
        linkedRequest(f.id, "drafts", {
          requestKey: randomUUID(),
          creativeVersionId: f.variantId,
          mediaId: f.mediaId,
          assetVersion: f.assetVersion,
          caption: annotation.caption,
          distributionRevisionId: revision.id,
        }),
      ),
    );
    const review = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/placements/review/route"
    );
    const reviewed = await linkedData(
      await review.POST(
        linkedRequest(
          f.id,
          "placements/review",
          distributionReview(f, annotation.caption, revision.id, {
            id: saved.id,
            expectedRevision: 1,
          }),
        ),
      ),
    );
    const confirm = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route"
    );
    await linkedData(
      await confirm.POST(
        linkedRequest(f.id, "placements/confirm", {
          requestKey: randomUUID(),
          placementId: saved.id,
          expectedRevision: 2,
          reviewDigest: reviewed.digest,
        }),
      ),
    );
    const before =
      await db.client`SELECT to_jsonb(r) AS value FROM creative_distribution_content_revisions r WHERE workspace_id=${f.id} AND id=${revision.id}`;
    const originalProof = await generatedOriginalProof(db, f.id);
    const auditBefore =
      await db.client`SELECT to_jsonb(a) AS value FROM identity_audit_events a JOIN creative_distribution_content_revisions r ON r.birth_audit_id=a.id WHERE r.workspace_id=${f.id} AND r.id=${revision.id}`;
    expect(auditBefore).toHaveLength(1);
    async function rejected(
      query: PromiseLike<unknown>,
      code: string,
      message: string,
    ) {
      let error: unknown;
      try {
        await query;
      } catch (cause) {
        error = cause;
      }
      expect(error).toMatchObject({
        code,
        message: expect.stringContaining(message),
      });
    }
    await rejected(
      db.client`UPDATE identity_audit_events SET metadata='{}'::jsonb WHERE id=(SELECT birth_audit_id FROM creative_distribution_content_revisions WHERE workspace_id=${f.id} AND id=${revision.id})`,
      "55000",
      "Distribution revision birth audit is immutable",
    );
    await rejected(
      db.client`DELETE FROM identity_audit_events WHERE id=(SELECT birth_audit_id FROM creative_distribution_content_revisions WHERE workspace_id=${f.id} AND id=${revision.id})`,
      "55000",
      "Distribution revision birth audit is immutable",
    );
    await rejected(
      db.client`UPDATE creative_jobs SET input_snapshot=jsonb_set(input_snapshot,'{annotationRevisionId}',to_jsonb(${annotation.revisionId}::text)),input_hash=repeat('0',64) WHERE workspace_id=${f.id} AND id=(SELECT source_job_id FROM creative_distribution_content_revisions WHERE workspace_id=${f.id} AND id=${revision.id})`,
      "55000",
      "Original Creative job input is immutable",
    );
    await rejected(
      db.client`UPDATE creative_quotes SET input_snapshot=jsonb_set(input_snapshot,'{annotationRevisionId}',to_jsonb(${annotation.revisionId}::text)),input_hash=repeat('0',64) WHERE workspace_id=${f.id} AND id=(SELECT execution_approval_id FROM creative_distribution_content_revisions WHERE workspace_id=${f.id} AND id=${revision.id})`,
      "55000",
      "Original Creative quote input is immutable",
    );
    await rejected(
      db.client`UPDATE creative_quotes SET consumed_by_job_id=NULL,approved_at=NULL WHERE workspace_id=${f.id} AND id=(SELECT execution_approval_id FROM creative_distribution_content_revisions WHERE workspace_id=${f.id} AND id=${revision.id})`,
      "55000",
      "Original Creative quote input is immutable",
    );
    await rejected(
      db.client`UPDATE creative_distribution_content_revisions SET caption='tampered' WHERE workspace_id=${f.id} AND id=${revision.id}`,
      "55000",
      "Distribution content revision is immutable",
    );
    await rejected(
      db.client`DELETE FROM creative_distribution_content_revisions WHERE workspace_id=${f.id} AND id=${revision.id}`,
      "55000",
      "Distribution content revision is immutable",
    );
    await rejected(
      db.client`INSERT INTO creative_distribution_content_revisions SELECT (jsonb_populate_record(NULL::creative_distribution_content_revisions,to_jsonb(r)||jsonb_build_object('content_digest',repeat('0',64)))).* FROM creative_distribution_content_revisions r WHERE workspace_id=${f.id} AND id=${revision.id}`,
      "23514",
      "Distribution content digest mismatch",
    );
    for (const patch of [
      { distribution_content_digest: null },
      { distribution_revision_id: null },
      { distribution_content_digest: "0".repeat(64) },
      { caption: "forged selected caption" },
    ]) {
      await rejected(
        db.client`INSERT INTO publishing_placement_snapshots SELECT (jsonb_populate_record(NULL::publishing_placement_snapshots,to_jsonb(s)||${JSON.stringify(patch)}::jsonb)).* FROM publishing_placement_snapshots s WHERE workspace_id=${f.id} AND placement_id=${saved.id} AND revision=2`,
        "23514",
        "Snapshot content revision binding mismatch",
      );
    }
    for (const patch of [
      { distribution_content_digest: null },
      { distribution_content_digest: "0".repeat(64) },
      { object_key: "forged-object" },
    ]) {
      await rejected(
        db.client`INSERT INTO creative_distribution_retentions SELECT (jsonb_populate_record(NULL::creative_distribution_retentions,to_jsonb(r)||${JSON.stringify(patch)}::jsonb)).* FROM creative_distribution_retentions r WHERE workspace_id=${f.id} AND placement_id=${saved.id} AND placement_revision=2`,
        "23514",
        "Retention content revision binding mismatch",
      );
    }
    await rejected(
      db.client`INSERT INTO creative_distribution_retentions SELECT (jsonb_populate_record(NULL::creative_distribution_retentions,to_jsonb(r)||'{"distribution_revision_id":null,"distribution_content_digest":null}'::jsonb)).* FROM creative_distribution_retentions r WHERE workspace_id=${f.id} AND placement_id=${saved.id} AND placement_revision=2`,
      "23514",
      "Retention missing selected content revision",
    );
    await rejected(
      db.client`UPDATE publishing_placement_snapshots SET distribution_content_digest=repeat('0',64) WHERE workspace_id=${f.id} AND placement_id=${saved.id} AND revision=2`,
      "55000",
      "Immutable distribution revision snapshot",
    );
    await rejected(
      db.client`UPDATE creative_distribution_retentions SET distribution_content_digest=repeat('0',64) WHERE workspace_id=${f.id} AND placement_id=${saved.id} AND placement_revision=2`,
      "55000",
      "Immutable retention content binding",
    );
    expect(
      await db.client`SELECT to_jsonb(r) AS value FROM creative_distribution_content_revisions r WHERE workspace_id=${f.id} AND id=${revision.id}`,
    ).toEqual(before);
    expect(
      await db.client`SELECT id FROM creative_distribution_content_revisions WHERE workspace_id=${f.id}`,
    ).toHaveLength(1);
    expect(
      await db.client`SELECT to_jsonb(a) AS value FROM identity_audit_events a JOIN creative_distribution_content_revisions r ON r.birth_audit_id=a.id WHERE r.workspace_id=${f.id} AND r.id=${revision.id}`,
    ).toEqual(auditBefore);
    expect(await generatedOriginalProof(db, f.id)).toEqual(originalProof);
    expect(transport.publicationCalls).toHaveLength(0);
  }, 90000);
});

// Separate from the full-current-journal cases above: this owns one canonical
// populated prefix37 fixture and never invokes the publication dispatch worker.
native("populated generated distribution revision upgrade", () => {
  it("preserves genuine held YouTube originals while upgrading the 37-entry prefix twice", async () => {
    if (!url) throw Error("explicit_upgrade_URL_required");
    const h = await openResearchFixture(url, 37);
    const db: DeletionDatabase = {
      client: h.client,
      namespace: h.namespace,
      database: h.db,
      close: h.close,
    };
    try {
      const transport = configureLinkedWorkflow();
      bound.database = h.db;
      bound.fetch = transport.fetch;
      bound.storage = transport.generation.storage;
      bound.errors = [];
      bound.beforeCommit = undefined;
      vi.resetModules();
      const f = await produceLinkedSource(
        db,
        (id) => {
          bound.clerkUserId = id;
        },
        transport,
      );
      const annotation = await appendDistributionAnnotation(
        db,
        f,
        "Pre-upgrade selected YouTube caption",
      );
      const revisions = await import(
        "@/app/api/workspaces/[workspaceId]/creative/distribution-revisions/route"
      );
      const revision = await linkedData(
        await revisions.POST(
          mutationRequest(
            f,
            "distribution-revisions",
            distributionCommand(f, annotation.revisionId),
          ),
        ),
      );
      const drafts = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/drafts/route"
      );
      const saved = await linkedData(
        await drafts.POST(
          linkedRequest(f.id, "drafts", {
            requestKey: randomUUID(),
            caption: annotation.caption,
            creativeVersionId: f.variantId,
            mediaId: f.mediaId,
            assetVersion: f.assetVersion,
            distributionRevisionId: revision.id,
          }),
        ),
      );
      const review = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/review/route"
      );
      const reviewed = await linkedData(
        await review.POST(
          linkedRequest(f.id, "placements/review", {
            ...distributionReview(f, annotation.caption, revision.id, {
              id: saved.id,
              expectedRevision: saved.revision,
            }),
            localDateTime: new Date(Date.now() + 60000)
              .toISOString()
              .slice(0, 19),
          }),
        ),
      );
      const confirm = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route"
      );
      const confirmed = await linkedData(
        await confirm.POST(
          linkedRequest(f.id, "placements/confirm", {
            requestKey: randomUUID(),
            placementId: saved.id,
            expectedRevision: reviewed.revision,
            reviewDigest: reviewed.digest,
          }),
        ),
      );
      expect(
        await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts'`,
      ).toEqual([{ used: "0", held: "1" }]);
      expect(
        await h.client`SELECT protocol,state,job_id FROM publishing_pilot_post_operations WHERE workspace_id=${f.id} AND placement_id=${saved.id}`,
      ).toEqual([
        {
          protocol: "pilot_publishing_post_v1",
          state: "ready",
          job_id: confirmed.jobId,
        },
      ]);
      expect(
        await h.client`SELECT id FROM publishing_pilot_post_phases WHERE workspace_id=${f.id}`,
      ).toHaveLength(0);
      expect(transport.publicationCalls).toHaveLength(0);

      const oldTables = await h.client<
        { tablename: string }[]
      >`SELECT tablename FROM pg_tables WHERE schemaname=${h.namespace} AND tablename<>'__drizzle_migrations' ORDER BY tablename`;
      const snapshot = async () => {
        const result: Record<string, string[]> = {};
        for (const { tablename } of oldTables) {
          // Metadata comes only from this fixture's generated namespace. Quote
          // identifiers; raw row values remain server-side JSON serialization.
          const table = tablename.replaceAll('"', '""');
          const rows = await h.client.unsafe<{ row: string }[]>(
            `SELECT to_jsonb(t)::text AS row FROM "${h.namespace}"."${table}" t ORDER BY to_jsonb(t)::text COLLATE "C"`,
          );
          result[tablename] = rows.map(({ row }) => row);
        }
        return result;
      };
      const matches = async () => {
        const [row] =
          await h.client`SELECT creative_dcr_snapshot_matches(s) AS youtube,
          creative_dcr_snapshot_matches(jsonb_populate_record(NULL::publishing_placement_snapshots,to_jsonb(s)||'{"mode":"tiktok_direct"}'::jsonb)) AS tiktok,
          creative_dcr_snapshot_matches(jsonb_populate_record(NULL::publishing_placement_snapshots,to_jsonb(s)||'{"mode":"instagram_reels"}'::jsonb)) AS instagram
          FROM publishing_placement_snapshots s WHERE s.workspace_id=${f.id} AND s.placement_id=${saved.id} AND s.revision=${reviewed.revision}`;
        return row;
      };
      expect(await matches()).toEqual({
        youtube: true,
        tiktok: false,
        instagram: false,
      });
      const before = await snapshot();
      expect(before.creative_distribution_content_revisions).toHaveLength(1);
      expect(before.publishing_placement_snapshots).toHaveLength(1);
      expect(before.creative_distribution_retentions).toHaveLength(1);
      expect(before.publishing_pilot_post_operations).toHaveLength(1);
      const oldLedger = [
        ...(await h.client`SELECT id,hash,created_at::text AS created_at FROM __drizzle_migrations ORDER BY id`),
      ];
      expect(oldLedger).toHaveLength(37);

      await h.upgrade(38);
      expect(await snapshot()).toEqual(before);
      const appended = [
        ...(await h.client`SELECT id,hash,created_at::text AS created_at FROM __drizzle_migrations ORDER BY id`),
      ];
      expect(appended).toHaveLength(38);
      expect(appended.slice(0, 37)).toEqual(oldLedger);
      // These are virtual matcher inputs, not seeded TikTok placement proofs.
      // The separate genuine TikTok case supplies full creator/provider binding.
      expect(await matches()).toEqual({
        youtube: true,
        tiktok: true,
        instagram: false,
      });
      await h.upgrade(38);
      expect(await snapshot()).toEqual(before);
      expect([
        ...(await h.client`SELECT id,hash,created_at::text AS created_at FROM __drizzle_migrations ORDER BY id`),
      ]).toEqual(appended);
      expect(transport.publicationCalls).toHaveLength(0);
      expect(await h.client`SELECT id FROM billing_accounts`).toHaveLength(0);
      expect(await h.client`SELECT id FROM billing_subscriptions`).toHaveLength(
        0,
      );
    } finally {
      bound.database = undefined;
      bound.fetch = undefined;
      bound.storage = undefined;
      bound.beforeCommit = undefined;
      await h.close();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  }, 120000);
});
