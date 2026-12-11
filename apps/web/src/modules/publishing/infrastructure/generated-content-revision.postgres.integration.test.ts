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
  produceLinkedSource,
} from "./linked-draft-workflow.test-fixture";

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
    for (const mode of ["tiktok_direct", "instagram_reels"]) {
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
            "Distribution content revisions are available only for YouTube Shorts.",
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
  it("cancels actual DCR scheduling after optional storage config loss and replays both hold releases without generation changes", async () => {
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
