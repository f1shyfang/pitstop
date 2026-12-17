import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { requireActor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { installPilotPolicyInTransaction } from "@/modules/billing/application/pilot-service";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { enrollWorkspaceOwnerInFreePilot } from "@/modules/identity/infrastructure/pilot-enrollment";
import type { PrivateObjectStoragePort } from "../../application/media-service";
import { createMediaHandlers } from "../../presentation/media-handlers";
import { sharedCreativeIdentity } from "../shared-identity";
import { createBrandMediaBytes } from "./brand-media-bytes.test-fixture";
import { createPostgresMediaUploadRepository } from "./postgres-media-repository";
import { createRequestMediaQuota } from "./request-media-quota";

const fixture = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  clerkId: "",
  sessionId: "native-brand-media-session",
  bytes: undefined as ReturnType<typeof createBrandMediaBytes> | undefined,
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
    sessionId: fixture.sessionId,
  }),
}));

vi.mock("./r2-private-storage", () => ({
  createR2PrivateMediaStorageFromEnv: () => {
    if (!fixture.bytes) throw Error("Missing controlled storage");
    return fixture.bytes.storage;
  },
}));
vi.mock("./configured-media-probe", () => ({
  createConfiguredMediaProbe: () => {
    if (!fixture.bytes) throw Error("Missing controlled probe");
    return fixture.bytes.probe;
  },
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

    type Sample = "png" | "black" | "wav" | "higher";
    type Scope = Awaited<ReturnType<typeof makeWorkspace>>;
    type MediaLink = {
      id: string;
      usage: string;
      assetId: string;
      assetVersion: string;
      previewUrl: string;
    };

    async function data(pending: Response | Promise<Response>, status = 200) {
      const response = await pending;
      // Never put signed URLs, upload tokens or private snapshots in diagnostics.
      expect(response.status).toBe(status);
      return (await response.json()).data;
    }

    function digest(bytes: Uint8Array) {
      return createHash("sha256").update(bytes).digest("hex");
    }

    async function uploadBytes(
      scope: Scope,
      bytes: ReturnType<typeof createBrandMediaBytes>,
      kind: Sample,
    ) {
      const uploads = await import(
        "@/app/api/workspaces/[workspaceId]/creative/media/uploads/route"
      );
      const finalize = await import(
        "@/app/api/workspaces/[workspaceId]/creative/media/[mediaId]/finalize/route"
      );
      const image = kind === "png" || kind === "black";
      const context = image ? "library" : "pronunciation_audio";
      const body = bytes[kind];
      const session = await data(
        uploads.POST(
          scope.request(
            "media/uploads",
            { context, declaredBytes: body.byteLength },
            { "Idempotency-Key": randomUUID() },
          ),
        ),
        201,
      );
      const assetId: string = session.uploadId;
      const etag = bytes.put(session.parts[0].url, body);
      const complete = () =>
        finalize.POST(
          scope.request(`media/${assetId}/finalize`, {
            uploadToken: session.uploadToken,
            parts: [{ partNumber: 1, etag }],
          }),
          { params: Promise.resolve({ mediaId: assetId }) },
        );
      expect((await complete()).status).toBe(200);
      const quotaAfterUpload = await quotaSnapshot(scope.workspaceId);
      expect((await complete()).status).toBe(200);
      expect(await quotaSnapshot(scope.workspaceId)).toEqual(quotaAfterUpload);
      const [row] =
        await client`SELECT version::text,checksum_sha256,byte_size::int,context,status,mime,upload_state,quota_state
        FROM creative_media WHERE workspace_id=${scope.workspaceId} AND id=${assetId}`;
      expect(row).toMatchObject({
        version: expect.stringMatching(/^[1-9]\d*$/),
        checksum_sha256: digest(body),
        byte_size: body.byteLength,
        context,
        status: "ready",
        mime: image ? "image/png" : "audio/wav",
        upload_state: "complete",
        quota_state: "committed",
      });
      return { assetId, expectedAssetVersion: row.version as string };
    }

    async function readBytes(
      scope: Scope,
      link: MediaLink,
      bytes: ReturnType<typeof createBrandMediaBytes>,
      kind: Sample,
    ) {
      const preview = await import(
        "@/app/api/workspaces/[workspaceId]/creative/media/[mediaId]/preview/route"
      );
      const access = await import(
        "@/app/api/workspaces/[workspaceId]/creative/media/[mediaId]/access/route"
      );
      const ctx = { params: Promise.resolve({ mediaId: link.assetId }) };
      const path = `media/${link.assetId}/preview?version=${link.assetVersion}`;
      expect(
        link.previewUrl ===
          new URL(scope.request(path).url).pathname +
            `?version=${link.assetVersion}`,
      ).toBe(true);
      const response = await preview.GET(scope.request(path), ctx);
      expect(response.status).toBe(302);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("vary")).toBe("Cookie");
      const signed = response.headers.get("location") ?? "";
      expect(digest(bytes.read(signed))).toBe(digest(bytes[kind]));
      const granted = await data(
        access.GET(
          scope.request(
            `media/${link.assetId}/access?version=${link.assetVersion}`,
          ),
          ctx,
        ),
      );
      expect(granted.expiresInSeconds).toBe(120);
      expect(digest(bytes.read(granted.url))).toBe(digest(bytes[kind]));
      const stale = await preview.GET(
        scope.request(
          `media/${link.assetId}/preview?version=${Number(link.assetVersion) + 1}`,
        ),
        ctx,
      );
      expect(stale.status).toBe(400);
      expect(stale.headers.has("location")).toBe(false);
    }

    function command(
      path: string,
      method: string,
      body?: object,
      key = randomUUID(),
    ) {
      return new Request(`${origin}/api/${path}`, {
        method,
        headers: {
          origin,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          "idempotency-key": key,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    }

    async function captureBrand(
      workspaceId: string,
      expectedKnowledgeRevision: number,
    ) {
      const planning = await import("@/app/api/planning/[...segments]/route");
      const post = (path: string, body: object) =>
        planning.POST(
          command(`planning/${path}?workspaceId=${workspaceId}`, "POST", body),
        );
      const thread = await data(
        post("threads", { title: "Private Brand references" }),
      );
      const { request: saved } = await data(
        post(`threads/${thread.id}/messages`, {
          text: "Suggest a campaign",
          intent: "campaign",
          brandRef: { kind: "current", expectedKnowledgeRevision },
        }),
        202,
      );
      expect(saved.state).toBe("unavailable");
      const read = async () => {
        const [row] =
          await client`SELECT brand_snapshot AS snapshot,brand_snapshot_hash AS hash
          FROM planning_requests WHERE workspace_id=${workspaceId} AND id=${saved.id}`;
        expect(row.hash).toMatch(/^[0-9a-f]{64}$/);
        expect(row.snapshot).toMatchObject({
          schemaVersion: 2,
          workspaceId,
          knowledgeRevision: expectedKnowledgeRevision,
          contentHash: row.hash,
          media: { completeness: "complete" },
        });
        expect(
          /X-Amz-|cloudflarestorage|uploadToken|storageVersion|objectKey|previewUrl/i.test(
            JSON.stringify(row.snapshot),
          ),
        ).toBe(false);
        return row.snapshot;
      };
      return { snapshot: await read(), read };
    }

    it("keeps ordered photos and confirmed audio exact across sessions, removal, replay and Planning capture", async () => {
      const bytes = createBrandMediaBytes();
      fixture.bytes = bytes;
      vi.stubEnv(
        "DATABASE_URL",
        "postgresql://test@127.0.0.1:1/test_never_connect",
      );
      vi.stubEnv("PLANNING_RELAY_GATEWAY_URL", "");
      vi.stubEnv("PLANNING_RELAY_GATEWAY_TOKEN", "");
      vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", "false");
      try {
        const owner = await makeWorkspace("Brand bytes");
        const { workspaceId } = owner;
        const first = await uploadBytes(owner, bytes, "png");
        const second = await uploadBytes(owner, bytes, "black");
        const audio = await uploadBytes(owner, bytes, "wav");
        const replacement = await uploadBytes(owner, bytes, "higher");
        expect(
          new Set([first, second, audio, replacement].map((a) => a.assetId))
            .size,
        ).toBe(4);
        const quota = await quotaSnapshot(workspaceId);
        expect(quota.usage).toEqual([
          {
            used: String(
              bytes.png.length +
                bytes.black.length +
                bytes.wav.length +
                bytes.higher.length,
            ),
            held: "0",
          },
        ]);

        const media = await import("@/app/api/brand/[workspaceId]/media/route");
        const order = await import(
          "@/app/api/brand/[workspaceId]/media/order/route"
        );
        const links = await import(
          "@/app/api/brand/[workspaceId]/media/[linkId]/route"
        );
        const pronunciation = await import(
          "@/app/api/brand/[workspaceId]/pronunciation/route"
        );
        const context = { params: Promise.resolve({ workspaceId }) };
        const brand = (
          method: string,
          path: string,
          body?: object,
          key = randomUUID(),
        ) => command(`brand/${workspaceId}/${path}`, method, body, key);
        const list = (usage: string) =>
          media.GET(brand("GET", `media?usage=${usage}`), context);
        const items = async (usage: string): Promise<MediaLink[]> =>
          (await data(list(usage))).items;
        const photos = "general_photo";
        const ids = (entries: MediaLink[]) =>
          entries.map((link) => link.assetId);
        const text = "Kay dee";
        const attach = await data(
          media.POST(
            brand("POST", "media", {
              expectedRevision: 0,
              usage: photos,
              assets: [first, second],
            }),
            context,
          ),
        );
        expect(attach).toMatchObject({ replayed: false, revision: 1 });
        const initial = await items(photos);
        expect(ids(initial)).toEqual([first.assetId, second.assetId]);
        const reversed = initial.map((link) => link.id).reverse();
        expect(
          await data(
            order.PUT(
              brand("PUT", "media/order", {
                expectedRevision: 1,
                usage: photos,
                linkIds: reversed,
              }),
              context,
            ),
          ),
        ).toMatchObject({ revision: 2 });
        const record = (expectedRevision: number, next: typeof audio | null) =>
          pronunciation.PUT(
            brand("PUT", "pronunciation", {
              expectedRevision,
              text,
              audio: next,
            }),
            context,
          );
        expect((await data(record(2, audio))).committedRevision).toBe(3);
        const confirmKey = randomUUID();
        const confirm = () =>
          pronunciation.POST(
            brand(
              "POST",
              "pronunciation",
              { expectedRevision: 3, action: "confirm" },
              confirmKey,
            ),
            context,
          );
        expect((await data(confirm())).committedRevision).toBe(4);

        fixture.sessionId = "native-brand-second-session";
        const ordered = await items(photos);
        expect(ids(ordered)).toEqual([second.assetId, first.assetId]);
        const [voice] = await items("pronunciation");
        expect(voice).toMatchObject({
          assetId: audio.assetId,
          assetVersion: audio.expectedAssetVersion,
          availability: "ready",
        });
        await readBytes(owner, ordered[0], bytes, "black");
        await readBytes(owner, ordered[1], bytes, "png");
        await readBytes(owner, voice, bytes, "wav");
        const original = await captureBrand(workspaceId, 4);
        expect(original.snapshot.pronunciation).toMatchObject({
          confirmed: true,
          audio: {
            assetId: audio.assetId,
            version: audio.expectedAssetVersion,
            mimeType: "audio/wav",
          },
        });
        expect(
          ids(
            original.snapshot.media.assets.filter(
              (a: MediaLink) => a.usage === photos,
            ),
          ),
        ).toEqual([second.assetId, first.assetId]);

        const linkId = ordered[0].id;
        const selected = { params: Promise.resolve({ workspaceId, linkId }) };
        const move = await data(
          links.PATCH(
            brand("PATCH", `media/${linkId}`, {
              expectedRevision: 4,
              usage: "logo",
            }),
            selected,
          ),
        );
        expect(move.revision).toBe(5);
        expect(ids(await items("logo"))).toEqual([second.assetId]);
        const deleteKey = randomUUID();
        const detach = (expectedRevision: number) =>
          links.DELETE(
            brand("DELETE", `media/${linkId}`, { expectedRevision }, deleteKey),
            selected,
          );
        // Lose the first reply, change the profile and retry with the original command.
        expect((await detach(5)).status).toBe(200);
        expect((await data(record(6, replacement))).committedRevision).toBe(7);
        expect(await data(detach(5))).toMatchObject({
          revision: 6,
          replayed: true,
        });
        expect((await detach(7)).status).toBe(409);
        expect(await data(confirm())).toMatchObject({
          committedRevision: 4,
          replayed: true,
        });
        const changed = await captureBrand(workspaceId, 7);
        expect(changed.snapshot.contentHash).not.toBe(
          original.snapshot.contentHash,
        );
        expect(changed.snapshot.pronunciation).toMatchObject({
          confirmed: false,
          audio: { assetId: replacement.assetId },
        });
        expect(await items("logo")).toHaveLength(0);
        expect(ids(await items(photos))).toEqual([first.assetId]);
        const currentVoice = await items("pronunciation");
        expect(ids(currentVoice)).toEqual([replacement.assetId]);
        await readBytes(owner, currentVoice[0], bytes, "higher");
        expect((await data(record(7, null))).committedRevision).toBe(8);
        expect(await items("pronunciation")).toHaveLength(0);
        const cleared = await captureBrand(workspaceId, 8);
        expect(cleared.snapshot.pronunciation).toMatchObject({
          confirmed: false,
          audio: null,
        });
        expect(ids(cleared.snapshot.media.assets)).toEqual([first.assetId]);
        expect(await original.read()).toEqual(original.snapshot);
        expect(await changed.read()).toEqual(changed.snapshot);

        // Detaching a Brand link doesn't delete the underlying library asset.
        const member = await makeWorkspace("Unrelated workspace");
        const preview = await import(
          "@/app/api/workspaces/[workspaceId]/creative/media/[mediaId]/preview/route"
        );
        const access = await import(
          "@/app/api/workspaces/[workspaceId]/creative/media/[mediaId]/access/route"
        );
        const deny = async () => {
          for (const link of [...ordered, voice, currentVoice[0]]) {
            const ctx = { params: Promise.resolve({ mediaId: link.assetId }) };
            const denied = await preview.GET(
              new Request(new URL(link.previewUrl, origin), {
                headers: { origin },
              }),
              ctx,
            );
            expect([403, 404]).toContain(denied.status);
            expect(denied.headers.has("location")).toBe(false);
            const unavailable = await access.GET(
              owner.request(
                `media/${link.assetId}/access?version=${link.assetVersion}`,
              ),
              ctx,
            );
            expect([403, 404]).toContain(unavailable.status);
            expect((await unavailable.text()).includes("X-Amz-")).toBe(false);
          }
          expect([403, 404]).toContain((await list(photos)).status);
          expect([403, 404]).toContain((await detach(5)).status);
        };
        await deny();
        await client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${member.actorId})`;
        await readBytes(owner, voice, bytes, "wav");
        await readBytes(owner, currentVoice[0], bytes, "higher");
        await readBytes(owner, ordered[0], bytes, "black");
        await readBytes(owner, ordered[1], bytes, "png");
        expect(ids(await items(photos))).toEqual([first.assetId]);
        await client`DELETE FROM identity_memberships WHERE workspace_id=${workspaceId} AND user_id=${member.actorId}`;
        await deny();
        expect(await quotaSnapshot(workspaceId)).toEqual(quota);
      } finally {
        fixture.sessionId = "native-brand-media-session";
        fixture.bytes = undefined;
        vi.unstubAllEnvs();
      }
    }, 60000);
  },
);
