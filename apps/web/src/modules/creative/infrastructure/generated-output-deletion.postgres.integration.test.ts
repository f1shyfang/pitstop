import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { AppDb } from "@/lib/db";
import type { GeneratedOutputStoragePort } from "../application/generated-output-storage";
import {
  assertDeletionTestTarget,
  createDeletionNativeDatabase,
  createDeletionTransport,
  createDeletionWorkspace,
  creativeTransaction,
  type DeletionDatabase,
  deletionOrigin,
  deletionServiceToken,
  mutationRequest,
  nativeBrandReferenceBytes,
  uploadDeletionBrandReference,
} from "./generated-output-deletion.native-fixture";
import { createPostgresMediaSetRepository } from "./media/postgres-media-set-repository";
import { createPostgresPersonaRepository } from "./media/postgres-persona-repository";

const bound = vi.hoisted(() => ({
  database: undefined as AppDb | undefined,
  privateReadCalls: 0,
  transactionErrors: [] as string[],
  clerkUserId: "",
  fetch: undefined as typeof fetch | undefined,
  storage: undefined as GeneratedOutputStoragePort | undefined,
}));
vi.mock("server-only", () => ({}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: bound.clerkUserId || null,
    sessionId: "owned-deletion-native",
  }),
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getDb: () => {
    if (!bound.database) throw new Error("Owned deletion DB not initialized");
    return new Proxy(bound.database, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver);
        if (key !== "transaction") return value;
        return (...args: unknown[]) =>
          (Reflect.apply(value, target, args) as Promise<unknown>).catch(
            (error: unknown) => {
              const e = error as {
                message?: string;
                cause?: { code?: string; message?: string };
              };
              bound.transactionErrors.push(
                `${e.message ?? ""} ${e.cause?.message ?? ""}`,
              );
              console.info(
                "NATIVE actual transaction failure",
                JSON.stringify({
                  message: e.message,
                  causeCode: e.cause?.code,
                  causeMessage: e.cause?.message,
                }),
              );
              throw error;
            },
          );
      },
    });
  },
}));
vi.mock("./providers/openai-provider", async (original) => {
  const real = await original<typeof import("./providers/openai-provider")>();
  return {
    ...real,
    createOpenAIProviderFromEnv: () =>
      new real.OpenAIGenerationProvider({
        apiKey: "controlled-native-key",
        manualUncertaintyReconciliation: true,
        fetch: bound.fetch,
      }),
  };
});
vi.mock("./providers/replicate-provider", async (original) => {
  const real =
    await original<typeof import("./providers/replicate-provider")>();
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
});
vi.mock("./media/r2-generated-output-storage", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  createR2GeneratedOutputStorageFromEnv: () => bound.storage,
}));
vi.mock("./media/configured-media-probe", () => ({
  createConfiguredMediaProbe: () => ({
    inspect: async (_bytes: Uint8Array, mime: string) => ({
      kind: mime.startsWith("image/") ? "image" : "video",
      mime,
      width: mime.startsWith("image/") ? 1 : 16,
      height: mime.startsWith("image/") ? 1 : 16,
      ...(mime.startsWith("video/") ? { durationMs: 1000 } : {}),
    }),
  }),
}));
vi.mock("./media/r2-private-storage", () => ({
  createR2PrivateMediaStorageFromEnv: () => ({
    immutableKey: () => "unused-legacy-key",
    readImmutable: async () => nativeBrandReferenceBytes,
    issueRead: async () => {
      bound.privateReadCalls++;
      throw new Error("Unexpected private access after deletion");
    },
  }),
}));
const target = process.env.CREATIVE_DELETION_TEST_DATABASE_URL;
if (process.env.CREATIVE_DELETION_NATIVE_REQUIRED === "true" && !target)
  throw new Error(
    "CREATIVE_DELETION_NATIVE_REQUIRED requires explicit CREATIVE_DELETION_TEST_DATABASE_URL",
  );
describe.skipIf(!target)(
  "mounted captured-output deletion and default cleanup",
  { timeout: 60_000 },
  () => {
    let db: DeletionDatabase;
    let fixtureOpen = false;
    let transport: ReturnType<typeof createDeletionTransport>;
    beforeAll(async () => {
      if (!target) throw new Error("Explicit guarded native URL required");
      assertDeletionTestTarget(target);
      vi.stubEnv(
        "DATABASE_URL",
        "postgresql://fixture:fixture@127.0.0.1:1/unreachable_placeholder",
      );
      vi.stubEnv("APP_ORIGIN", deletionOrigin);
      vi.stubEnv("INTERNAL_JOB_TOKEN", deletionServiceToken);
      vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
    }, 60_000);
    beforeEach(async () => {
      if (!target) throw new Error("Explicit guarded native URL required");
      db = await createDeletionNativeDatabase(target);
      fixtureOpen = true;
      bound.database = db.database;
      vi.resetModules();
      transport = createDeletionTransport();
      bound.fetch = transport.fetch;
      bound.storage = transport.storage;
      bound.clerkUserId = "";
      bound.privateReadCalls = 0;
      bound.transactionErrors = [];
    });
    afterEach(async () => {
      try {
        if (fixtureOpen) await db.close();
      } finally {
        fixtureOpen = false;
        bound.database = undefined;
        bound.storage = undefined;
        bound.fetch = undefined;
      }
    }, 30_000);
    afterAll(() => {
      vi.unstubAllEnvs();
    });
    async function runDefault() {
      const { POST } = await import("@/app/api/internal/creative/runner/route");
      const response = await POST(
        new Request(`${deletionOrigin}/api/internal/creative/runner`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${deletionServiceToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ limit: 20 }),
        }),
      );
      expect(response.status, await response.clone().text()).toBe(200);
      return response.json();
    }
    async function makeCaptured(operation: "image" | "video" = "video") {
      const f = await createDeletionWorkspace(db);
      bound.clerkUserId = f.actor.clerkUserId;
      const reference =
        operation === "image"
          ? await uploadDeletionBrandReference(db, f)
          : undefined;
      const quotes = await import(
        "@/app/api/workspaces/[workspaceId]/creative/quotes/route"
      );
      console.info("NATIVE stage", Date.now(), "quote", f.id, operation);
      const quoteResponse = await quotes.POST(
        mutationRequest(f, "quotes", {
          operation,
          formatKey: "ai",
          modeKey: `ai:${operation}`,
          model:
            operation === "image" ? "openai-brand-image" : "replicate-video",
          prompt: "Owned native deletion proof",
          options: {},
          inspiration: [],
          media: [],
          sets: [],
          ...(reference
            ? { brandRef: { id: f.id, version: reference.brandRevision } }
            : {}),
        }),
      );
      expect(quoteResponse.status, await quoteResponse.clone().text()).toBe(
        201,
      );
      const quote = await quoteResponse.json();
      const jobs = await import(
        "@/app/api/workspaces/[workspaceId]/creative/jobs/route"
      );
      console.info("NATIVE stage", Date.now(), "approval", f.id);
      const approval = await jobs.POST(
        mutationRequest(f, "jobs", {
          quoteId: quote.data.quoteId,
          approved: true,
        }),
      );
      expect(approval.status, await approval.clone().text()).toBe(202);
      const approved = await approval.json(),
        jobId = String(approved.data.jobId);
      for (let attempt = 0; attempt < 8; attempt++) {
        console.info(
          "NATIVE stage",
          Date.now(),
          "generation runner",
          f.id,
          attempt,
        );
        await runDefault();
        const [job] =
          await db.client`SELECT settlement_state FROM creative_jobs WHERE workspace_id=${f.id} AND id=${jobId}`;
        if (job?.settlement_state === "captured") break;
        await db.client`UPDATE creative_outbox SET next_attempt_at=clock_timestamp() WHERE workspace_id=${f.id} AND job_id=${jobId} AND status='pending'`;
      }
      const [row] =
        await db.client`SELECT m.id,m.version,m.byte_size::text,j.settlement_state,j.output_quota_state,j.result_manifest FROM creative_media m JOIN creative_jobs j ON j.workspace_id=m.workspace_id AND j.id=m.source_job_id WHERE m.workspace_id=${f.id} AND j.id=${jobId}`;
      expect(row).toMatchObject({
        settlement_state: "captured",
        output_quota_state: "committed",
      });
      if (!row)
        throw new Error("Mounted generation did not produce captured media");
      expect(
        transport.storageRequests.filter((r) => r.method === "PUT"),
      ).toHaveLength(1);
      return {
        ...f,
        operation,
        jobId,
        assetId: String(row.id),
        version: Number(row.version),
        bytes: String(row.byte_size),
        manifest: row.result_manifest,
        remainingBytes: String(reference?.retainedBytes ?? 0),
        totalBytes: String(
          Number(row.byte_size) + (reference?.retainedBytes ?? 0),
        ),
      };
    }
    type Captured = Awaited<ReturnType<typeof makeCaptured>>;
    async function deletion(
      f: Captured,
      key = randomUUID(),
      version = f.version,
      actor = f.actor,
      workspace = f.id,
    ) {
      bound.clerkUserId = actor.clerkUserId;
      const { DELETE } = await import(
        "@/app/api/workspaces/[workspaceId]/creative/media/[mediaId]/route"
      );
      return DELETE(
        mutationRequest(
          { actor, id: workspace },
          `media/${f.assetId}`,
          { expectedVersion: version },
          key,
          "DELETE",
        ),
        {
          params: Promise.resolve({
            workspaceId: workspace,
            mediaId: f.assetId,
          }),
        },
      );
    }
    async function facts(f: Captured) {
      const [row] =
        await db.client`SELECT m.status,m.quota_state,m.version,j.execution_state,j.settlement_state,j.output_quota_state,j.result_manifest,a.state AS byte_allocation,r.state AS action_state,
      (SELECT used::text FROM billing_pilot_usage WHERE workspace_id=m.workspace_id AND meter='storage.bytes') AS storage_used,
      (SELECT held::text FROM billing_pilot_usage WHERE workspace_id=m.workspace_id AND meter='storage.bytes') AS storage_held,
      (SELECT used::text FROM billing_pilot_usage WHERE workspace_id=m.workspace_id AND meter=${f.operation === "image" ? "creative.static" : "creative.video"}) AS action_used,
      (SELECT count(*)::int FROM creative_generated_output_deletions WHERE workspace_id=m.workspace_id AND media_id=m.id) AS deletions,
      (SELECT count(*)::int FROM billing_pilot_generated_output_effects WHERE workspace_id=m.workspace_id AND job_id=j.id AND kind='release_used') AS byte_releases,
      (SELECT count(*)::int FROM billing_operations WHERE workspace_id=m.workspace_id::text) AS paid_rows
      FROM creative_media m JOIN creative_jobs j ON j.workspace_id=m.workspace_id AND j.id=m.source_job_id JOIN billing_pilot_generated_output_allocations a ON a.workspace_id=j.workspace_id AND a.job_id=j.id JOIN billing_pilot_creative_operations o ON o.workspace_id=j.workspace_id AND o.job_id=j.id JOIN billing_pilot_reservations r ON r.id=o.reservation_id WHERE m.workspace_id=${f.id} AND m.id=${f.assetId}`;
      return row;
    }
    function assertStillCharged(
      row: Awaited<ReturnType<typeof facts>>,
      f: Captured,
    ) {
      expect(row).toMatchObject({
        status: "archived",
        quota_state: "committed",
        byte_allocation: "used",
        output_quota_state: "committed",
        action_state: "captured",
        action_used: "1",
        storage_used: f.totalBytes,
        storage_held: "0",
        byte_releases: 0,
        paid_rows: 0,
      });
      expect(row?.result_manifest).toEqual(f.manifest);
    }
    async function removeRequester(f: Captured) {
      const successor = await createDeletionWorkspace(db);
      await db.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.id},${successor.actor.userId})`;
      await db.client.begin(async (tx) => {
        await tx`UPDATE identity_workspaces SET owner_user_id=${successor.actor.userId},version=version+1 WHERE id=${f.id}`;
        await tx`DELETE FROM identity_memberships WHERE workspace_id=${f.id} AND user_id=${f.actor.userId}`;
      });
    }
    async function makeDue(f: Captured) {
      await db.client`UPDATE creative_outbox SET next_attempt_at=clock_timestamp(),lease_until=clock_timestamp()-interval '1 second' WHERE workspace_id=${f.id} AND job_id=${f.jobId} AND status IN('pending','leased')`;
      await db.client`UPDATE creative_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE workspace_id=${f.id} AND id=${f.jobId} AND lease_token IS NOT NULL`;
    }
    it.each(["image", "video"] as const)(
      "deletes default %s once and releases only exact bytes with immutable replay",
      async (operation) => {
        const f = await makeCaptured(operation),
          key = randomUUID(),
          providerCalls = transport.providerRequests.length;
        console.info("NATIVE stage", Date.now(), "deletion admission", f.id);
        const response = await deletion(f, key);
        expect(response.status, await response.clone().text()).toBe(202);
        const receipt = (await response.json()).data;
        expect(receipt).toMatchObject({
          assetId: f.assetId,
          sourceVersion: f.version,
        });
        assertStillCharged(await facts(f), f);
        const jobRoute = await import(
          "@/app/api/workspaces/[workspaceId]/creative/jobs/[jobId]/route"
        );
        const hiddenJob = await jobRoute.GET(
          new Request(
            `${deletionOrigin}/api/workspaces/${f.id}/creative/jobs/${f.jobId}`,
          ),
          { params: Promise.resolve({ jobId: f.jobId }) },
        );
        expect(
          bound.privateReadCalls,
          "Job GET must not attempt private storage after deletion admission",
        ).toBe(0);
        expect(hiddenJob.status, await hiddenJob.clone().text()).toBe(200);
        expect((await hiddenJob.json()).data.job.outputs).toEqual([]);
        const access = await import(
          "@/app/api/workspaces/[workspaceId]/creative/media/[mediaId]/access/route"
        );
        console.info("NATIVE stage", Date.now(), "private access", f.id);
        const denied = await access.GET(
          new Request(
            `${deletionOrigin}/api/workspaces/${f.id}/creative/media/${f.assetId}/access?version=${f.version}`,
          ),
          { params: Promise.resolve({ mediaId: f.assetId }) },
        );
        expect(denied.status).toBe(400);
        expect((await denied.json()).error.code).toBe("NOT_READY");
        expect(bound.privateReadCalls).toBe(0);
        console.info("NATIVE stage", Date.now(), "cleanup", f.id);
        await runDefault();
        console.info("NATIVE stage", Date.now(), "cleanup completed", f.id);
        expect(await facts(f)).toMatchObject({
          status: "archived",
          quota_state: "deleted",
          version: f.version + 2,
          byte_allocation: "released",
          output_quota_state: "released",
          settlement_state: "captured",
          action_state: "captured",
          action_used: "1",
          storage_used: f.remainingBytes,
          storage_held: "0",
          deletions: 1,
          byte_releases: 1,
          paid_rows: 0,
        });
        expect((await facts(f))?.result_manifest).toEqual(f.manifest);
        console.info("NATIVE stage", Date.now(), "replay", f.id);
        const replay = await deletion(f, key);
        expect(replay.status).toBe(202);
        expect((await replay.json()).data).toEqual(receipt);
        console.info("NATIVE stage", Date.now(), "postcomplete batch", f.id);
        await runDefault();
        console.info("NATIVE stage", Date.now(), "postcomplete finished", f.id);
        expect(transport.providerRequests).toHaveLength(providerCalls);
        expect(
          transport.storageRequests.filter((r) => r.method === "PUT"),
        ).toHaveLength(1);
        expect(
          transport.storageRequests.filter((r) => r.method === "DELETE"),
        ).toHaveLength(1);
        const [work] =
          await db.client`SELECT status FROM creative_outbox WHERE workspace_id=${f.id} AND job_id=${f.jobId} AND kind='cleanup'`;
        expect(work?.status).toBe("done");
      },
      120_000,
    );
    it("requires current tenant authority, CAS and exact original scoped replay", async () => {
      const f = await makeCaptured(),
        stranger = await createDeletionWorkspace(db);
      expect(
        (await deletion(f, randomUUID(), f.version, stranger.actor)).status,
      ).toBe(404);
      expect(
        (await deletion(f, randomUUID(), f.version, f.actor, stranger.id))
          .status,
      ).toBe(404);
      expect((await deletion(f, randomUUID(), f.version + 1)).status).toBe(409);
      await db.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.id},${stranger.actor.userId})`;
      const key = randomUUID();
      const admitted = await deletion(f, key, f.version, stranger.actor);
      expect(admitted.status, await admitted.clone().text()).toBe(202);
      const original = (await admitted.json()).data;
      const replay = await deletion(f, key, f.version, stranger.actor);
      expect(replay.status).toBe(202);
      expect((await replay.json()).data).toEqual(original);
      expect(
        (await deletion(f, key, f.version + 1, stranger.actor)).status,
      ).toBe(409);
      expect((await deletion(f, randomUUID())).status).toBe(409);
      expect((await deletion(f, key)).status).toBe(409);
      expect((await facts(f))?.deletions).toBe(1);
      expect(
        transport.storageRequests.filter((r) => r.method === "DELETE"),
      ).toHaveLength(0);
    });
    it("keeps bytes and action charged when real R2 DELETE acknowledgement is lost, including absent-object retry", async () => {
      const f = await makeCaptured();
      expect((await deletion(f)).status).toBe(202);
      transport.loseDeleteAck();
      await runDefault();
      assertStillCharged(await facts(f), f);
      expect(transport.objects.size).toBe(0);
      const [receipt] =
        await db.client`SELECT count(*)::int AS confirmations FROM creative_generation_receipts WHERE workspace_id=${f.id} AND job_id=${f.jobId} AND receipt_type='output_delete_confirmed'`;
      expect(receipt?.confirmations).toBe(0);
      vi.resetModules();
      await makeDue(f);
      await runDefault();
      assertStillCharged(await facts(f), f);
      expect(
        transport.storageRequests.filter((r) => r.method === "DELETE"),
      ).toHaveLength(1);
    });
    it("finishes only admitted original cleanup after ownership transfer and requester removal", async () => {
      console.info("NATIVE ownership cleanup", Date.now(), "capture start");
      const f = await makeCaptured();
      console.info("NATIVE ownership cleanup", Date.now(), "captured");
      expect((await deletion(f)).status).toBe(202);
      await removeRequester(f);
      expect((await deletion(f)).status).toBe(404);
      console.info(
        "NATIVE ownership cleanup",
        Date.now(),
        "requester removed and denied",
      );
      await runDefault();
      expect(await facts(f)).toMatchObject({
        quota_state: "deleted",
        storage_used: f.remainingBytes,
        action_used: "1",
        action_state: "captured",
      });
      console.info(
        "NATIVE ownership cleanup",
        Date.now(),
        "original cleanup complete",
      );
    }, 90_000);
    it("recovers an expired original cleanup claim after requester removal without a batch 500 or duplicate effects", async ({
      onTestFinished,
    }) => {
      const f = await makeCaptured();
      const requestKey = randomUUID();
      expect((await deletion(f, requestKey)).status).toBe(202);
      await removeRequester(f);
      expect((await deletion(f, requestKey)).status).toBe(404);
      const charged = await facts(f);
      const originalReceipts = [
        ...(await db.client`SELECT id FROM creative_generation_receipts WHERE workspace_id=${f.id} AND job_id=${f.jobId} ORDER BY id`),
      ];
      const providerCalls = transport.providerRequests.length;
      let expiredToken = "";
      let originalFence = 0;
      const expireClaim = async (workId: string, leaseToken: string) => {
        const [claimed] =
          await db.client`SELECT o.job_id,o.kind,o.operation_key,j.claim_fence FROM creative_outbox o JOIN creative_jobs j ON j.workspace_id=o.workspace_id AND j.id=o.job_id WHERE o.id=${workId} AND o.workspace_id=${f.id} AND o.lease_token=${leaseToken} AND j.lease_token=${leaseToken}`;
        expect(claimed).toMatchObject({
          job_id: f.jobId,
          kind: "cleanup",
          operation_key: `creative:${f.jobId}:output-cleanup`,
        });
        expiredToken = leaseToken;
        originalFence = Number(claimed.claim_fence);
        await db.client.begin(async (tx) => {
          expect(
            await tx`UPDATE creative_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE workspace_id=${f.id} AND id=${f.jobId} AND lease_token=${leaseToken} RETURNING id`,
          ).toHaveLength(1);
          expect(
            await tx`UPDATE creative_outbox SET lease_until=clock_timestamp()-interval '1 second' WHERE workspace_id=${f.id} AND id=${workId} AND job_id=${f.jobId} AND lease_token=${leaseToken} RETURNING id`,
          ).toHaveLength(1);
        });
      };
      vi.resetModules();
      vi.doMock("./postgres-generation-repository", async () => {
        const actual = await vi.importActual<
          typeof import("./postgres-generation-repository")
        >("./postgres-generation-repository");
        return {
          ...actual,
          createPostgresGenerationRepository(
            ...args: Parameters<
              typeof actual.createPostgresGenerationRepository
            >
          ) {
            const repository = actual.createPostgresGenerationRepository(
              ...args,
            );
            return {
              ...repository,
              async claimWork(
                input: Parameters<typeof repository.claimWork>[0],
              ) {
                const claimed = await repository.claimWork(input);
                // Change only the committed test lease, once, before processing.
                if (claimed && !expiredToken)
                  await expireClaim(input.workId, input.leaseToken);
                return claimed;
              },
            };
          },
        };
      });
      onTestFinished(() => {
        vi.doUnmock("./postgres-generation-repository");
      });
      const stale = await runDefault();
      expect(stale).toMatchObject({ data: { claimed: 1, completed: 0 } });
      expect(expiredToken).not.toBe("");
      expect(await facts(f)).toEqual(charged);
      expect([
        ...(await db.client`SELECT id FROM creative_generation_receipts WHERE workspace_id=${f.id} AND job_id=${f.jobId} ORDER BY id`),
      ]).toEqual(originalReceipts);
      expect(
        transport.storageRequests.filter((r) => r.method === "DELETE"),
      ).toHaveLength(0);
      expect(transport.providerRequests).toHaveLength(providerCalls);
      const [expired] =
        await db.client`SELECT o.status,o.lease_token,(o.lease_until<=clock_timestamp()) AS expired FROM creative_outbox o WHERE o.workspace_id=${f.id} AND o.job_id=${f.jobId} AND o.kind='cleanup'`;
      expect(expired).toMatchObject({
        status: "leased",
        lease_token: expiredToken,
        expired: true,
      });

      // Expired leased work is naturally due: the fresh actual claim must use
      // the admitted deletion and original occupancy after membership loss.
      const recovered = await runDefault();
      expect(recovered).toMatchObject({ data: { claimed: 1, completed: 1 } });
      expect(await facts(f)).toMatchObject({
        quota_state: "deleted",
        storage_used: f.remainingBytes,
        action_used: "1",
        action_state: "captured",
        byte_releases: 1,
        deletions: 1,
        paid_rows: 0,
      });
      const [finished] =
        await db.client`SELECT j.claim_fence,o.status,o.lease_token FROM creative_jobs j JOIN creative_outbox o ON o.workspace_id=j.workspace_id AND o.job_id=j.id WHERE j.workspace_id=${f.id} AND j.id=${f.jobId} AND o.kind='cleanup'`;
      expect(Number(finished.claim_fence)).toBe(originalFence + 1);
      expect(finished).toMatchObject({ status: "done", lease_token: null });
      expect(
        transport.storageRequests.filter((r) => r.method === "DELETE"),
      ).toHaveLength(1);
      const completed = await facts(f);
      expect(await runDefault()).toMatchObject({
        data: { claimed: 0, completed: 0 },
      });
      expect(await facts(f)).toEqual(completed);
      expect(
        transport.storageRequests.filter((r) => r.method === "DELETE"),
      ).toHaveLength(1);
      expect(transport.providerRequests).toHaveLength(providerCalls);
      expect((await deletion(f, requestKey)).status).toBe(404);
    }, 90_000);
    it("reuses the committed DELETE confirmation if the lease expires before storage settlement after requester removal", async () => {
      const f = await makeCaptured();
      const providerCalls = transport.providerRequests.length;
      const key = randomUUID();
      expect((await deletion(f, key)).status).toBe(202);
      await removeRequester(f);
      expect((await deletion(f, key)).status).toBe(404);

      // Expire both halves of this claim at the durable acknowledgement
      // boundary. Leave the original receipt, audit and outbox work intact.
      await db.client.unsafe(`
        CREATE FUNCTION ${db.namespace}.expire_confirmed_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          UPDATE creative_jobs SET lease_until=clock_timestamp()-interval '1 second'
            WHERE workspace_id=NEW.workspace_id AND id=NEW.job_id AND lease_token=NEW.claim_token;
          UPDATE creative_outbox SET lease_until=clock_timestamp()-interval '1 second'
            WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id AND kind='cleanup' AND lease_token=NEW.claim_token;
          RETURN NEW;
        END $$;
        CREATE TRIGGER expire_confirmed_cleanup AFTER INSERT ON creative_generation_receipts
          FOR EACH ROW WHEN (NEW.receipt_type='output_delete_confirmed')
          EXECUTE FUNCTION ${db.namespace}.expire_confirmed_cleanup();
      `);
      expect(await runDefault()).toMatchObject({
        data: { claimed: 1, completed: 0 },
      });
      assertStillCharged(await facts(f), f);
      expect(transport.objects.size).toBe(0);
      const confirmations = () => db.client`
        SELECT id,claim_fence FROM creative_generation_receipts
        WHERE workspace_id=${f.id} AND job_id=${f.jobId} AND receipt_type='output_delete_confirmed'`;
      const original = await confirmations();
      expect(original).toHaveLength(1);

      vi.resetModules();
      expect(await runDefault()).toMatchObject({
        data: { claimed: 1, completed: 1 },
      });
      expect([...(await confirmations())]).toEqual([...original]);
      const [finished] = await db.client`
        SELECT j.claim_fence,o.status,o.attempts,
          creative_generated_output_deletion_is_bound(j.workspace_id,j.id) AS bound
        FROM creative_jobs j JOIN creative_outbox o ON o.workspace_id=j.workspace_id AND o.job_id=j.id
        WHERE j.workspace_id=${f.id} AND j.id=${f.jobId} AND o.kind='cleanup'`;
      expect(Number(finished.claim_fence)).toBe(
        Number(original[0].claim_fence) + 1,
      );
      expect(finished).toMatchObject({
        status: "done",
        attempts: 2,
        bound: true,
      });
      const audits = await db.client`
        SELECT actor_user_id,target_id FROM identity_audit_events
        WHERE workspace_id=${f.id} AND action='creative.media.deletion_requested'`;
      expect([...audits]).toEqual([
        { actor_user_id: f.actor.userId, target_id: f.assetId },
      ]);
      expect(await facts(f)).toMatchObject({
        quota_state: "deleted",
        storage_used: f.remainingBytes,
        byte_releases: 1,
        deletions: 1,
        action_state: "captured",
        action_used: "1",
        paid_rows: 0,
      });
      expect(
        transport.storageRequests.filter((r) => r.method === "DELETE"),
      ).toHaveLength(1);
      expect(transport.providerRequests).toHaveLength(providerCalls);
    }, 90_000);
    it("rolls back byte release before finalizer, then retries committed confirmation without DELETE", async () => {
      const f = await makeCaptured();
      expect((await deletion(f)).status).toBe(202);
      await db.client.unsafe(
        `CREATE FUNCTION ${db.namespace}.deletion_release_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.workspace_id='${f.id}'::uuid AND OLD.output_quota_state='committed' AND NEW.output_quota_state='released' AND NEW.settlement_state='captured' THEN RAISE EXCEPTION 'controlled quota projection before finalizer'; END IF; RETURN NEW; END $$; CREATE TRIGGER deletion_release_fault AFTER UPDATE ON creative_jobs FOR EACH ROW EXECUTE FUNCTION ${db.namespace}.deletion_release_fault();`,
      );
      try {
        await runDefault();
        expect(
          bound.transactionErrors.some((e) =>
            e.includes("controlled quota projection before finalizer"),
          ),
        ).toBe(true);
        assertStillCharged(await facts(f), f);
        console.info(
          "NATIVE release recovery",
          Date.now(),
          "rollback verified",
        );
      } finally {
        await db.client.unsafe(
          `DROP TRIGGER deletion_release_fault ON creative_jobs; DROP FUNCTION ${db.namespace}.deletion_release_fault();`,
        );
      }
      const [confirmed] =
        await db.client`SELECT count(*)::int AS n FROM creative_generation_receipts WHERE workspace_id=${f.id} AND job_id=${f.jobId} AND receipt_type='output_delete_confirmed'`;
      expect(confirmed?.n).toBe(1);
      vi.resetModules();
      await makeDue(f);
      await runDefault();
      expect(await facts(f)).toMatchObject({
        quota_state: "deleted",
        storage_used: f.remainingBytes,
        byte_releases: 1,
        action_used: "1",
      });
      expect(
        transport.storageRequests.filter((r) => r.method === "DELETE"),
      ).toHaveLength(1);
      console.info(
        "NATIVE release recovery",
        Date.now(),
        "confirmed retry complete",
      );
    }, 90_000);
    it("finishes outbox after terminal commit/restart without duplicate DELETE or action settlement", async () => {
      console.info("NATIVE restart recovery", Date.now(), "capture start");
      const f = await makeCaptured();
      console.info("NATIVE restart recovery", Date.now(), "captured");
      expect((await deletion(f)).status).toBe(202);
      await db.client.unsafe(
        `CREATE FUNCTION ${db.namespace}.deletion_finish_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.workspace_id='${f.id}'::uuid AND NEW.kind='cleanup' AND NEW.status='done' THEN RAISE EXCEPTION 'controlled finishWork failure after terminal commit'; END IF; RETURN NEW; END $$; CREATE TRIGGER deletion_finish_fault BEFORE UPDATE ON creative_outbox FOR EACH ROW EXECUTE FUNCTION ${db.namespace}.deletion_finish_fault();`,
      );
      try {
        await runDefault();
        expect(
          bound.transactionErrors.some((e) =>
            e.includes("controlled finishWork failure after terminal commit"),
          ),
        ).toBe(true);
        const [unfinished] =
          await db.client`SELECT status FROM creative_outbox WHERE workspace_id=${f.id} AND job_id=${f.jobId} AND kind='cleanup'`;
        expect(unfinished?.status).not.toBe("done");
        expect(await facts(f)).toMatchObject({
          quota_state: "deleted",
          storage_used: f.remainingBytes,
          byte_releases: 1,
          action_used: "1",
        });
        console.info(
          "NATIVE restart recovery",
          Date.now(),
          "terminal committed and finish fault verified",
        );
      } finally {
        await db.client.unsafe(
          `DROP TRIGGER deletion_finish_fault ON creative_outbox; DROP FUNCTION ${db.namespace}.deletion_finish_fault();`,
        );
      }
      vi.resetModules();
      await makeDue(f);
      await runDefault();
      const [work] =
        await db.client`SELECT status FROM creative_outbox WHERE workspace_id=${f.id} AND job_id=${f.jobId} AND kind='cleanup'`;
      expect(work?.status).toBe("done");
      expect(
        transport.storageRequests.filter((r) => r.method === "DELETE"),
      ).toHaveLength(1);
      expect(await facts(f)).toMatchObject({
        byte_releases: 1,
        action_used: "1",
        paid_rows: 0,
      });
      console.info(
        "NATIVE restart recovery",
        Date.now(),
        "reconstructed outbox complete",
      );
    }, 90_000);
    it("rejects fabricated archived-committed projection and admitted resurrection", async () => {
      const f = await makeCaptured();
      await expect(
        db.client`UPDATE creative_media SET status='archived',version=version+1 WHERE workspace_id=${f.id} AND id=${f.assetId}`,
      ).rejects.toThrow();
      expect((await deletion(f)).status).toBe(202);
      await expect(
        db.client`UPDATE creative_media SET status='ready',version=version+1 WHERE workspace_id=${f.id} AND id=${f.assetId}`,
      ).rejects.toThrow();
      assertStillCharged(await facts(f), f);
    });
    async function observeBlocked(blockerPid: number) {
      for (let i = 0; i < 100; i++) {
        const [row] =
          await db.client`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE ${blockerPid}::int=ANY(pg_blocking_pids(pid))) AS blocked`;
        if (row?.blocked) return;
        await delay(10);
      }
      throw new Error(
        "Competing real transaction did not block on producer workspace",
      );
    }
    it.each(["set", "persona"] as const)(
      "actual %s writer wins: deletion waits then rejects real hold without storage IO",
      async (kind) => {
        const f = await makeCaptured(kind === "persona" ? "image" : "video");
        let release!: () => void, locked!: (pid: number) => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
          }),
          acquired = new Promise<number>((resolve) => {
            locked = resolve;
          });
        const writer = db.database.transaction(async (tx) => {
          const creative = await creativeTransaction(tx, f);
          if (kind === "set")
            await createPostgresMediaSetRepository(creative).create({
              workspaceId: f.id,
              actorId: f.actor.userId,
              name: "Real retained set",
              mediaType: f.operation,
              members: [
                { mediaId: f.assetId, mediaVersion: f.version, position: 0 },
              ],
            });
          else {
            const repo = createPostgresPersonaRepository(creative);
            const persona = await repo.create({
              workspaceId: f.id,
              actorId: f.actor.userId,
              name: "Real retained persona",
              attributes: {},
            });
            await repo.confirmBase({
              workspaceId: f.id,
              actorId: f.actor.userId,
              personaId: persona.id,
              expectedVersion: persona.version,
              mediaId: f.assetId,
              mediaVersion: f.version,
            });
          }
          const [pid] = await creative.unsafe<{ pid: number }>(
            "SELECT pg_backend_pid()::int AS pid",
          );
          locked(Number(pid?.pid));
          await gate;
        });
        const pid = await Promise.race([
          acquired,
          writer.then(() => {
            throw new Error("Writer ended before barrier");
          }),
        ]);
        const response = deletion(f);
        try {
          await observeBlocked(pid);
        } finally {
          release();
        }
        await writer;
        expect((await response).status).toBe(409);
        expect(await facts(f)).toMatchObject({
          status: "ready",
          quota_state: "committed",
          deletions: 0,
          storage_used: f.totalBytes,
        });
        expect(
          transport.storageRequests.filter((r) => r.method === "DELETE"),
        ).toHaveLength(0);
      },
    );

    it("delete wins: actual waiting set writer rechecks archived version after admission commit", async () => {
      const f = await makeCaptured(),
        advisory = 918201;
      let release!: () => void, held!: (pid: number) => void;
      const gate = new Promise<void>((resolve) => {
          release = resolve;
        }),
        acquired = new Promise<number>((resolve) => {
          held = resolve;
        });
      const barrier = db.client.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${advisory})`;
        const [row] = await tx`SELECT pg_backend_pid()::int AS pid`;
        held(Number(row?.pid));
        await gate;
      });
      const barrierPid = await acquired;
      await db.client.unsafe(
        `CREATE FUNCTION ${db.namespace}.deletion_admission_barrier() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.workspace_id='${f.id}'::uuid THEN PERFORM pg_advisory_xact_lock(${advisory}); END IF; RETURN NEW; END $$; CREATE TRIGGER deletion_admission_barrier AFTER INSERT ON creative_generated_output_deletions FOR EACH ROW EXECUTE FUNCTION ${db.namespace}.deletion_admission_barrier();`,
      );
      const response = deletion(f);
      let writer: Promise<unknown> | undefined;
      try {
        await observeBlocked(barrierPid);
        writer = db.database.transaction(async (tx) =>
          createPostgresMediaSetRepository(
            await creativeTransaction(tx, f),
          ).create({
            workspaceId: f.id,
            actorId: f.actor.userId,
            name: "Waiting set",
            mediaType: f.operation,
            members: [
              { mediaId: f.assetId, mediaVersion: f.version, position: 0 },
            ],
          }),
        );
        writer.catch(() => {});
        for (let i = 0; i < 100; i++) {
          const [row] =
            await db.client`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid))>0`;
          if (Number(row?.n) >= 2) break;
          if (i === 99)
            throw new Error(
              "Set writer never joined actual deletion wait chain",
            );
          await delay(10);
        }
      } finally {
        release();
        await barrier;
      }
      try {
        expect((await response).status).toBe(202);
        if (!writer) throw new Error("Actual writer was not started");
        await expect(writer).rejects.toThrow(/ready|verified|changed/i);
      } finally {
        await db.client.unsafe(
          `DROP TRIGGER deletion_admission_barrier ON creative_generated_output_deletions; DROP FUNCTION ${db.namespace}.deletion_admission_barrier();`,
        );
      }
      assertStillCharged(await facts(f), f);
    });

    it("keeps immutable admission identity and rejects UPDATE, DELETE and TRUNCATE", async () => {
      const f = await makeCaptured();
      expect((await deletion(f)).status).toBe(202);
      await expect(
        db.client`UPDATE creative_generated_output_deletions SET idempotency_key='changed-original-key' WHERE workspace_id=${f.id}`,
      ).rejects.toThrow();
      await expect(
        db.client`DELETE FROM creative_generated_output_deletions WHERE workspace_id=${f.id}`,
      ).rejects.toThrow();
      await expect(
        db.client.unsafe("TRUNCATE creative_generated_output_deletions"),
      ).rejects.toThrow();
      expect((await facts(f))?.deletions).toBe(1);
      assertStillCharged(await facts(f), f);
    });
    it("rolls back an early SET CONSTRAINTS half-admission instead of exempting ready media", async () => {
      const f = await makeCaptured();
      let reachedHalfAdmission = false,
        constraintsReturned = false;
      await expect(
        db.database.transaction(async (tx) => {
          const creative = await creativeTransaction(tx, f);
          const { appendAuditReturningId } = await import("@/lib/audit");
          const auditId = await appendAuditReturningId(tx, {
            workspaceId: f.id,
            actorUserId: f.actor.userId,
            actorKind: "user",
            action: "creative.media.deletion_requested",
            targetType: "media",
            targetId: f.assetId,
            metadata: {},
          });
          const [capture] = await creative.unsafe<{ id: string }>(
            "SELECT id FROM creative_generation_receipts WHERE workspace_id=$1 AND job_id=$2 AND receipt_type='terminal_proof' AND attempt_key='terminal:captured:captured_output'",
            [f.id, f.jobId],
          );
          if (!capture)
            throw new Error("Actual settled capture receipt missing");
          const hash = createHash("sha256")
            .update(
              JSON.stringify([
                "creative-generated-output-deletion-v1",
                f.id,
                f.assetId,
                f.version,
              ]),
            )
            .digest("hex");
          await creative.unsafe(
            "INSERT INTO creative_generated_output_deletions(workspace_id,media_id,source_job_id,source_media_version,archived_media_version,requested_by,idempotency_key,request_hash,capture_receipt_id,audit_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
            [
              f.id,
              f.assetId,
              f.jobId,
              f.version,
              f.version + 1,
              f.actor.userId,
              randomUUID(),
              hash,
              capture.id,
              auditId,
            ],
          );
          const [half] = await creative.unsafe<{ n: number }>(
            "SELECT count(*)::int AS n FROM creative_generated_output_deletions WHERE workspace_id=$1 AND media_id=$2",
            [f.id, f.assetId],
          );
          if (half?.n !== 1)
            throw new Error("Valid immutable half-admission was not inserted");
          reachedHalfAdmission = true;
          await creative.unsafe("SET CONSTRAINTS ALL IMMEDIATE");
          constraintsReturned = true;
        }),
      ).rejects.toThrow();
      expect(reachedHalfAdmission).toBe(true);
      expect(constraintsReturned).toBe(false);
      expect(await facts(f)).toMatchObject({
        status: "ready",
        quota_state: "committed",
        deletions: 0,
        byte_releases: 0,
        storage_used: f.totalBytes,
        action_used: "1",
      });
      const [audit] =
        await db.client`SELECT count(*)::int AS n FROM identity_audit_events WHERE workspace_id=${f.id} AND action='creative.media.deletion_requested'`;
      expect(audit?.n).toBe(0);
    });
  },
);
