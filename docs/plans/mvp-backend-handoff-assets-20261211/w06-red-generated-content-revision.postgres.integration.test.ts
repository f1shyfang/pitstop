import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import type { GeneratedOutputStoragePort } from "@/modules/creative/application/generated-output-storage";
import {
  createDeletionNativeDatabase,
  type DeletionDatabase,
} from "@/modules/creative/infrastructure/generated-output-deletion.native-fixture";
import {
  appendDistributionAnnotation,
  generatedOriginalProof,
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
        return (...args: unknown[]) =>
          (Reflect.apply(value, target, args) as Promise<unknown>).catch(
            (error: unknown) => {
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
            },
          );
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
    vi.resetModules();
  }, 120000);
  afterEach(async () => {
    bound.database = undefined;
    bound.fetch = undefined;
    bound.storage = undefined;
    if (db) await db.close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }, 30000);
  it("keeps original linked caption valid but needs a new distribution revision for an actually appended same-variant caption", async () => {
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
    expect(response.status, JSON.stringify(body)).toBe(200);
  }, 90000);
});
