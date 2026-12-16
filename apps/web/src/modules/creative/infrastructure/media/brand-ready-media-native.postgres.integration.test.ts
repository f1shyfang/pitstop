import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as saveVariant } from "@/app/api/workspaces/[workspaceId]/creative/creatives/[creativeId]/variants/route";
import { POST as createCreative } from "@/app/api/workspaces/[workspaceId]/creative/creatives/route";
import { requireActor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { installPilotPolicyInTransaction } from "@/modules/billing/application/pilot-service";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { enrollWorkspaceOwnerInFreePilot } from "@/modules/identity/infrastructure/pilot-enrollment";
import { createGenerationService } from "../../application/generation-jobs";
import type { PrivateObjectStoragePort } from "../../application/media-service";
import { createGenerationHandlers } from "../../presentation/generation-handlers";
import { createMediaHandlers } from "../../presentation/media-handlers";
import { createAppCreativeSql } from "../app-creative-sql";
import { createBrandReferenceImageMaterializer } from "../brand-reference-image-materializer";
import { createPostgresGenerationAccess } from "../generation-access";
import { createGenerationBillingAdapter } from "../generation-billing-adapter";
import { createGenerationFundingQuotePort } from "../generation-funding-quote";
import { createGenerationTerminalRuntime } from "../generation-terminal-runtime";
import { createPostgresGenerationRepository } from "../postgres-generation-repository";
import {
  OPENAI_BRAND_IMAGE_MODEL_KEY,
  OPENAI_BRAND_IMAGE_MODEL_VERSION,
} from "../providers/openai-brand-image-reference";
import { sharedCreativeIdentity } from "../shared-identity";
import { createPostgresMediaUploadRepository } from "./postgres-media-repository";
import { createRequestMediaQuota } from "./request-media-quota";

const fixture = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  clerkId: "",
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  getDb: () => {
    if (!fixture.db) throw new Error("fixture database unavailable");
    return fixture.db;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: fixture.clerkId,
    sessionId: "native-brand-media-session",
  }),
}));

const nativeUrl = process.env.PILOT_CREATIVE_TEST_DATABASE_URL;
const origin = "https://brand-media.test.invalid";

describe.skipIf(!nativeUrl)(
  "native existing-ready Creative media to Brand journey",
  () => {
    const namespace = `creative_brand_media_${randomUUID().replaceAll("-", "")}`;
    let client: ReturnType<typeof postgres>;
    let db: AppDb;
    let billing: ReturnType<typeof createBillingConsumerRuntime>;
    let handlers: ReturnType<typeof createMediaHandlers>;
    const oldOrigin = process.env.APP_ORIGIN;

    beforeAll(async () => {
      if (!nativeUrl) throw new Error("Native fixture URL is missing.");
      const url = new URL(nativeUrl);
      if (
        !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
        !/^\/test_[a-zA-Z0-9_]+$/.test(url.pathname)
      )
        throw new Error(
          "Only the allocated local Creative pilot fixture is allowed.",
        );
      client = postgres(nativeUrl, {
        max: 2,
        connection: {
          search_path: `${namespace},public`,
          application_name: `${namespace}_request`,
        },
        onnotice: () => {},
      });
      await client.unsafe(`CREATE SCHEMA ${namespace}`);
      await client.unsafe(
        "CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public; CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;",
      );
      const journal = JSON.parse(
        await readFile("drizzle/meta/_journal.json", "utf8"),
      ) as { entries: { tag: string }[] };
      if (!journal.entries.some((entry) => entry.tag.startsWith("0014_")))
        throw new Error(
          "Canonical pilot storage migration must be installed before this native proof.",
        );
      for (const entry of journal.entries) {
        const source = (await readFile(`drizzle/${entry.tag}.sql`, "utf8"))
          .replaceAll('"public".', `"${namespace}".`)
          .replaceAll("public.", `${namespace}.`);
        await client.unsafe(source);
      }
      db = drizzle(client, { schema }) as AppDb;
      fixture.db = db;
      billing = createBillingConsumerRuntime({});
      await db.transaction((tx) => installPilotPolicyInTransaction(tx));
      process.env.APP_ORIGIN = origin;
      const storage = fixtureStorage();
      const probe = {
        async inspect() {
          return {
            kind: "image" as const,
            mime: "image/png" as const,
            width: 2,
            height: 2,
          };
        },
      };
      handlers = createMediaHandlers({
        logError(error) {
          throw error;
        },
        identity: sharedCreativeIdentity,
        quotaForRequest: (request) =>
          createRequestMediaQuota({
            request,
            identity: sharedCreativeIdentity,
            billing,
          }),
        media: { storage, probe },
        mediaRepository: createPostgresMediaUploadRepository,
        setRepository: () => {
          throw new Error("unused");
        },
        personaRepository: () => {
          throw new Error("unused");
        },
      });
    }, 60000);

    afterAll(async () => {
      if (client) {
        await client.unsafe(`DROP SCHEMA ${namespace} CASCADE`);
        await client.end();
      }
      fixture.db = undefined;
      if (oldOrigin === undefined) delete process.env.APP_ORIGIN;
      else process.env.APP_ORIGIN = oldOrigin;
    });

    function fixtureStorage(): PrivateObjectStoragePort {
      const unused = async (): Promise<never> => {
        throw new Error("Unused deterministic storage operation.");
      };
      const token = "native-brand-media-upload-token";
      return {
        issueRead: unused,
        putImmutable: unused,
        immutableKey() {
          throw new Error("unused");
        },
        readImmutable: unused,
        readRange: unused,
        readRangeImmutable: unused,
        recoverMultipart: unused,
        async remove() {
          return {};
        },
        uploadKey: ({ workspaceId, uploadId }) =>
          `creative/private/${workspaceId}/uploads/${uploadId}`,
        async begin({ workspaceId, uploadId }) {
          return {
            objectKey: `creative/private/${workspaceId}/uploads/${uploadId}`,
            multipartUploadId: "fixture-multipart",
            partSize: 8388608,
            expectedParts: 1,
            parts: [
              {
                partNumber: 1,
                url: "https://storage.test.invalid/part",
                headers: {},
              },
            ],
            storageOrigin: "https://storage.test.invalid",
            uploadToken: token,
            uploadTokenHash: createHash("sha256").update(token).digest("hex"),
          };
        },
        async sealAndReadForVerification() {
          return {
            bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]),
            objectVersion: "fixture-object-version",
          };
        },
      };
    }

    function request(
      workspaceId: string,
      path: string,
      body?: unknown,
      extra: Record<string, string> = {},
    ) {
      return new Request(
        `${origin}/api/workspaces/${workspaceId}/creative/${path}`,
        {
          method: body === undefined ? "GET" : "POST",
          headers: {
            origin,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            ...extra,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
      );
    }

    async function makeWorkspace(name: string) {
      const actorId = randomUUID();
      const workspaceId = randomUUID();
      fixture.clerkId = `native-${randomUUID()}`;
      await client`INSERT INTO users(id,email,clerk_user_id) VALUES(${actorId},${`${actorId}@fixture.invalid`},${fixture.clerkId})`;
      await client.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},${name},${actorId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${actorId})`;
      });
      const actor = await requireActor();
      const enrolled = await enrollWorkspaceOwnerInFreePilot(
        actor,
        workspaceId,
        randomUUID(),
      );
      expect(enrolled.meters["storage.bytes"].limit).toBe("1073741824");
      return {
        workspaceId,
        actorId,
        clerkId: fixture.clerkId,
        request: (
          path: string,
          body?: unknown,
          headers?: Record<string, string>,
        ) => request(workspaceId, path, body, headers),
      };
    }

    async function uploadReady(
      scope: Awaited<ReturnType<typeof makeWorkspace>>,
      context: "library" | "product_image" = "library",
    ) {
      fixture.clerkId = scope.clerkId;
      const begin = await handlers.uploads.POST(
        scope.request(
          "uploads",
          { context, declaredBytes: 10 },
          { "Idempotency-Key": randomUUID() },
        ),
      );
      expect(begin.status, JSON.stringify(await begin.clone().json())).toBe(
        201,
      );
      const session = (await begin.json()).data;
      const finalize = await handlers.finalize.POST(
        scope.request(`media/${session.uploadId}/finalize`, {
          uploadToken: session.uploadToken,
          parts: [{ partNumber: 1, etag: "fixture-etag-0123456789" }],
        }),
        { params: Promise.resolve({ mediaId: session.uploadId }) },
      );
      expect(finalize.status).toBe(200);
      return session.uploadId as string;
    }

    async function quotaSnapshot(workspaceId: string) {
      return {
        usage:
          await client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='storage.bytes'`,
        effects:
          await client`SELECT count(*)::int AS count FROM billing_pilot_storage_effects WHERE workspace_id=${workspaceId} AND meter='storage.bytes'`,
      };
    }

    function reviewedBrandHandlers() {
      const sql = createAppCreativeSql();
      const capability = () => serviceCapabilityForCli("creative.jobs.run");
      const terminal = createGenerationTerminalRuntime({
        database: db,
        capability,
        billingOptions: {},
      });
      const billing = createGenerationBillingAdapter(terminal.billing);
      const materializer = createBrandReferenceImageMaterializer({
        sql,
        storage: fixtureStorage(),
        probe: {
          async inspect() {
            throw Error("No bytes should be decoded before worker dispatch.");
          },
        },
      });
      const materialize = vi.fn(async () => {
        throw Error("No dispatch in this fixture.");
      });
      const service = createGenerationService({
        repository: createPostgresGenerationRepository(sql),
        access: createPostgresGenerationAccess(sql),
        capabilities: {
          resolve: async ({ model }) => ({
            enabled: model === OPENAI_BRAND_IMAGE_MODEL_KEY,
            version: OPENAI_BRAND_IMAGE_MODEL_VERSION,
          }),
        },
        billing,
        fundingQuotes: createGenerationFundingQuotePort(billing),
        pilotActions: terminal.pilotActions,
        outputAdmission: terminal.admission,
        referenceImages: { canPrepare: materializer.canPrepare, materialize },
      });
      return {
        ...createGenerationHandlers({
          identity: sharedCreativeIdentity,
          service,
          logError(error) {
            throw error;
          },
        }),
        materialize,
      };
    }

    async function attachImage(
      scope: Awaited<ReturnType<typeof makeWorkspace>>,
      revision: number,
    ) {
      const assetId = await uploadReady(scope);
      const [row] =
        await client`SELECT version::text AS version FROM creative_media WHERE workspace_id=${scope.workspaceId} AND id=${assetId}`;
      const { POST } = await import(
        "@/app/api/brand/[workspaceId]/media/route"
      );
      const response = await POST(
        new Request(`${origin}/api/brand/${scope.workspaceId}/media`, {
          method: "POST",
          headers: {
            origin,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "Idempotency-Key": randomUUID(),
          },
          body: JSON.stringify({
            expectedRevision: revision,
            usage: "general_photo",
            assets: [{ assetId, expectedAssetVersion: row.version }],
          }),
        }),
        { params: Promise.resolve({ workspaceId: scope.workspaceId }) },
      );
      expect(
        response.status,
        JSON.stringify(await response.clone().json()),
      ).toBe(200);
      expect((await response.json()).data).toMatchObject({
        revision: revision + 1,
        replayed: false,
      });
      return { assetId, version: row.version };
    }

    async function generationCounts(workspaceId: string) {
      const [counts] = await client`SELECT
        (SELECT count(*)::int FROM creative_brand_preparations WHERE workspace_id=${workspaceId}) AS preparations,
        (SELECT count(*)::int FROM creative_quotes WHERE workspace_id=${workspaceId}) AS quotes,
        (SELECT count(*)::int FROM creative_jobs WHERE workspace_id=${workspaceId}) AS jobs,
        (SELECT count(*)::int FROM creative_outbox WHERE workspace_id=${workspaceId} AND job_id IS NOT NULL) AS queued,
        used::text, held::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='creative.static'`;
      return counts;
    }

    async function saveStudioDraft(
      scope: Awaited<ReturnType<typeof makeWorkspace>>,
      input: Record<string, unknown>,
    ) {
      const parent = await createCreative(
        scope.request("creatives", {
          title: "Illustrate the reviewed product",
          formatKey: "ai",
          modeKey: "ai:image",
          origin: { source: "studio" },
        }),
      );
      expect(parent.status, JSON.stringify(await parent.clone().json())).toBe(
        201,
      );
      const creativeId = (await parent.json()).data.creative.id;
      const child = await saveVariant(
        scope.request(`creatives/${creativeId}/variants`, { input }),
        { params: Promise.resolve({ creativeId }) },
      );
      expect(child.status, JSON.stringify(await child.clone().json())).toBe(
        201,
      );
      return { creativeId, variantId: (await child.json()).data.variant.id };
    }

    it.each(["direct input", "saved Studio draft"])(
      "binds a reviewed Brand image to one Pilot quote and one explicitly approved job across scoped retries with %s",
      async (source) => {
        vi.stubEnv("DATABASE_URL", nativeUrl);
        vi.stubEnv("INTERNAL_JOB_TOKEN", randomUUID());
        vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
        try {
          const owner = await makeWorkspace("Reviewed image workspace");
          const other = await makeWorkspace("Different workspace");
          const { workspaceId } = owner;
          const image = await attachImage(owner, 0);
          const api = reviewedBrandHandlers();
          const review = () =>
            api.GETBrandReference(
              owner.request(
                "brand-reference?model=" +
                  encodeURIComponent(OPENAI_BRAND_IMAGE_MODEL_KEY),
              ),
            );
          const before = await quotaSnapshot(workspaceId);
          const empty = {
            preparations: 0,
            quotes: 0,
            jobs: 0,
            queued: 0,
            used: "0",
            held: "0",
          };
          const input = {
            formatKey: "ai",
            modeKey: "ai:image",
            prompt: "Illustrate the reviewed product.",
            options:
              source === "saved Studio draft" ? {} : { aspectRatio: "1:1" },
            media: [],
            sets: [],
          };
          const draft =
            source === "saved Studio draft"
              ? await saveStudioDraft(owner, input)
              : null;
          expect(await generationCounts(workspaceId)).toEqual(empty);
          const response = await review();
          expect(
            response.status,
            JSON.stringify(await response.clone().json()),
          ).toBe(200);
          expect(response.headers.get("cache-control")).toContain("no-store");
          const data = (await response.json()).data;
          expect(data).toMatchObject({
            eligible: true,
            brandRef: {
              id: workspaceId,
              version: "1",
              contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
            },
            image: { ...image, measuredBytes: 10, mimeType: "image/png" },
          });
          expect(JSON.stringify(data)).not.toMatch(
            /storageVersion|objectKey|actorId|clerk|uploadToken|storage\.test|data:image/,
          );
          expect(await generationCounts(workspaceId)).toEqual(empty);
          const body = {
            operation: "image",
            ...input,
            ...draft,
            model: data.model,
            inspiration: [],
            brandRef: data.brandRef,
          };
          const key = randomUUID();
          const quote = (payload: unknown = body, identity = key) =>
            api.POSTQuote(
              owner.request("quotes", payload, { "Idempotency-Key": identity }),
            );
          fixture.clerkId = other.clerkId;
          expect([403, 404]).toContain((await review()).status);
          expect([403, 404]).toContain((await quote()).status);
          fixture.clerkId = owner.clerkId;
          const changed = {
            ...body,
            brandRef: { ...data.brandRef, contentHash: "0".repeat(64) },
          };
          expect((await quote(changed, randomUUID())).status).toBe(409);
          expect(await generationCounts(workspaceId)).toEqual(empty);
          expect(await quotaSnapshot(workspaceId)).toEqual(before);
          const issued = await quote();
          expect(
            issued.status,
            JSON.stringify(await issued.clone().json()),
          ).toBe(201);
          const saved = (await issued.json()).data;
          expect(saved).toMatchObject({
            price: { kind: "included", action: "creative.static", units: "1" },
            inputHash: expect.stringMatching(/^[a-f0-9]{64}$/),
          });
          const unapproved = { ...empty, preparations: 1, quotes: 1 };
          expect(await generationCounts(workspaceId)).toEqual(unapproved);
          expect(
            (await quote({ ...body, prompt: "Changed input" })).status,
          ).toBe(409);
          const approvalKey = randomUUID();
          const approve = (approved = true) =>
            api.POSTJob(
              owner.request(
                "jobs",
                { quoteId: saved.quoteId, approved },
                { "Idempotency-Key": approvalKey },
              ),
            );
          expect((await approve(false)).status).toBe(400);
          expect(await generationCounts(workspaceId)).toEqual(unapproved);
          expect(await quotaSnapshot(workspaceId)).toEqual(before);
          const started = await approve();
          expect(
            started.status,
            JSON.stringify(await started.clone().json()),
          ).toBe(202);
          const job = (await started.json()).data;
          expect(job).toMatchObject({
            state: "queued",
            jobId: expect.any(String),
          });
          const after = await generationCounts(workspaceId);
          expect(after).toEqual({
            ...unapproved,
            jobs: 1,
            queued: 1,
            held: "1",
          });
          const [jobRow] =
            await client`SELECT input_snapshot->'references'->'brand' AS brand, pilot_action_operation_id IS NOT NULL AS admitted
          FROM creative_jobs WHERE workspace_id=${workspaceId} AND id=${job.jobId}`;
          expect(jobRow).toMatchObject({
            admitted: true,
            brand: {
              workspaceId,
              knowledgeRevision: 1,
              contentHash: data.brandRef.contentHash,
              media: { assets: [image] },
            },
          });
          expect(JSON.stringify(jobRow)).not.toMatch(
            /storageVersion|objectKey|uploadToken|data:image/,
          );
          if (draft) {
            const [savedInput] = await client`
            SELECT v.lifecycle, v.submitted_input = j.input_snapshot AS matches,
              j.input_snapshot->>'creativeId' = v.creative_id::text AS parent,
              j.input_snapshot->>'variantId' = v.id::text AS variant,
              j.input_snapshot->>'annotationRevisionId' = a.revision_id::text AS annotation
            FROM creative_variants v
            JOIN creative_annotation_heads a ON a.workspace_id = v.workspace_id AND a.variant_id = v.id
            JOIN creative_jobs j ON j.workspace_id = v.workspace_id AND j.id = ${job.jobId}
            WHERE v.workspace_id = ${workspaceId} AND v.id = ${draft.variantId} AND v.creative_id = ${draft.creativeId}`;
            expect(savedInput).toEqual({
              lifecycle: "queued",
              matches: true,
              parent: true,
              variant: true,
              annotation: true,
            });
            const secondQuote = await quote(body, randomUUID());
            expect(secondQuote.status).toBe(400);
            expect(await secondQuote.text()).toContain("Create a new variant");
            expect(await generationCounts(workspaceId)).toEqual(after);
          }
          await attachImage(owner, 1);
          const current = (await (await review()).json()).data;
          expect(current).toMatchObject({
            eligible: false,
            image: null,
            brandRef: { version: "2" },
          });
          expect((await quote(body, randomUUID())).status).toBe(409);
          const replay = await quote();
          expect(replay.status).toBe(201);
          expect((await replay.json()).data).toEqual(saved);
          const approvedAgain = await approve();
          expect(approvedAgain.status).toBe(202);
          expect((await approvedAgain.json()).data.jobId).toBe(job.jobId);
          fixture.clerkId = other.clerkId;
          expect([403, 404]).toContain((await quote()).status);
          expect([403, 404]).toContain((await approve()).status);
          expect(await generationCounts(workspaceId)).toEqual(after);
          expect(await generationCounts(other.workspaceId)).toEqual(empty);
          expect(api.materialize).not.toHaveBeenCalled();
        } finally {
          vi.unstubAllEnvs();
        }
      },
      60000,
    );

    it("lists scoped ready assets, attaches the exact existing version, reloads, previews, and denies scope loss without storage quota changes", async () => {
      const owner = await makeWorkspace("Native media owner");
      const other = await makeWorkspace("Native media other workspace");
      const memberId = randomUUID();
      const memberClerkId = `native-member-${randomUUID()}`;
      await client`INSERT INTO users(id,email,clerk_user_id) VALUES(${memberId},${`${memberId}@fixture.invalid`},${memberClerkId})`;
      await client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${owner.workspaceId},${memberId})`;

      const assetId = await uploadReady(owner);
      const foreignAssetId = await uploadReady(other);
      fixture.clerkId = owner.clerkId;
      const beforeAssociation = await quotaSnapshot(owner.workspaceId);
      const list = await handlers.mediaCollection.GET(
        owner.request("media?context=library&limit=1"),
      );
      expect(list.status, JSON.stringify(await list.clone().json())).toBe(200);
      const listed = (await list.json()).data;
      expect(listed.media).toHaveLength(1);
      expect(listed.media[0]).toMatchObject({
        id: assetId,
        context: "library",
        status: "ready",
      });
      const exactVersion = String(listed.media[0].version);
      expect(Number(exactVersion)).toBeGreaterThan(0);
      for (const privateField of [
        "objectKey",
        "storageVersion",
        "uploadToken",
        "filename",
        "signedUrl",
      ])
        expect(listed.media[0]).not.toHaveProperty(privateField);
      const wrongContext = await handlers.mediaCollection.GET(
        owner.request("media?context=demo_video"),
      );
      expect((await wrongContext.json()).data.media).toEqual([]);
      const foreignList = await handlers.mediaCollection.GET(
        owner.request("media?context=library&limit=100"),
      );
      expect(
        (await foreignList.json()).data.media.map(
          (item: { id: string }) => item.id,
        ),
      ).not.toContain(foreignAssetId);
      expect(await quotaSnapshot(owner.workspaceId)).toEqual(beforeAssociation);

      const { POST: attach } = await import(
        "@/app/api/brand/[workspaceId]/media/route"
      );
      const idempotencyKey = randomUUID();
      const attachRequest = (
        workspaceId: string,
        body: unknown,
        key = idempotencyKey,
      ) =>
        new Request(`${origin}/api/brand/${workspaceId}/media`, {
          method: "POST",
          headers: {
            origin,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "Idempotency-Key": key,
          },
          body: JSON.stringify(body),
        });
      fixture.clerkId = owner.clerkId;
      const payload = {
        expectedRevision: 0,
        usage: "general_photo",
        assets: [{ assetId, expectedAssetVersion: exactVersion }],
      };
      const attached = await attach(attachRequest(owner.workspaceId, payload), {
        params: Promise.resolve({ workspaceId: owner.workspaceId }),
      });
      expect(attached.status).toBe(200);
      const receipt = (await attached.json()).data;
      expect(receipt).toMatchObject({ replayed: false, revision: 1 });
      const persisted =
        await client`SELECT asset_id,asset_version,usage,workspace_id FROM brand_media_links WHERE workspace_id=${owner.workspaceId}`;
      expect(persisted).toEqual([
        {
          asset_id: assetId,
          asset_version: exactVersion,
          usage: "general_photo",
          workspace_id: owner.workspaceId,
        },
      ]);
      const afterAssociation = await quotaSnapshot(owner.workspaceId);
      expect(afterAssociation).toEqual(beforeAssociation);
      const replay = await attach(attachRequest(owner.workspaceId, payload), {
        params: Promise.resolve({ workspaceId: owner.workspaceId }),
      });
      expect(replay.status).toBe(200);
      expect((await replay.json()).data).toMatchObject({
        replayed: true,
        revision: 1,
      });
      expect(await quotaSnapshot(owner.workspaceId)).toEqual(beforeAssociation);
      expect(
        await client`SELECT count(*)::int AS count FROM brand_media_links WHERE workspace_id=${owner.workspaceId}`,
      ).toEqual([{ count: 1 }]);

      const { GET: listBrand } = await import(
        "@/app/api/brand/[workspaceId]/media/route"
      );
      const brandList = await listBrand(
        new Request(
          `${origin}/api/brand/${owner.workspaceId}/media?usage=general_photo`,
          { headers: { origin } },
        ),
        { params: Promise.resolve({ workspaceId: owner.workspaceId }) },
      );
      expect(brandList.status).toBe(200);
      const saved = (await brandList.json()).data.items[0];
      expect(saved).toMatchObject({
        assetId,
        assetVersion: exactVersion,
        usage: "general_photo",
      });
      expect(saved.previewUrl).toContain(`version=${exactVersion}`);
      expect(saved.previewUrl).not.toContain("storage.test.invalid");

      fixture.clerkId = memberClerkId;
      const { createCreativeReadyAssociationAdapter } = await import(
        "@/modules/brand/infrastructure/creative-ready-association-adapter"
      );
      const adapter = createCreativeReadyAssociationAdapter();
      const preview = await db.transaction((tx) =>
        adapter.privatePreview(tx, owner.workspaceId, assetId, exactVersion),
      );
      expect(preview).toContain(`version=${exactVersion}`);
      const staleVersion = String(Number(exactVersion) + 1);
      expect(
        await db.transaction((tx) =>
          adapter.privatePreview(tx, owner.workspaceId, assetId, staleVersion),
        ),
      ).toBeNull();
      await expect(
        db.transaction((tx) =>
          adapter.withReadyAssociation(
            tx,
            [
              {
                workspaceId: owner.workspaceId as never,
                assetId,
                usage: "general_photo",
                expectedVersion: staleVersion,
              },
            ],
            async () => true,
          ),
        ),
      ).rejects.toMatchObject({ code: "not_found", status: 404 });
      const memberList = await handlers.mediaCollection.GET(
        owner.request("media?context=library"),
      );
      expect(memberList.status).toBe(200);

      fixture.clerkId = owner.clerkId;
      const [foreignRow] = await client<{ version: string }[]>`
        SELECT version::text AS version FROM creative_media
        WHERE workspace_id=${other.workspaceId} AND id=${foreignAssetId}
      `;
      expect(foreignRow).toBeDefined();
      const foreignAttach = await attach(
        attachRequest(
          owner.workspaceId,
          {
            expectedRevision: 1,
            usage: "general_photo",
            assets: [
              {
                assetId: foreignAssetId,
                expectedAssetVersion: foreignRow.version,
              },
            ],
          },
          randomUUID(),
        ),
        { params: Promise.resolve({ workspaceId: owner.workspaceId }) },
      );
      expect(foreignAttach.status).toBe(404);
      expect(await quotaSnapshot(owner.workspaceId)).toEqual(beforeAssociation);
      const foreignPreview = await db.transaction((tx) =>
        adapter.privatePreview(
          tx,
          owner.workspaceId,
          foreignAssetId,
          foreignRow.version,
        ),
      );
      expect(foreignPreview).toBeNull();

      fixture.clerkId = memberClerkId;
      await client`DELETE FROM identity_memberships WHERE workspace_id=${owner.workspaceId} AND user_id=${memberId}`;
      const denied = await handlers.mediaCollection.GET(
        owner.request("media?context=library"),
      );
      expect([403, 404]).toContain(denied.status);
      const deniedBrand = await listBrand(
        new Request(`${origin}/api/brand/${owner.workspaceId}/media`, {
          headers: { origin },
        }),
        { params: Promise.resolve({ workspaceId: owner.workspaceId }) },
      );
      expect([403, 404]).toContain(deniedBrand.status);
    });
  },
);
