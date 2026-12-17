import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  GET as getCustomAttachment,
  POST as postCustomAttachment,
} from "@/app/api/creative/creatives/[creativeId]/variants/[variantId]/custom-attachment/route";
import { PATCH as changeWritingLanguage } from "@/app/api/identity/workspaces/[workspaceId]/preferences/route";
import { DELETE as archiveCreative } from "@/app/api/workspaces/[workspaceId]/creative/creatives/[creativeId]/route";
import {
  GET as readSavedVariants,
  POST as saveVariant,
} from "@/app/api/workspaces/[workspaceId]/creative/creatives/[creativeId]/variants/route";
import { POST as createCreative } from "@/app/api/workspaces/[workspaceId]/creative/creatives/route";
import { GET as readSavedMedia } from "@/app/api/workspaces/[workspaceId]/creative/media/[mediaId]/route";
import { POST as reviewPersona } from "@/app/api/workspaces/[workspaceId]/creative/personas/[personaId]/base-review/route";
import {
  DELETE as archivePersona,
  PATCH as editPersona,
  GET as getPersona,
} from "@/app/api/workspaces/[workspaceId]/creative/personas/[personaId]/route";
import {
  POST as createPersona,
  GET as listPersonas,
} from "@/app/api/workspaces/[workspaceId]/creative/personas/route";
import {
  DELETE as archiveSet,
  PATCH as editSet,
  GET as getSet,
} from "@/app/api/workspaces/[workspaceId]/creative/sets/[setId]/route";
import {
  POST as createSet,
  GET as listSets,
} from "@/app/api/workspaces/[workspaceId]/creative/sets/route";
import { appendAuditReturningId } from "@/lib/audit";
import { requireActor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { getPilotStorageComposition } from "@/lib/pilot-storage-composition";
import { installPilotPolicyInTransaction } from "@/modules/billing/application/pilot-service";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { enrollWorkspaceOwnerInFreePilot } from "@/modules/identity/infrastructure/pilot-enrollment";
import { createCreativeService } from "../../application/creative-service";
import { createMediaRecoveryRunner } from "../../application/media-recovery";
import type {
  MediaInspection,
  PrivateObjectStoragePort,
} from "../../application/media-service";
import {
  createCreativeCollectionHandlers,
  createCreativeVariantHandler,
} from "../../presentation/creative-handlers";
import { createMediaHandlers } from "../../presentation/media-handlers";
import { createPostgresCreativeRepository } from "../postgres-creative-repository";
import { sharedCreativeIdentity } from "../shared-identity";
import { createAppMediaRecoverySql } from "./app-media-recovery-sql";
import { createCreativeMediaQuotaTerminalReconciler } from "./media-storage-quota-facade";
import { createPostgresMediaRecoveryRepository } from "./postgres-media-recovery-repository";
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
    sessionId: "native-pilot-session",
  }),
}));
const nativeUrl = process.env.PILOT_CREATIVE_TEST_DATABASE_URL;

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

describe.skipIf(!nativeUrl)(
  "native pilot Creative default binding and real Identity",
  () => {
    const namespace = `creative_pilot_${randomUUID().replaceAll("-", "")}`;
    const requestApplicationName = `${namespace}_request`;
    let client: ReturnType<typeof postgres>;
    let db: AppDb;
    const oldEnv = {
      database: process.env.DATABASE_URL,
      origin: process.env.APP_ORIGIN,
      token: process.env.INTERNAL_JOB_TOKEN,
      scopes: process.env.INTERNAL_JOB_SCOPES,
    };
    let billing: ReturnType<typeof createBillingConsumerRuntime>;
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
          application_name: requestApplicationName,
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
        try {
          await client.unsafe(source);
        } catch (error) {
          const detail = error as {
            position?: string;
            message?: string;
            where?: string;
          };
          const offset = Number(detail.position);
          throw new Error(
            `${entry.tag} ${detail.message} ${detail.where ?? ""} ${source.slice(Math.max(0, offset - 160), offset + 160)}`,
            { cause: error },
          );
        }
      }
      db = drizzle(client, { schema });
      fixture.db = db;
      process.env.DATABASE_URL = nativeUrl;
      billing = createBillingConsumerRuntime({});
      process.env.APP_ORIGIN = "https://pilot.test.invalid";
      process.env.INTERNAL_JOB_TOKEN =
        "native-creative-pilot-service-token-0123456789";
      process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
      await db.transaction((tx) => installPilotPolicyInTransaction(tx));
    }, 60000);
    afterAll(async () => {
      if (client) {
        await client.unsafe(`DROP SCHEMA ${namespace} CASCADE`);
        await client.end();
      }
      fixture.db = undefined;
      for (const [key, value] of Object.entries({
        DATABASE_URL: oldEnv.database,
        APP_ORIGIN: oldEnv.origin,
        INTERNAL_JOB_TOKEN: oldEnv.token,
        INTERNAL_JOB_SCOPES: oldEnv.scopes,
      })) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    async function workspace(enroll = true) {
      const actorId = randomUUID(),
        id = randomUUID();
      fixture.clerkId = `native-${randomUUID()}`;
      await client`INSERT INTO users(id,email,clerk_user_id) VALUES(${actorId},${`${actorId}@fixture.invalid`},${fixture.clerkId})`;
      await client.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${id},'Pilot fixture',${actorId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${id},${actorId})`;
      });
      const actor = await requireActor();
      if (enroll) {
        const result = await enrollWorkspaceOwnerInFreePilot(
          actor,
          id,
          randomUUID(),
        );
        expect(result.meters["storage.bytes"].limit).toBe("1073741824");
      }
      const request = (
        path: string,
        body?: unknown,
        extraHeaders: Record<string, string> = {},
      ) =>
        new Request(
          `https://pilot.test.invalid/api/workspaces/${id}/creative/${path}`,
          {
            method: body === undefined ? "GET" : "POST",
            headers: {
              origin: "https://pilot.test.invalid",
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
              ...extraHeaders,
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          },
        );
      const quota = createRequestMediaQuota({
        request: request("uploads"),
        identity: sharedCreativeIdentity,
        billing,
      });
      return { id, actor, actorId, quota, request };
    }
    async function intent(
      scope: Awaited<ReturnType<typeof workspace>>,
      bytes = 10,
    ) {
      const id = randomUUID();
      await client`INSERT INTO creative_media(id,workspace_id,created_by,object_key,context,declared_bytes,expires_at) VALUES(${id},${scope.id},${scope.actorId},${`creative/private/${scope.id}/uploads/${id}`},'library',${bytes},clock_timestamp()-interval '1 second')`;
      const held = await scope.quota.reserve({
        workspaceId: scope.id,
        actorId: scope.actorId,
        reservationKey: `creative:upload:${id}`,
        bytes,
      });
      return { id, reservationId: held.id };
    }
    function storage(receipt?: string): PrivateObjectStoragePort {
      const unused = async (): Promise<never> => {
        throw new Error("Unused deterministic storage fixture operation.");
      };
      const token = "native-pilot-upload-token";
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
          return { providerRequestId: receipt };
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
    function recovery() {
      const access = createAppMediaRecoverySql({
        database: db,
        authorizeCapability: () => serviceCapabilityForCli("creative.jobs.run"),
      });
      const sql = {
        unsafe: <T extends Record<string, unknown>>(
          query: string,
          values: readonly unknown[] = [],
        ) => client.unsafe<T[]>(query, values as never),
        begin: <T>(
          run: (tx: {
            unsafe: <R extends Record<string, unknown>>(
              query: string,
              values?: readonly unknown[],
            ) => Promise<R[]>;
          }) => Promise<T>,
        ) =>
          client.begin(async (tx) =>
            run({
              unsafe: <R extends Record<string, unknown>>(
                query: string,
                values: readonly unknown[] = [],
              ) => tx.unsafe<R[]>(query, values as never),
            }),
          ) as Promise<T>,
      };
      const repository = createPostgresMediaRecoveryRepository(
        sql,
        access,
        createCreativeMediaQuotaTerminalReconciler(billing),
        billing,
      );
      return repository;
    }
    async function uploadImage(scope: Awaited<ReturnType<typeof workspace>>) {
      const handlers = createMediaHandlers({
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
        media: { storage: storage(), probe },
        mediaRepository: createPostgresMediaUploadRepository,
        setRepository: () => {
          throw new Error("unused");
        },
        personaRepository: () => {
          throw new Error("unused");
        },
      });
      const idempotencyKey = randomUUID();
      const begin = await handlers.uploads.POST(
        scope.request(
          "uploads",
          {
            context: "product_image",
            declaredBytes: 10,
          },
          { "Idempotency-Key": idempotencyKey },
        ),
      );
      expect(begin.status).toBe(201);
      const session = (await begin.json()).data;
      const finalize = await handlers.finalize.POST(
        scope.request(`media/${session.uploadId}/finalize`, {
          uploadToken: session.uploadToken,
          parts: [{ partNumber: 1, etag: "fixture-etag-0123456789" }],
        }),
        { params: Promise.resolve({ mediaId: session.uploadId }) },
      );
      expect(finalize.status).toBe(200);
      const { media } = (await finalize.json()).data;
      expect(media.id).toBe(session.uploadId);
      return { mediaId: String(media.id), mediaVersion: Number(media.version) };
    }
    it("persists static Wall of Text intent and one immutable child without execution or capacity changes", async () => {
      const scope = await workspace();
      const usage = () =>
        client`SELECT meter,used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} ORDER BY meter`;
      const prior = await usage();
      const create = await createCreative(
        scope.request("creatives", {
          title: "Static text",
          formatKey: "wall-of-text",
          modeKey: "image",
        }),
      );
      expect(create.status).toBe(201);
      const { creative } = (await create.json()).data;
      const path = `creatives/${creative.id}/variants`;
      const context = { params: Promise.resolve({ creativeId: creative.id }) };
      const post = (value: unknown) =>
        saveVariant(
          scope.request(path, value, {
            "content-length": String(Buffer.byteLength(JSON.stringify(value))),
          }),
          context,
        );
      const read = () => readSavedVariants(scope.request(path), context);
      const original = {
        formatKey: "wall-of-text",
        modeKey: "image",
        media: [],
        sets: [],
        staticTextComposition: { version: 1, text: "" },
      };
      const initial = await post({ input: original, language: "en" });
      expect(initial.status).toBe(201);
      const parent = (await initial.json()).data.variant;
      const text = "  一\r\n\t" + "字".repeat(9992) + "  ";
      expect(text.length).toBe(10000);
      const composition = { version: 1, text, textStyle: "white_box" };
      const input = { ...original, staticTextComposition: composition };
      const child = {
        creationId: randomUUID(),
        parentVariantId: parent.id,
        language: "fr",
        input,
      };
      expect(Buffer.byteLength(JSON.stringify(child))).toBeGreaterThan(16384);
      const responses = await Promise.all([post(child), post(child)]);
      expect(responses.map((result) => result.status).sort()).toEqual([
        200, 201,
      ]);
      for (const result of responses) {
        const item = (await result.json()).data.variant;
        expect(item).toMatchObject({
          id: child.creationId,
          input,
          writingLanguage: { language: "fr", source: "override" },
        });
        expect(item.inputHash).not.toBe(parent.inputHash);
      }
      for (const patch of [{ text: "changed" }, { textStyle: "yellow_pop" }]) {
        expect(
          (
            await post({
              ...child,
              input: {
                ...input,
                staticTextComposition: { ...composition, ...patch },
              },
            })
          ).status,
        ).toBe(409);
      }
      for (const invalid of [
        { input, script: "" },
        { input: { ...input, prompt: "unexpected" } },
        {
          input: {
            ...input,
            staticTextComposition: { ...composition, text: text + "!" },
          },
        },
        {
          input: {
            ...input,
            staticTextComposition: { ...composition, textStyle: "automatic" },
          },
        },
      ]) {
        expect((await post(invalid)).status).toBe(400);
      }
      const page = await read();
      expect(page.status).toBe(200);
      const { variants } = (await page.json()).data;
      expect(variants).toHaveLength(2);
      expect(
        variants.find((item: { id: string }) => item.id === parent.id).input,
      ).toEqual(original);
      expect(
        variants.find((item: { id: string }) => item.id === child.creationId)
          .input,
      ).toEqual(input);
      expect(await usage()).toEqual(prior);
      const [counts] = await client`SELECT
        (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${scope.id} AND action='creative.variant.created') AS audits,
        (SELECT count(*)::int FROM creative_annotation_revisions WHERE workspace_id=${scope.id}) AS annotations,
        (SELECT count(*)::int FROM creative_scripts WHERE workspace_id=${scope.id}) AS scripts,
        (SELECT count(*)::int FROM creative_media WHERE workspace_id=${scope.id}) AS media,
        (SELECT count(*)::int FROM creative_quotes WHERE workspace_id=${scope.id}) AS quotes,
        (SELECT count(*)::int FROM creative_jobs WHERE workspace_id=${scope.id}) AS jobs`;
      expect(counts).toEqual({
        audits: 2,
        annotations: 2,
        scripts: 0,
        media: 0,
        quotes: 0,
        jobs: 0,
      });
      const outsider = await workspace(false);
      expect((await read()).status).toBe(404);
      expect((await post(child)).status).toBe(404);
      await client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${scope.id},${outsider.actorId})`;
      expect((await post(child)).status).toBe(409);
      await client`DELETE FROM identity_memberships WHERE workspace_id=${scope.id} AND user_id=${outsider.actorId}`;
      expect((await read()).status).toBe(404);
    }, 30000);
    it("binds ordered slide text to the original uploaded images through save, change and replay", async () => {
      const scope = await workspace();
      const a = await uploadImage(scope),
        b = await uploadImage(scope),
        c = await uploadImage(scope);
      const ref = (media: typeof a) => ({
        assetId: media.mediaId,
        version: media.mediaVersion,
      });
      const setResponse = await createSet(
        scope.request("sets", {
          name: "Source pair",
          mediaType: "image",
          members: [
            { ...a, position: 0 },
            { ...b, position: 1 },
          ],
        }),
      );
      expect(setResponse.status).toBe(201);
      const { set } = (await setResponse.json()).data;
      const created = await createCreative(
        scope.request("creatives", {
          title: "Image sequence",
          formatKey: "slideshow",
          modeKey: "slideshow",
        }),
      );
      expect(created.status).toBe(201);
      const { creative } = (await created.json()).data;
      const path = `creatives/${creative.id}/variants`;
      const context = { params: Promise.resolve({ creativeId: creative.id }) };
      const save = (body: unknown) =>
        saveVariant(
          scope.request(path, body, {
            "content-length": String(Buffer.byteLength(JSON.stringify(body))),
          }),
          context,
        );
      const list = () => readSavedVariants(scope.request(path), context);
      const slides = [
        {
          media: ref(b),
          text: "Second image first.\r\nLine two" + "紙".repeat(4800),
        },
        { media: ref(c), text: "\t受け取る  📝 " + "花".repeat(1500) },
        { media: ref(a), text: "" },
      ];
      const input = {
        formatKey: "slideshow",
        modeKey: "slideshow",
        media: [ref(c)],
        sets: [
          { setId: set.id, version: set.version, members: [ref(a), ref(b)] },
        ],
        slideComposition: { version: 1, slides },
      };
      const usage = () =>
        client`SELECT meter,used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} ORDER BY meter`;
      const prior = await usage();
      expect(Buffer.byteLength(JSON.stringify(input))).toBeGreaterThan(16_384);
      const initial = await save({ input, language: "en" });
      expect(initial.status).toBe(201);
      const parent = (await initial.json()).data.variant;
      const creationId = randomUUID();
      const revised = [
        slides[2],
        { ...slides[1], text: "Revised only on the child" + "時".repeat(1500) },
        slides[0],
      ];
      const childInput = {
        ...input,
        slideComposition: { version: 1, slides: revised },
      };
      const child = {
        creationId,
        parentVariantId: parent.id,
        language: "en",
        input: childInput,
      };
      const responses = await Promise.all([save(child), save(child)]);
      expect(responses.map((r) => r.status).sort()).toEqual([200, 201]);
      for (const response of responses) {
        const saved = (await response.json()).data.variant;
        expect(saved.id).toBe(creationId);
        expect(saved.inputHash).not.toBe(parent.inputHash);
      }
      const variants = async () => {
        const page = await list();
        expect(page.status).toBe(200);
        const items = (await page.json()).data.variants;
        expect(items).toHaveLength(2);
        const current = (id: string) =>
          items.find((row: { id: string }) => row.id === id);
        expect(current(parent.id).input).toEqual(input);
        expect(current(creationId).input).toEqual(childInput);
        return items;
      };
      const original = await variants();
      for (const different of [
        slides,
        [...revised].reverse(),
        revised.map((card, i) =>
          i === 1 ? { ...card, text: "Altered" } : card,
        ),
      ]) {
        expect(
          (
            await save({
              ...child,
              input: {
                ...childInput,
                slideComposition: { version: 1, slides: different },
              },
            })
          ).status,
        ).toBe(409);
      }
      for (const invalid of [
        [slides[0], slides[0], slides[1]],
        slides.slice(1),
        [...slides, { media: ref(a), text: "Extra" }],
      ]) {
        expect(
          (
            await save({
              input: {
                ...input,
                slideComposition: { version: 1, slides: invalid },
              },
            })
          ).status,
        ).toBe(400);
      }
      const changed = await editSet(
        new Request(
          scope.request(`sets/${set.id}`, {
            expectedVersion: set.version,
            members: [
              { ...b, position: 0 },
              { ...a, position: 1 },
            ],
          }),
          { method: "PATCH" },
        ),
        { params: Promise.resolve({ setId: set.id }) },
      );
      expect(changed.status).toBe(200);
      expect((await save({ ...child, creationId: randomUUID() })).status).toBe(
        409,
      );
      expect((await save(child)).status).toBe(200);
      expect(await variants()).toEqual(original);
      expect(await usage()).toEqual(prior);
      const [counts] = await client`SELECT
       (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${scope.id} AND action='creative.variant.created') AS audits,
       (SELECT count(*)::int FROM creative_annotation_revisions WHERE workspace_id=${scope.id}) AS annotations,
       (SELECT count(*)::int FROM creative_quotes WHERE workspace_id=${scope.id}) AS quotes,
       (SELECT count(*)::int FROM creative_jobs WHERE workspace_id=${scope.id}) AS jobs`;
      expect(counts).toEqual({ audits: 2, annotations: 2, quotes: 0, jobs: 0 });
      const foreign = await workspace(false);
      expect((await save(child)).status).toBe(404);
      expect((await list()).status).toBe(404);
      await client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${scope.id},${foreign.actorId})`;
      expect((await save(child)).status).toBe(409);
      await client`DELETE FROM identity_memberships WHERE workspace_id=${scope.id} AND user_id=${foreign.actorId}`;
      expect((await list()).status).toBe(404);
    }, 30000);
    it("replays one exact saved-child creation across preference/source changes and rejects scoped collisions", async () => {
      const scope = await workspace();
      const originalClerkId = fixture.clerkId;
      const source = await uploadImage(scope);
      const setResponse = await createSet(
        scope.request("sets", {
          name: "Child source",
          mediaType: "image",
          members: [{ ...source, position: 0 }],
        }),
      );
      expect(setResponse.status).toBe(201);
      const { set } = (await setResponse.json()).data;
      const created = await createCreative(
        scope.request("creatives", {
          title: "Exact child",
          formatKey: "slideshow",
          modeKey: "slideshow",
        }),
      );
      expect(created.status).toBe(201);
      const { creative } = (await created.json()).data;
      const context = { params: Promise.resolve({ creativeId: creative.id }) };
      const path = `creatives/${creative.id}/variants`;
      const parentResponse = await saveVariant(
        scope.request(path, {
          input: { prompt: "Parent draft" },
          language: "en",
        }),
        context,
      );
      expect(parentResponse.status).toBe(201);
      const parent = (await parentResponse.json()).data.variant;
      const creationId = randomUUID();
      const body = {
        creationId,
        parentVariantId: parent.id,
        input: {
          formatKey: "slideshow",
          modeKey: "slideshow",
          prompt: "Private child request",
          sets: [
            {
              setId: set.id,
              version: set.version,
              members: [
                { assetId: source.mediaId, version: source.mediaVersion },
              ],
            },
          ],
        },
        script: "Exact child script",
        languagePreference: { language: "en", version: 1 },
      };
      const submit = (command: Record<string, unknown> = body) =>
        saveVariant(scope.request(path, command), context);
      const usageBefore =
        await client`SELECT meter,used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} ORDER BY meter`;
      const reservationsBefore =
        await client`SELECT to_jsonb(r) row FROM billing_pilot_reservations r WHERE workspace_id=${scope.id} ORDER BY id`;
      const outbound = vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(Error("Saved children must not call providers"));
      try {
        const responses = await Promise.all([submit(), submit()]);
        expect(responses.map((value) => value.status).sort()).toEqual([
          200, 201,
        ]);
        const results = await Promise.all(
          responses.map(async (value) => (await value.json()).data.variant),
        );
        expect(results.map((value) => value.id)).toEqual([
          creationId,
          creationId,
        ]);
        expect(results[0].creationReceipt).toEqual(results[1].creationReceipt);
        expect(results[0].creationReceipt).toMatchObject({
          creationId,
          requestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        });
        const original =
          await client`SELECT draft_input,draft_input_hash,script_revision_id FROM creative_variants WHERE workspace_id=${scope.id} AND id=${creationId}`;
        const changed = await changeWritingLanguage(
          new Request(
            `https://pilot.test.invalid/api/identity/workspaces/${scope.id}/preferences`,
            {
              method: "PATCH",
              headers: {
                origin: "https://pilot.test.invalid",
                "sec-fetch-site": "same-origin",
                "content-type": "application/json",
              },
              body: JSON.stringify({
                language: "Spanish",
                workspaceVersion: 1,
              }),
            },
          ),
        );
        expect(changed.status).toBe(200);
        expect(
          (
            await archiveSet(
              new Request(
                scope.request(`sets/${set.id}`, {
                  expectedVersion: set.version,
                }),
                { method: "DELETE" },
              ),
              { params: Promise.resolve({ setId: set.id }) },
            )
          ).status,
        ).toBe(200);
        const replay = await submit();
        expect(replay.status).toBe(200);
        expect((await replay.json()).data.variant).toMatchObject({
          id: creationId,
          replayed: true,
          writingLanguage: { source: "default", language: "en", version: 1 },
        });
        expect(
          (await submit({ ...body, creationId: randomUUID() })).status,
        ).toBe(409);
        expect(
          (
            await submit({
              ...body,
              creationId: randomUUID(),
              languagePreference: undefined,
              language: "en",
            })
          ).status,
        ).toBe(409);
        for (const change of [
          { script: "Changed" },
          { languagePreference: undefined, language: "en" },
          { input: { ...body.input, prompt: "Changed" } },
          { parentVariantId: randomUUID() },
        ])
          expect((await submit({ ...body, ...change })).status).toBe(409);
        const listed = await readSavedVariants(scope.request(path), context);
        expect(listed.status).toBe(200);
        const saved = (await listed.json()).data.variants.find(
          (row: { id: string }) => row.id === creationId,
        );
        expect(saved.creationReceipt).toEqual(results[0].creationReceipt);
        expect(saved.input).not.toHaveProperty("creationReceipt");
        expect(saved.input).not.toHaveProperty("writingLanguage");
        expect(
          await client`SELECT draft_input,draft_input_hash,script_revision_id FROM creative_variants WHERE workspace_id=${scope.id} AND id=${creationId}`,
        ).toEqual(original);
        const [counts] = await client`SELECT
          (SELECT count(*)::int FROM creative_variants WHERE workspace_id=${scope.id}) variants,
          (SELECT count(*)::int FROM creative_scripts WHERE workspace_id=${scope.id}) scripts,
          (SELECT count(*)::int FROM creative_annotation_revisions WHERE workspace_id=${scope.id}) annotations,
          (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${scope.id} AND target_id=${creationId} AND action='creative.variant.created') audits,
          (SELECT count(*)::int FROM creative_jobs WHERE workspace_id=${scope.id}) jobs,
          (SELECT count(*)::int FROM creative_quotes WHERE workspace_id=${scope.id}) quotes`;
        expect(counts).toEqual({
          variants: 2,
          scripts: 1,
          annotations: 2,
          audits: 1,
          jobs: 0,
          quotes: 0,
        });
        expect(
          await client`SELECT meter,used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} ORDER BY meter`,
        ).toEqual(usageBefore);
        expect(
          await client`SELECT to_jsonb(r) row FROM billing_pilot_reservations r WHERE workspace_id=${scope.id} ORDER BY id`,
        ).toEqual(reservationsBefore);
        const other = await workspace(false);
        await client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${scope.id},${other.actorId})`;
        const denied = await submit();
        expect(denied.status).toBe(409);
        expect(JSON.stringify(await denied.json())).not.toContain(
          "Private child request",
        );
        const foreignCreative = await createCreative(
          other.request("creatives", {
            title: "Other",
            formatKey: "slideshow",
            modeKey: "slideshow",
          }),
        );
        const otherId = (await foreignCreative.json()).data.creative.id;
        const collision = await saveVariant(
          other.request(`creatives/${otherId}/variants`, body),
          { params: Promise.resolve({ creativeId: otherId }) },
        );
        expect(collision.status).toBe(409);
        expect(JSON.stringify(await collision.json())).not.toContain(
          "Private child request",
        );
        await client`DELETE FROM identity_memberships WHERE workspace_id=${scope.id} AND user_id=${other.actorId}`;
        expect((await submit()).status).toBe(404);
        fixture.clerkId = originalClerkId;
        const archived = await archiveCreative(
          new Request(
            scope.request(`creatives/${creative.id}`, { expectedVersion: 1 }),
            { method: "DELETE" },
          ),
          context,
        );
        expect(archived.status).toBe(200);
        expect((await submit()).status).toBe(409);
        expect(
          await client`SELECT id FROM creative_variants WHERE workspace_id=${scope.id} AND id=${creationId}`,
        ).toEqual([{ id: creationId }]);
        expect(outbound).not.toHaveBeenCalled();
      } finally {
        fixture.clerkId = originalClerkId;
        outbound.mockRestore();
      }
    }, 30000);

    it("rolls back keyed child receipt, script and annotation when its actual creation audit fails", async () => {
      const scope = await workspace(false);
      const created = await createCreative(
        scope.request("creatives", {
          title: "Atomic child",
          formatKey: "slideshow",
          modeKey: "slideshow",
        }),
      );
      expect(created.status).toBe(201);
      const id = (await created.json()).data.creative.id;
      const context = { params: Promise.resolve({ creativeId: id }) };
      const path = `creatives/${id}/variants`;
      const parentResponse = await saveVariant(
        scope.request(path, { input: { prompt: "Original" }, language: "en" }),
        context,
      );
      expect(parentResponse.status).toBe(201);
      const parent = (await parentResponse.json()).data.variant;
      const creationId = randomUUID();
      const body = {
        creationId,
        parentVariantId: parent.id,
        input: { prompt: "Atomic child" },
        script: "Atomic script",
        language: "fr",
      };
      await client.unsafe(
        `CREATE FUNCTION ${namespace}.reject_child_creation_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.target_id='${creationId}' AND NEW.action='creative.variant.created' THEN RAISE EXCEPTION 'controlled child audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_child_creation_audit BEFORE INSERT ON identity_audit_events FOR EACH ROW EXECUTE FUNCTION ${namespace}.reject_child_creation_audit();`,
      );
      try {
        expect(
          (await saveVariant(scope.request(path, body), context)).status,
        ).toBe(500);
        expect(
          await client`SELECT id FROM creative_variants WHERE workspace_id=${scope.id}`,
        ).toEqual([{ id: parent.id }]);
        expect(
          await client`SELECT id FROM creative_scripts WHERE workspace_id=${scope.id}`,
        ).toHaveLength(0);
        expect(
          await client`SELECT id FROM creative_annotation_revisions WHERE workspace_id=${scope.id}`,
        ).toHaveLength(1);
        expect(
          await client`SELECT target_id FROM identity_audit_events WHERE workspace_id=${scope.id} AND target_id=${creationId}`,
        ).toHaveLength(0);
      } finally {
        await client.unsafe(
          `DROP TRIGGER reject_child_creation_audit ON identity_audit_events; DROP FUNCTION ${namespace}.reject_child_creation_audit()`,
        );
      }
      const retried = await saveVariant(scope.request(path, body), context);
      expect(retried.status).toBe(201);
      expect((await retried.json()).data.variant.id).toBe(creationId);
    }, 30000);

    it("binds new writing languages to current preferences or explicit overrides without changing saved Studio inputs", async () => {
      const scope = await workspace(false);
      const setPreference = async (
        language: string,
        workspaceVersion: number,
      ) => {
        const change = await changeWritingLanguage(
          new Request(
            `https://pilot.test.invalid/api/identity/workspaces/${scope.id}/preferences`,
            {
              method: "PATCH",
              headers: {
                origin: "https://pilot.test.invalid",
                "sec-fetch-site": "same-origin",
                "content-type": "application/json",
              },
              body: JSON.stringify({ language, workspaceVersion }),
            },
          ),
        );
        expect(change.status).toBe(200);
        const [row] =
          await client`SELECT language,version FROM identity_workspace_preferences WHERE workspace_id=${scope.id}`;
        expect(row.language).toBe(language);
        return Number(row.version);
      };
      const create = await createCreative(
        scope.request("creatives", {
          title: "Workspace writing language",
          formatKey: "wall-of-text",
          modeKey: "image",
        }),
      );
      expect(create.status).toBe(201);
      const creativeId = (await create.json()).data.creative.id;
      const context = { params: Promise.resolve({ creativeId }) };
      const route = `creatives/${creativeId}/variants`;
      const input = {
        formatKey: "wall-of-text",
        modeKey: "image",
        prompt: "Preserve this exact text",
      };
      const post = (choice: Record<string, unknown> = {}) =>
        saveVariant(
          scope.request(route, {
            input,
            script: "Keep these words unchanged",
            ...choice,
          }),
          context,
        );
      const list = async () => {
        const result = await readSavedVariants(scope.request(route), context);
        expect(result.status).toBe(200);
        return (await result.json()).data.variants as Array<{
          id: string;
          input: unknown;
          writingLanguage: unknown;
          script: unknown;
          inputHash: string;
        }>;
      };
      const original = await post();
      expect(original.status).toBe(201);
      expect((await original.json()).data.variant.writingLanguage).toEqual({
        language: "en",
        source: "default",
        version: 1,
      });
      const version = await setPreference("Spanish", 1);
      // A first stored row may also be version one. Language must match too.
      expect(
        (await post({ languagePreference: { language: "en", version: 1 } }))
          .status,
      ).toBe(409);
      const spanish = await post({
        languagePreference: { language: "es", version },
      });
      expect(spanish.status).toBe(201);
      const first = (await spanish.json()).data.variant;
      expect(first.writingLanguage).toEqual({
        language: "es",
        source: "workspace",
        version,
      });
      const scriptless = await post({ script: undefined });
      const parent = (await scriptless.json()).data.variant;
      expect(parent.writingLanguage).toEqual(first.writingLanguage);
      expect(parent.scriptId).toBeNull();
      const unqualified = await post();
      expect((await unqualified.json()).data.variant.writingLanguage).toEqual(
        first.writingLanguage,
      );
      const before = await list();
      expect(before).toHaveLength(4);
      expect(before.find((row) => row.id === first.id)).toMatchObject({
        input,
        inputHash: first.inputHash,
        writingLanguage: first.writingLanguage,
        script: {
          language: "es",
          body: { text: "Keep these words unchanged" },
        },
      });
      expect(before.find((row) => row.id === first.id)?.input).toEqual(input);
      const updated = await setPreference("Spanish", version);
      const stale = await post({
        languagePreference: { language: "es", version },
      });
      expect(stale.status).toBe(409);
      expect((await stale.json()).error.message).toBe(
        "Workspace writing language changed.",
      );
      await setPreference("Japanese", updated);
      expect((await post()).status).toBe(409);
      expect(
        (
          await post({
            language: "fr",
            input: { ...input, options: { language: "de" } },
          })
        ).status,
      ).toBe(400);
      expect(await list()).toEqual(before);
      const foreign = await workspace(false);
      expect((await post({ language: "fr" })).status).toBe(404);
      await client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${scope.id},${foreign.actorId})`;
      const override = await post({ language: "fr" });
      expect(override.status).toBe(201);
      const saved = (await override.json()).data.variant;
      expect(saved.writingLanguage).toEqual({
        language: "fr",
        source: "override",
        version: null,
      });
      const after = await list();
      expect(after.find((row) => row.id === saved.id)).toMatchObject({
        writingLanguage: saved.writingLanguage,
        script: { language: "fr" },
      });
      expect(after.filter((row) => row.id !== saved.id)).toEqual(before);
      // A copy keeps the reviewed source language as an explicit choice even
      // though the workspace has since switched to an unsupported language.
      const copy = await post({
        parentVariantId: parent.id,
        script: undefined,
        language: parent.writingLanguage.language,
      });
      expect(copy.status).toBe(201);
      const child = (await copy.json()).data.variant;
      expect(child.id).not.toBe(parent.id);
      const rows = await list();
      expect(rows.find((row) => row.id === child.id)).toMatchObject({
        parentVariantId: parent.id,
        input,
        writingLanguage: { language: "es", source: "override", version: null },
        script: null,
      });
      expect(rows.filter((row) => row.id !== child.id)).toEqual(after);
      await client`DELETE FROM identity_memberships WHERE workspace_id=${scope.id} AND user_id=${foreign.actorId}`;
      expect((await post({ language: "fr" })).status).toBe(404);
      const [counts] = await client`SELECT
         (SELECT count(*)::int FROM creative_variants WHERE workspace_id=${scope.id}) AS variants,
         (SELECT count(*)::int FROM creative_scripts WHERE workspace_id=${scope.id}) AS scripts,
         (SELECT count(*)::int FROM creative_quotes WHERE workspace_id=${scope.id}) AS quotes,
         (SELECT count(*)::int FROM creative_jobs WHERE workspace_id=${scope.id}) AS jobs,
         (SELECT count(*)::int FROM billing_pilot_reservations WHERE workspace_id=${scope.id}) AS reservations`;
      expect(counts).toEqual({
        variants: 6,
        scripts: 4,
        quotes: 0,
        jobs: 0,
        reservations: 0,
      });
    });
    it("pins the actual opening source and runs public upload/finalize without commercial rows", async () => {
      const expected = JSON.parse(
        await readFile(
          new URL("./pilot-storage-opening-source.json", import.meta.url),
          "utf8",
        ),
      ) as { sha256: string };
      expect(
        createHash("sha256")
          .update(
            await readFile(
              new URL("./pilot-storage-opening.ts", import.meta.url),
            ),
          )
          .digest("hex"),
      ).toBe(expected.sha256);
      const scope = await workspace();
      expect(await client`SELECT id FROM billing_accounts`).toHaveLength(0);
      const { mediaId } = await uploadImage(scope);
      expect(
        await client`SELECT quota_ledger_family,status,quota_state FROM creative_media WHERE id=${mediaId}`,
      ).toEqual([
        {
          quota_ledger_family: "pilot",
          status: "ready",
          quota_state: "committed",
        },
      ]);
      expect(
        await client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} AND meter='storage.bytes'`,
      ).toEqual([{ used: "10", held: "0" }]);
    });
    it("recovers a scoped persona create and reloads a versioned gallery review through archive", async () => {
      const scope = await workspace();
      const base = await uploadImage(scope);
      const key = randomUUID();
      const body = {
        name: "First profile",
        attributes: { age: 34, source: "gallery", details: "Demo profile" },
      };
      const create = (input: unknown = body, creationKey: string = key) =>
        createPersona(
          scope.request("personas", input, { "Idempotency-Key": creationKey }),
        );
      const badAge = await create({ ...body, attributes: { age: 17 } });
      expect(badAge.status).toBe(400);
      expect((await create(body, "broken")).status).toBe(400);
      const attempts = await Promise.all([
        create(),
        create(body, key.toUpperCase()),
      ]);
      expect(attempts.map((result) => result.status).sort()).toEqual([
        200, 201,
      ]);
      const [first, second] = await Promise.all(
        attempts.map((result) => result.json()),
      );
      const persona = first.data.persona;
      expect(second.data).toEqual({ persona });
      expect(persona).toMatchObject({
        ...body,
        baseMediaId: null,
        baseReviewedAt: null,
        version: 1,
        trainingStatus: "draft",
      });
      expect(
        (await create({ ...body, name: "Different profile" })).status,
      ).toBe(409);
      expect(
        (await create({ ...body, attributes: { ...body.attributes, age: 35 } }))
          .status,
      ).toBe(409);
      expect(
        await client`SELECT id FROM creative_personas WHERE workspace_id=${scope.id}`,
      ).toEqual([{ id: persona.id }]);
      expect(
        await client`SELECT target_id FROM identity_audit_events WHERE workspace_id=${scope.id} AND target_type='persona'`,
      ).toEqual([{ target_id: persona.id }]);
      const slug = `personas/${persona.id}`;
      const context = { params: Promise.resolve({ personaId: persona.id }) };
      const detail = async () => getPersona(scope.request(slug), context);
      const edit = (expectedVersion: number) =>
        editPersona(
          new Request(
            scope.request(slug, {
              ...body,
              name: "Revised profile",
              expectedVersion,
            }),
            { method: "PATCH" },
          ),
          context,
        );
      const archive = (expectedVersion: number) =>
        archivePersona(
          new Request(scope.request(slug, { expectedVersion }), {
            method: "DELETE",
          }),
          context,
        );
      const review = (
        expectedVersion: number,
        mediaVersion = base.mediaVersion,
      ) =>
        reviewPersona(
          scope.request(`${slug}/base-review`, {
            expectedVersion,
            mediaId: base.mediaId,
            mediaVersion,
          }),
          context,
        );
      expect((await review(1, base.mediaVersion + 1)).status).toBe(409);
      const approved = await review(1);
      expect(approved.status).toBe(200);
      const saved = (await approved.json()).data;
      expect(saved.persona).toMatchObject({
        ...body,
        version: 2,
        baseMediaId: base.mediaId,
        baseMediaVersion: base.mediaVersion,
        baseReviewedAt: expect.any(String),
        trainingStatus: "draft",
      });
      const reloaded = (await (await detail()).json()).data;
      expect(reloaded.persona).toEqual(saved.persona);
      expect(reloaded.training.available).toBe(false);
      expect((await edit(1)).status).toBe(409);
      expect((await review(1)).status).toBe(409);
      expect((await archive(1)).status).toBe(409);
      expect((await create()).status).toBe(409);
      expect((await edit(2)).status).toBe(200);
      expect((await (await detail()).json()).data.persona).toMatchObject({
        name: "Revised profile",
        version: 3,
        baseReviewedAt: null,
        trainingStatus: "draft",
      });
      expect((await review(3)).status).toBe(200);
      expect((await archive(4)).status).toBe(200);
      expect((await create()).status).toBe(409);
      expect((await detail()).status).toBe(404);
      expect(
        (await (await listPersonas(scope.request("personas"))).json()).data
          .personas,
      ).toEqual([]);
      const [counts] = await client`SELECT
        (SELECT count(*)::int FROM creative_jobs WHERE workspace_id=${scope.id}) AS jobs,
        (SELECT count(*)::int FROM creative_personas WHERE workspace_id=${scope.id} AND archived_at IS NOT NULL) AS archived`;
      expect(counts).toEqual({ jobs: 0, archived: 1 });
      const foreign = await workspace();
      expect((await create()).status).toBe(404);
      const elsewhere = await createPersona(
        foreign.request("personas", body, { "Idempotency-Key": key }),
      );
      expect(elsewhere.status).toBe(201);
      const otherId = (await elsewhere.json()).data.persona.id;
      expect(otherId).not.toBe(persona.id);
      const foreignReview = await reviewPersona(
        foreign.request(`personas/${otherId}/base-review`, {
          ...base,
          expectedVersion: 1,
        }),
        { params: Promise.resolve({ personaId: otherId }) },
      );
      expect(foreignReview.status).toBe(400);
    });
    it("paginates active persona drafts across microsecond and ID ties and rejects malformed cursors", async () => {
      const scope = await workspace();
      const ids: string[] = [];
      for (const name of ["One", "Two", "Three"]) {
        const response = await createPersona(
          scope.request("personas", { name }),
        );
        expect(response.status).toBe(201);
        ids.push((await response.json()).data.persona.id);
      }
      await client`UPDATE creative_personas SET created_at='2026-12-15T01:01:01.123001Z' WHERE workspace_id=${scope.id}`;
      await client`UPDATE creative_personas SET created_at='2026-12-15T01:01:01.123002Z' WHERE workspace_id=${scope.id} AND id=${ids[0]}`;
      const actual: string[] = [];
      let cursor: string | null = null;
      for (let index = 0; index < 3; index++) {
        const query: string = cursor
          ? `&cursor=${encodeURIComponent(cursor)}`
          : "";
        const response = await listPersonas(
          scope.request(`personas?limit=1${query}`),
        );
        const page = (await response.json()).data;
        expect(page.personas).toHaveLength(1);
        expect(page.training.available).toBe(false);
        actual.push(page.personas[0].id);
        cursor = page.nextCursor;
        if (index < 2) expect(cursor).toEqual(expect.any(String));
      }
      expect(actual).toEqual([ids[0], ...ids.slice(1).sort().reverse()]);
      expect(cursor).toBeNull();
      expect(
        (await listPersonas(scope.request("personas?cursor=broken"))).status,
      ).toBe(400);
    });
    it("does not reset a quoted persona through draft editing, review or archive", async () => {
      const scope = await workspace();
      const base = await uploadImage(scope);
      const saved = await createPersona(
        scope.request("personas", { name: "Bound draft" }),
      );
      const { id } = (await saved.json()).data.persona;
      // A negative state fixture only. No training admission is performed here.
      await client`UPDATE creative_personas SET training_status='quoted' WHERE workspace_id=${scope.id} AND id=${id}`;
      const context = { params: Promise.resolve({ personaId: id }) };
      const slug = `personas/${id}`;
      const edited = await editPersona(
        new Request(
          scope.request(slug, {
            name: "Do not replace",
            attributes: {},
            expectedVersion: 1,
          }),
          { method: "PATCH" },
        ),
        context,
      );
      const reviewed = await reviewPersona(
        scope.request(`${slug}/base-review`, { ...base, expectedVersion: 1 }),
        context,
      );
      const archived = await archivePersona(
        new Request(scope.request(slug, { expectedVersion: 1 }), {
          method: "DELETE",
        }),
        context,
      );
      expect([edited.status, reviewed.status, archived.status]).toEqual([
        409, 409, 409,
      ]);
      expect(
        await client`SELECT version,training_status,archived_at FROM creative_personas WHERE workspace_id=${scope.id} AND id=${id}`,
      ).toEqual([{ version: 1, training_status: "quoted", archived_at: null }]);
    });
    it("replays an uncertain set creation only for the same scoped key and unchanged ordered selection", async () => {
      const scope = await workspace();
      const first = await uploadImage(scope);
      const second = await uploadImage(scope);
      const body = {
        name: "Retry gallery",
        mediaType: "image",
        members: [
          { ...first, position: 0 },
          { ...second, position: 1 },
        ],
      };
      const key = randomUUID();
      const submit = (selection: unknown = body, requestKey: string = key) =>
        createSet(
          scope.request("sets", selection, { "Idempotency-Key": requestKey }),
        );
      const invalid = { ...body, mediaType: "video" };
      expect((await submit(invalid)).status).toBe(400);
      expect(
        await client`SELECT id FROM creative_sets WHERE workspace_id=${scope.id}`,
      ).toEqual([]);
      const attempts = await Promise.all([submit(), submit()]);
      expect(attempts.map((attempt) => attempt.status).sort()).toEqual([
        200, 201,
      ]);
      const [creation, concurrent] = await Promise.all(
        attempts.map((attempt) => attempt.json()),
      );
      const set = creation.data.set;
      expect(concurrent.data).toEqual({ set });
      expect((await submit(invalid)).status).toBe(409);
      expect(
        (
          await submit({
            ...body,
            members: [{ ...first, mediaId: randomUUID(), position: 0 }],
          })
        ).status,
      ).toBe(409);
      const retry = await submit(body, key.toUpperCase());
      expect(retry.status).toBe(200);
      expect((await retry.json()).data).toEqual({ set });
      const alternate = scope.request("sets", body, {
        "Idempotency-Key": key,
      });
      const sameWorkspace = await createSet(
        new Request(alternate.url.replace(scope.id, scope.id.toUpperCase()), {
          method: "POST",
          headers: alternate.headers,
          body: JSON.stringify(body),
        }),
      );
      expect(sameWorkspace.status).toBe(200);
      expect((await sameWorkspace.json()).data).toEqual({ set });
      expect((await submit(body, "invalid-key")).status).toBe(400);
      expect((await submit({ ...body, name: "Different" })).status).toBe(409);
      expect(
        (
          await submit({
            ...body,
            members: [
              { ...second, position: 0 },
              { ...first, position: 1 },
            ],
          })
        ).status,
      ).toBe(409);
      expect(
        await client`SELECT id FROM creative_sets WHERE workspace_id=${scope.id}`,
      ).toEqual([{ id: set.id }]);
      expect(
        await client`SELECT target_id FROM identity_audit_events WHERE workspace_id=${scope.id} AND target_type='media_set'`,
      ).toEqual([{ target_id: set.id }]);
      const context = { params: Promise.resolve({ setId: set.id }) };
      const response = await editSet(
        new Request(
          scope.request(`sets/${set.id}`, {
            name: "Renamed",
            expectedVersion: 1,
            members: body.members,
          }),
          { method: "PATCH" },
        ),
        context,
      );
      expect(response.status).toBe(200);
      expect((await submit()).status).toBe(409);
      expect(
        (
          await archiveSet(
            new Request(
              scope.request(`sets/${set.id}`, { expectedVersion: 2 }),
              { method: "DELETE" },
            ),
            context,
          )
        ).status,
      ).toBe(200);
      expect((await submit()).status).toBe(409);
      expect(
        await client`SELECT id FROM creative_sets WHERE workspace_id=${scope.id}`,
      ).toEqual([{ id: set.id }]);
      const replacement = await submit(body, randomUUID());
      expect(replacement.status).toBe(201);
      expect((await replacement.json()).data.set.id).not.toBe(set.id);
      const other = await workspace();
      expect((await submit()).status).toBe(404);
      const otherResult = await createSet(
        other.request(
          "sets",
          { ...body, members: [] },
          { "Idempotency-Key": key },
        ),
      );
      expect(otherResult.status).toBe(201);
      expect((await otherResult.json()).data.set.id).not.toBe(set.id);
    });
    it("pages complete sets, edits exact ordered media and archives through mounted workspace routes", async () => {
      const scope = await workspace();
      const first = await uploadImage(scope);
      const second = await uploadImage(scope);
      const members = [
        { ...second, position: 0 },
        { ...first, position: 1 },
      ];
      async function create(name: string) {
        const response = await createSet(
          scope.request("sets", { name, mediaType: "image", members }),
        );
        expect(response.status).toBe(201);
        return (await response.json()).data.set;
      }
      const older = await create("Older set");
      const newer = await create("Newer set");
      await client`UPDATE creative_sets SET created_at = '2026-12-01 14:00:00.123100+00'::timestamptz
        + CASE WHEN id = ${newer.id} THEN interval '1 microsecond' ELSE interval '0' END
        WHERE workspace_id = ${scope.id}`;
      const firstPage = await listSets(scope.request("sets?limit=1"));
      expect(firstPage.status).toBe(200);
      expect(firstPage.headers.get("cache-control")).toBe("no-store");
      const { sets, nextCursor } = (await firstPage.json()).data;
      expect(sets).toEqual([newer]);
      expect(nextCursor).toEqual(expect.any(String));
      const next = await listSets(
        scope.request(`sets?limit=1&cursor=${encodeURIComponent(nextCursor)}`),
      );
      expect((await next.json()).data).toEqual({
        sets: [older],
        nextCursor: null,
      });
      expect((await listSets(scope.request("sets?cursor=broken"))).status).toBe(
        400,
      );
      // The UUID tie-breaker must also work if both timestamps are identical.
      await client`UPDATE creative_sets SET created_at='2026-12-01 14:00:00.123100+00'::timestamptz WHERE workspace_id=${scope.id}`;
      const tiedFirst = (
        await (await listSets(scope.request("sets?limit=1"))).json()
      ).data;
      const tiedNext = (
        await (
          await listSets(
            scope.request(
              `sets?limit=1&cursor=${encodeURIComponent(tiedFirst.nextCursor)}`,
            ),
          )
        ).json()
      ).data;
      expect(
        [...tiedFirst.sets, ...tiedNext.sets].map((set) => set.id),
      ).toEqual([newer.id, older.id].sort().reverse());
      expect(tiedNext.nextCursor).toBeNull();
      const path = `sets/${older.id}`;
      const context = { params: Promise.resolve({ setId: older.id }) };
      const patch = (body: unknown) =>
        editSet(
          new Request(scope.request(path, body), { method: "PATCH" }),
          context,
        );
      const reordered = [
        { ...first, position: 0 },
        { ...second, position: 1 },
      ];
      const edit = await patch({
        expectedVersion: 1,
        name: "Reordered",
        members: reordered,
      });
      expect(edit.status).toBe(200);
      const revised = {
        ...older,
        name: "Reordered",
        members: reordered,
        version: 2,
      };
      expect((await edit.json()).data.set).toEqual(revised);
      expect((await patch({ expectedVersion: 1, members })).status).toBe(409);
      expect(
        (
          await patch({
            expectedVersion: 2,
            members: [
              { ...first, mediaVersion: first.mediaVersion + 1, position: 0 },
            ],
          })
        ).status,
      ).toBe(409);
      const reload = await getSet(scope.request(path), context);
      expect((await reload.json()).data.set).toEqual(revised);
      const remove = (expectedVersion: number) =>
        archiveSet(
          new Request(scope.request(path, { expectedVersion }), {
            method: "DELETE",
          }),
          context,
        );
      expect((await remove(1)).status).toBe(409);
      expect((await remove(2)).status).toBe(200);
      expect((await getSet(scope.request(path), context)).status).toBe(404);
      expect(
        (await (await listSets(scope.request("sets"))).json()).data,
      ).toEqual({ sets: [newer], nextCursor: null });
      expect(
        await client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} AND meter='storage.bytes'`,
      ).toEqual([{ used: "20", held: "0" }]);
      const foreign = await workspace();
      expect(
        (
          await getSet(foreign.request(`sets/${newer.id}`), {
            params: Promise.resolve({ setId: newer.id }),
          })
        ).status,
      ).toBe(404);
      expect((await listSets(scope.request("sets"))).status).toBe(404);
    });
    it("reopens versioned draft inputs and saves an independent child after exact media reads", async () => {
      const scope = await workspace();
      const a = await uploadImage(scope),
        b = await uploadImage(scope),
        cover = await uploadImage(scope);
      const readMedia = (target: typeof scope, id: string, version: number) =>
        readSavedMedia(target.request(`media/${id}?version=${version}`), {
          params: Promise.resolve({ workspaceId: target.id, mediaId: id }),
        });
      const ordered = [
        { ...b, position: 0 },
        { ...a, position: 1 },
      ];
      const created = await createSet(
        scope.request("sets", {
          name: "Scenes",
          mediaType: "image",
          members: ordered,
        }),
      );
      expect(created.status).toBe(201);
      const { set } = (await created.json()).data;
      const members = ordered.map(({ mediaId, mediaVersion }) => ({
        assetId: mediaId,
        version: mediaVersion,
      }));
      const input = {
        formatKey: "slideshow",
        modeKey: "slideshow",
        prompt: "Opening scene",
        options: { captionStyle: "Outline", language: "fr" },
        media: [{ assetId: cover.mediaId, version: cover.mediaVersion }],
        sets: [{ setId: set.id, version: set.version, members }],
      };
      const parent = await createCreative(
        scope.request("creatives", {
          title: "Trip",
          formatKey: "slideshow",
          modeKey: "slideshow",
        }),
      );
      expect(parent.status).toBe(201);
      const { creative } = (await parent.json()).data;
      const path = `creatives/${creative.id}/variants`,
        context = { params: Promise.resolve({ creativeId: creative.id }) };
      const save = (body: Record<string, unknown>) =>
        saveVariant(scope.request(path, body), context);
      const list = async () => {
        const response = await readSavedVariants(scope.request(path), context);
        expect(response.status).toBe(200);
        return (await response.json()).data.variants;
      };
      const original = await save({ input, script: "Premier", language: "fr" });
      expect(original.status).toBe(201);
      const originalId = (await original.json()).data.variant.id;
      const [saved] = await list();
      expect(saved).toMatchObject({
        id: originalId,
        creativeId: creative.id,
        lifecycle: "draft",
        parentVariantId: null,
        input,
        script: { body: { text: "Premier" }, language: "fr" },
        job: null,
      });
      expect(saved.input).toEqual(input);
      for (const ref of [
        ...saved.input.media,
        ...saved.input.sets[0].members,
      ]) {
        const response = await readMedia(
          scope,
          ref.assetId.toUpperCase(),
          ref.version,
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect((await response.json()).data).toEqual({
          media: {
            id: ref.assetId,
            version: ref.version,
            context: "product_image",
            status: "ready",
            mimeType: "image/png",
            mediaType: "image",
            bytes: 10,
          },
        });
      }
      expect(
        (await readMedia(scope, a.mediaId, a.mediaVersion + 1)).status,
      ).toBe(404);
      const childInput = { ...saved.input, prompt: "One more scene" };
      const resume = {
        parentVariantId: originalId,
        input: childInput,
        language: saved.script.language,
        script: "Deuxième",
      };
      const child = await save(resume);
      expect(child.status).toBe(201);
      const childId = (await child.json()).data.variant.id;
      expect(childId).not.toBe(originalId);
      const reloaded = await list();
      expect(reloaded).toHaveLength(2);
      expect(reloaded).toContainEqual(saved);
      expect(reloaded).toContainEqual(
        expect.objectContaining({
          id: childId,
          creativeId: creative.id,
          parentVariantId: originalId,
          lifecycle: "draft",
          input: childInput,
          script: expect.objectContaining({
            language: "fr",
            body: { text: "Deuxième" },
          }),
          job: null,
        }),
      );
      const removed = await archiveSet(
        new Request(
          scope.request(`sets/${set.id}`, { expectedVersion: set.version }),
          { method: "DELETE" },
        ),
        { params: Promise.resolve({ setId: set.id }) },
      );
      expect(removed.status).toBe(200);
      expect((await save(resume)).status).toBe(409);
      expect(
        (await save({ ...resume, parentVariantId: randomUUID() })).status,
      ).toBe(404);
      expect(await list()).toEqual(reloaded);
      expect(
        await client`SELECT count(*)::int AS n FROM creative_jobs WHERE workspace_id=${scope.id}`,
      ).toEqual([{ n: 0 }]);
      expect(
        await client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} AND meter='storage.bytes'`,
      ).toEqual([{ used: "30", held: "0" }]);
      const foreign = await workspace();
      expect((await readMedia(foreign, a.mediaId, a.mediaVersion)).status).toBe(
        404,
      );
      expect((await readMedia(scope, a.mediaId, a.mediaVersion)).status).toBe(
        404,
      );
      expect(
        (await readSavedVariants(scope.request(path), context)).status,
      ).toBe(404);
    }, 30000);
    it("saves only exact active set snapshots and preserves earlier drafts after reorder or archive", async () => {
      const scope = await workspace();
      const a = await uploadImage(scope);
      const b = await uploadImage(scope);
      const ordered = [
        { ...b, position: 0 },
        { ...a, position: 1 },
      ];
      const created = await createSet(
        scope.request("sets", {
          name: "Selected gallery",
          mediaType: "image",
          members: ordered,
        }),
      );
      expect(created.status).toBe(201);
      const set = (await created.json()).data.set;
      const members = ordered.map(({ mediaId, mediaVersion }) => ({
        assetId: mediaId,
        version: mediaVersion,
      }));
      const snapshot = { setId: set.id, version: 1, members };
      async function newDraft(
        target: typeof scope,
        formatKey = "slideshow",
        modeKey = "slideshow",
      ) {
        const result = await createCreative(
          target.request("creatives", {
            title: "Selected gallery",
            formatKey,
            modeKey,
          }),
        );
        expect(result.status).toBe(201);
        const { id } = (await result.json()).data.creative;
        return (input: Record<string, unknown>) =>
          saveVariant(
            target.request(`creatives/${id}/variants`, {
              input,
              script: "Record this revision",
            }),
            { params: Promise.resolve({ creativeId: id }) },
          );
      }
      const save = await newDraft(scope);
      expect((await save({ prompt: "Unfinished draft" })).status).toBe(201);
      const original = await save({ sets: [snapshot] });
      expect(original.status).toBe(201);
      const originalId = (await original.json()).data.variant.id;
      const firstState =
        await client`SELECT id,draft_input,draft_input_hash FROM creative_variants WHERE workspace_id=${scope.id} AND id=${originalId}`;
      expect(firstState[0].draft_input).toEqual({
        sets: [snapshot],
        writingLanguage: {
          source: "default",
          language: "en",
          version: 1,
          variantId: originalId,
        },
      });
      const state = async () =>
        (
          await client`SELECT
        (SELECT count(*)::int FROM creative_variants WHERE workspace_id=${scope.id}) AS variants,
        (SELECT count(*)::int FROM creative_scripts WHERE workspace_id=${scope.id}) AS scripts,
        (SELECT count(*)::int FROM creative_annotation_revisions WHERE workspace_id=${scope.id}) AS revisions,
        (SELECT count(*)::int FROM creative_annotation_heads WHERE workspace_id=${scope.id}) AS heads,
        (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${scope.id} AND target_type='variant') AS audits`
        )[0];
      const before = await state();
      expect(before).toEqual({
        variants: 2,
        scripts: 2,
        revisions: 2,
        heads: 2,
        audits: 2,
      });
      const context = { params: Promise.resolve({ setId: set.id }) };
      const reversed = [...members].reverse();
      const reordered = await editSet(
        new Request(
          scope.request(`sets/${set.id}`, {
            expectedVersion: 1,
            members: [
              { ...a, position: 0 },
              { ...b, position: 1 },
            ],
          }),
          { method: "PATCH" },
        ),
        context,
      );
      expect(reordered.status).toBe(200);
      expect((await save({ sets: [snapshot] })).status).toBe(409);
      const current = { ...snapshot, version: 2, members: reversed };
      for (const changed of [
        { ...current, version: 1 },
        { ...current, members },
        { ...current, members: reversed.slice(1) },
        {
          ...current,
          members: [
            { ...reversed[0], version: reversed[0].version + 1 },
            reversed[1],
          ],
        },
        { ...current, setId: randomUUID() },
      ])
        expect((await save({ sets: [changed] })).status).toBe(409);
      const videoDraft = await newDraft(scope, "speaking-hook", "video");
      expect((await videoDraft({ sets: [current] })).status).toBe(409);
      for (const malformed of [
        { sets: [current, current] },
        { sets: [current], media: [members[0]] },
        { sets: [{ ...current, members: [] }] },
        { sets: [{ ...current, members: ordered }] },
        { sets: "not a list" },
      ])
        expect((await save(malformed)).status).toBe(400);
      expect(await state()).toEqual(before);
      expect((await save({ sets: [current] })).status).toBe(201);
      const after = await state();
      expect(after).toEqual({
        variants: 3,
        scripts: 3,
        revisions: 3,
        heads: 3,
        audits: 3,
      });
      const removed = await archiveSet(
        new Request(
          scope.request(`sets/${set.id}`, {
            expectedVersion: 2,
          }),
          { method: "DELETE" },
        ),
        context,
      );
      expect(removed.status).toBe(200);
      expect((await save({ sets: [current] })).status).toBe(409);
      expect((await save({ sets: [{ ...current, version: 3 }] })).status).toBe(
        409,
      );
      expect(await state()).toEqual(after);
      expect(
        await client`SELECT id,draft_input,draft_input_hash FROM creative_variants WHERE workspace_id=${scope.id} AND id=${originalId}`,
      ).toEqual(firstState);
      const active = await createSet(
        scope.request("sets", {
          name: "Another gallery",
          mediaType: "image",
          members: ordered,
        }),
      );
      expect(active.status).toBe(201);
      const activeId = (await active.json()).data.set.id;
      const activeSnapshot = { ...snapshot, setId: activeId };
      expect(
        (
          await save({
            media: [{ ...members[0], version: members[0].version + 1 }],
          })
        ).status,
      ).toBe(409);
      expect((await videoDraft({ media: members })).status).toBe(409);
      // Model an independent media lifecycle change without changing the set.
      await client`UPDATE creative_media SET status='archived' WHERE workspace_id=${scope.id} AND id=${a.mediaId}`;
      expect((await save({ sets: [activeSnapshot] })).status).toBe(409);
      expect((await save({ media: members })).status).toBe(409);
      expect(await state()).toEqual(after);
      expect(
        await client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} AND meter='storage.bytes'`,
      ).toEqual([{ used: "20", held: "0" }]);
      const foreign = await workspace();
      const saveForeign = await newDraft(foreign);
      expect(
        (await saveForeign({ sets: [{ ...snapshot, setId: activeId }] }))
          .status,
      ).toBe(409);
      expect((await saveForeign({ media: [members[0]] })).status).toBe(409);
      expect(
        await client`SELECT id FROM creative_variants WHERE workspace_id=${foreign.id}`,
      ).toHaveLength(0);
    });
    const customAttachmentCases = [
      {
        bytes: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
          "base64",
        ),
        inspection: { kind: "image", mime: "image/png", width: 1, height: 1 },
      },
      {
        // ISO BMFF file-type box for MIME detection. The decoder is controlled.
        bytes: Buffer.from([
          0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0,
        ]),
        inspection: {
          kind: "video",
          mime: "video/mp4",
          width: 320,
          height: 568,
          durationMs: 1200,
        },
      },
    ] satisfies { bytes: Buffer; inspection: MediaInspection }[];
    async function assertMountedCustomAttachment({
      bytes,
      inspection,
    }: (typeof customAttachmentCases)[number]) {
      const scope = await workspace();
      const { kind, mime, width, height } = inspection;
      const durationMs =
        "durationMs" in inspection ? inspection.durationMs : null;
      const objects: PrivateObjectStoragePort = {
        ...storage(),
        async sealAndReadForVerification() {
          return { bytes, objectVersion: "fixture-object-version" };
        },
      };
      const beginObject = vi.spyOn(objects, "begin");
      const sealObject = vi.spyOn(objects, "sealAndReadForVerification");
      const removeObject = vi.spyOn(objects, "remove");
      const handlers = createMediaHandlers({
        identity: sharedCreativeIdentity,
        logError(error) {
          throw error;
        },
        quotaForRequest: (request) =>
          createRequestMediaQuota({
            request,
            identity: sharedCreativeIdentity,
            billing,
          }),
        media: {
          storage: objects,
          probe: {
            async inspect(receivedBytes, hintedMime) {
              expect(receivedBytes).toEqual(bytes);
              expect(hintedMime).toBe(mime);
              return inspection;
            },
          },
        },
        mediaRepository: createPostgresMediaUploadRepository,
        setRepository: () => {
          throw new Error("unused");
        },
        personaRepository: () => {
          throw new Error("unused");
        },
      });
      const upload = await handlers.uploads.POST(
        scope.request(
          "uploads",
          { context: "custom", declaredBytes: bytes.length },
          { "Idempotency-Key": randomUUID() },
        ),
      );
      expect(upload.status).toBe(201);
      const session = (await upload.json()).data;
      const finalized = await handlers.finalize.POST(
        scope.request(`media/${session.uploadId}/finalize`, {
          uploadToken: session.uploadToken,
          parts: [{ partNumber: 1, etag: "fixture-etag-0123456789" }],
        }),
        { params: Promise.resolve({ mediaId: session.uploadId }) },
      );
      expect(finalized.status).toBe(200);
      const [source] =
        await client`SELECT id,version,reservation_id,storage_version,checksum_sha256 FROM creative_media WHERE workspace_id=${scope.id} AND id=${session.uploadId}`;
      expect(source).toMatchObject({
        id: session.uploadId,
        storage_version: "fixture-object-version",
        checksum_sha256: createHash("sha256").update(bytes).digest("hex"),
      });
      const service = createCreativeService(createPostgresCreativeRepository());
      const collections = createCreativeCollectionHandlers({
        identity: sharedCreativeIdentity,
        service,
      });
      const variants = createCreativeVariantHandler({
        identity: sharedCreativeIdentity,
        service,
      });
      const created = await collections.POST(
        scope.request("creatives", {
          title: `Original Custom ${kind}`,
          formatKey: "custom",
          modeKey: kind,
        }),
      );
      expect(created.status).toBe(201);
      const creative = (await created.json()).data.creative;
      const saved = await variants.POST(
        scope.request(`creatives/${creative.id}/variants`, {
          input: {
            formatKey: "custom",
            modeKey: kind,
            media: [{ assetId: source.id, version: source.version }],
            notes: "Preserve original bytes",
          },
        }),
        { params: Promise.resolve({ creativeId: creative.id }) },
      );
      expect(saved.status).toBe(201);
      const variantId = (await saved.json()).data.variant.id;
      const [draft] =
        await client`SELECT version,lifecycle,draft_input,draft_input_hash FROM creative_variants WHERE workspace_id=${scope.id} AND id=${variantId}`;
      expect(draft.lifecycle).toBe("draft");
      const command = {
        requestKey: randomUUID(),
        expectedCreativeVersion: creative.version,
        expectedVariantVersion: draft.version,
        rightsAcknowledged: true,
      };
      const params = {
        params: Promise.resolve({ creativeId: creative.id, variantId }),
      };
      const attachmentRequest = (body?: unknown, targetVariantId = variantId) =>
        new Request(
          `https://pilot.test.invalid/api/creative/creatives/${creative.id}/variants/${targetVariantId}/custom-attachment?workspaceId=${scope.id}`,
          {
            method: body === undefined ? "GET" : "POST",
            headers: {
              origin: "https://pilot.test.invalid",
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          },
        );
      const snapshot = async () => ({
        usage:
          await client`SELECT meter,used::text,held::text,version::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} ORDER BY meter`,
        reservations:
          await client`SELECT id,state,version::text FROM billing_pilot_reservations WHERE workspace_id=${scope.id} ORDER BY id`,
        effects:
          await client`SELECT id FROM billing_pilot_storage_effects WHERE workspace_id=${scope.id} ORDER BY id`,
        allocations:
          await client`SELECT id,row_version::text FROM billing_pilot_resource_allocations WHERE workspace_id=${scope.id} ORDER BY id`,
        media:
          await client`SELECT to_jsonb(m) AS media FROM creative_media m WHERE workspace_id=${scope.id} ORDER BY id`,
        jobs: await client`SELECT id FROM creative_jobs WHERE workspace_id=${scope.id}`,
        quotes:
          await client`SELECT id FROM creative_quotes WHERE workspace_id=${scope.id}`,
        outbox:
          await client`SELECT id FROM creative_outbox WHERE workspace_id=${scope.id}`,
      });
      const before = await snapshot();
      const storageCalls = [
        beginObject.mock.calls.length,
        sealObject.mock.calls.length,
        removeObject.mock.calls.length,
      ];
      const attached = await postCustomAttachment(
        attachmentRequest(command),
        params,
      );
      expect(attached.status).toBe(201);
      const projection = (await attached.json()).data.customAttachment;
      expect(projection).toMatchObject({
        protocol: "creative_custom_attachment_v1",
        creativeId: creative.id,
        variantId,
        source: {
          assetId: source.id,
          version: source.version,
          kind,
          mime,
          bytes: bytes.length,
          width,
          height,
          durationMs,
        },
        distributionEligible: false,
      });
      expect(JSON.stringify(projection)).not.toContain("creative/private/");
      const [receipt] =
        await client`SELECT r.*,a.action AS audit_action,a.actor_user_id AS audit_actor,a.target_id AS audit_target FROM creative_custom_source_attachments r JOIN identity_audit_events a ON a.id=r.birth_audit_id WHERE r.workspace_id=${scope.id} AND r.variant_id=${variantId}`;
      expect(receipt).toMatchObject({
        id: projection.id,
        media_id: source.id,
        media_version: source.version,
        source_uploader_id: scope.actorId,
        reservation_id: source.reservation_id,
        object_version: source.storage_version,
        checksum_sha256: source.checksum_sha256,
        rights_policy_version: 1,
        audit_action: "creative.custom_attachment.created",
        audit_actor: scope.actorId,
        audit_target: projection.id,
      });
      const [ready] =
        await client`SELECT lifecycle,submitted_input,input_hash,result_manifest,version FROM creative_variants WHERE workspace_id=${scope.id} AND id=${variantId}`;
      expect(ready).toMatchObject({
        lifecycle: "ready",
        submitted_input: draft.draft_input,
        input_hash: draft.draft_input_hash,
        result_manifest: {
          kind: "custom_attachment",
          attachmentId: projection.id,
        },
        version: Number(draft.version) + 1,
      });
      const listed = await variants.GET(
        new Request(
          `https://pilot.test.invalid/api/workspaces/${scope.id}/creative/creatives/${creative.id}/variants`,
        ),
        { params: Promise.resolve({ creativeId: creative.id }) },
      );
      expect(listed.status).toBe(200);
      expect((await listed.json()).data.variants).toMatchObject([
        {
          id: variantId,
          lifecycle: "ready",
          customAttachmentId: projection.id,
          input: draft.draft_input,
          job: null,
        },
      ]);
      const reloaded = await getCustomAttachment(attachmentRequest(), params);
      expect(reloaded.status).toBe(200);
      expect((await reloaded.json()).data.customAttachment).toEqual(projection);
      const replay = await postCustomAttachment(
        attachmentRequest(command),
        params,
      );
      expect(replay.status).toBe(200);
      expect((await replay.json()).data.customAttachment).toEqual(projection);
      const changedReplay = await postCustomAttachment(
        attachmentRequest({
          ...command,
          expectedVariantVersion: Number(draft.version) + 1,
        }),
        params,
      );
      expect(changedReplay.status).toBe(409);
      const stale = await postCustomAttachment(
        attachmentRequest({ ...command, requestKey: randomUUID() }),
        params,
      );
      expect(stale.status).toBe(409);
      expect(
        await client`SELECT id FROM creative_custom_source_attachments WHERE workspace_id=${scope.id}`,
      ).toHaveLength(1);
      expect(
        await client`SELECT id FROM identity_audit_events WHERE workspace_id=${scope.id} AND action='creative.custom_attachment.created'`,
      ).toHaveLength(1);
      expect(await snapshot()).toEqual(before);
      expect([
        beginObject.mock.calls.length,
        sealObject.mock.calls.length,
        removeObject.mock.calls.length,
      ]).toEqual(storageCalls);
      expect(await client`SELECT id FROM billing_accounts`).toHaveLength(0);
      expect(before.jobs).toHaveLength(0);
      expect(before.quotes).toHaveLength(0);
      expect(before.outbox).toHaveLength(0);
      expect(before.reservations).toHaveLength(1);
      // Database authority remains immutable even for direct SQL callers.
      await expect(
        client`UPDATE creative_custom_source_attachments SET rights_policy_version=1 WHERE workspace_id=${scope.id} AND id=${projection.id}`,
      ).rejects.toMatchObject({ code: "55000" });
      await expect(
        client`DELETE FROM creative_custom_source_attachments WHERE workspace_id=${scope.id} AND id=${projection.id}`,
      ).rejects.toMatchObject({ code: "55000" });
      const orphanTarget = randomUUID();
      await expect(
        sharedCreativeIdentity.withWorkspaceMutation(
          scope.request("creatives"),
          "member",
          async (_principal, tx) => {
            if (!tx.appTx || !tx.workspaceContext)
              throw new Error("Real Identity transaction is required.");
            await appendAuditReturningId(tx.appTx, {
              workspaceId: tx.workspaceContext.workspaceId,
              actorUserId: tx.workspaceContext.actor.userId,
              actorKind: "user",
              action: "creative.custom_attachment.created",
              targetType: "creative_custom_attachment",
              targetId: orphanTarget,
              metadata: {},
            });
          },
        ),
      ).rejects.toMatchObject({ code: "23514" });
      expect(
        await client`SELECT id FROM identity_audit_events WHERE workspace_id=${scope.id} AND target_id=${orphanTarget}`,
      ).toHaveLength(0);

      // Save a second authentic draft while authority is active. Revocation
      // blocks new attachment; the prior committed receipt remains readable.
      const nextSaved = await variants.POST(
        scope.request(`creatives/${creative.id}/variants`, {
          input: draft.draft_input,
        }),
        { params: Promise.resolve({ creativeId: creative.id }) },
      );
      expect(nextSaved.status).toBe(201);
      const nextVariantId = (await nextSaved.json()).data.variant.id;
      const [freshDraft] =
        await client`SELECT version FROM creative_variants WHERE workspace_id=${scope.id} AND id=${nextVariantId}`;
      const [currentParent] =
        await client`SELECT version FROM creative_creatives WHERE workspace_id=${scope.id} AND id=${creative.id}`;
      await client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=now() WHERE workspace_id=${scope.id}`;
      const retainedRead = await getCustomAttachment(
        attachmentRequest(),
        params,
      );
      expect(retainedRead.status).toBe(200);
      expect((await retainedRead.json()).data.customAttachment).toEqual(
        projection,
      );
      const deniedFresh = await postCustomAttachment(
        attachmentRequest(
          {
            ...command,
            requestKey: randomUUID(),
            expectedCreativeVersion: currentParent.version,
            expectedVariantVersion: freshDraft.version,
          },
          nextVariantId,
        ),
        {
          params: Promise.resolve({
            creativeId: creative.id,
            variantId: nextVariantId,
          }),
        },
      );
      expect(deniedFresh.status).toBe(503);
      expect(
        await client`SELECT lifecycle FROM creative_variants WHERE workspace_id=${scope.id} AND id=${nextVariantId}`,
      ).toEqual([{ lifecycle: "draft" }]);

      const originalClerkId = fixture.clerkId;
      const foreign = await workspace(false);
      const foreignClerkId = fixture.clerkId;
      try {
        expect(
          (await getCustomAttachment(attachmentRequest(), params)).status,
        ).toBe(404);
      } finally {
        fixture.clerkId = originalClerkId;
      }
      // Existing application ownership transfer shape makes the caller a real
      // former member; both read and same-key replay must recheck membership.
      await client.begin(async (tx) => {
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${scope.id},${foreign.actorId})`;
        await tx`UPDATE identity_workspaces SET owner_user_id=${foreign.actorId} WHERE id=${scope.id}`;
        await tx`DELETE FROM identity_memberships WHERE workspace_id=${scope.id} AND user_id=${scope.actorId}`;
      });
      expect(
        (await getCustomAttachment(attachmentRequest(), params)).status,
      ).toBe(404);
      expect(
        (await postCustomAttachment(attachmentRequest(command), params)).status,
      ).toBe(404);
      fixture.clerkId = foreignClerkId;
      const successorRead = await getCustomAttachment(
        attachmentRequest(),
        params,
      );
      expect(successorRead.status).toBe(200);
      expect((await successorRead.json()).data.customAttachment).toEqual(
        projection,
      );
      expect(await snapshot()).toEqual(before);
      expect(
        await client`SELECT id FROM creative_custom_source_attachments WHERE workspace_id=${scope.id}`,
      ).toHaveLength(1);
      expect(
        await client`SELECT id FROM identity_audit_events WHERE workspace_id=${scope.id} AND action='creative.custom_attachment.created'`,
      ).toHaveLength(1);
    }
    it.each(customAttachmentCases)(
      "attaches a finalized Pilot $inspection.kind to a saved Custom draft through the mounted route",
      assertMountedCustomAttachment,
    );
    it("preflights the pilot prefix before locking existing upload evidence on same-key replay", async () => {
      const scope = await workspace();
      const idempotencyKey = randomUUID();
      const resumedToken = "native-pilot-upload-token-resumed";
      const resume = vi.fn(
        async (
          input: Parameters<PrivateObjectStoragePort["begin"]>[0] & {
            objectKey: string;
            multipartUploadId: string;
          },
        ) => ({
          objectKey: input.objectKey,
          multipartUploadId: input.multipartUploadId,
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
          uploadToken: resumedToken,
          uploadTokenHash: createHash("sha256")
            .update(resumedToken)
            .digest("hex"),
        }),
      );
      const uploadStorage = Object.assign(storage(), { resume });
      const beginStorage = vi.spyOn(uploadStorage, "begin");
      const handlers = createMediaHandlers({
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
        media: { storage: uploadStorage, probe },
        mediaRepository: createPostgresMediaUploadRepository,
        setRepository: () => {
          throw new Error("unused");
        },
        personaRepository: () => {
          throw new Error("unused");
        },
      });
      const firstResponse = await handlers.uploads.POST(
        scope.request(
          "uploads",
          { context: "product_image", declaredBytes: 10 },
          { "Idempotency-Key": idempotencyKey },
        ),
      );
      expect(firstResponse.status).toBe(201);
      const firstSession = (await firstResponse.json()).data;

      const observer = postgres(nativeUrl!, {
        max: 1,
        connection: {
          search_path: `${namespace},public`,
          application_name: `${namespace}_observer`,
        },
      });
      const prefixLocker = postgres(nativeUrl!, {
        max: 1,
        connection: {
          search_path: `${namespace},public`,
          application_name: `${namespace}_prefix_locker`,
        },
      });
      let releasePrefix!: () => void;
      let markPrefixAcquired!: () => void;
      const prefixHeld = new Promise<void>((resolve) => {
        releasePrefix = resolve;
      });
      const prefixAcquired = new Promise<void>((resolve) => {
        markPrefixAcquired = resolve;
      });
      let lockerTransaction: Promise<unknown> | undefined;
      let retryPromise: Promise<Response> | undefined;
      let scenarioFailure: unknown;
      let cleanupFailure: unknown;
      let scenarioFailed = false;
      let cleanupFailed = false;
      try {
        const [lockerIdentity] = await prefixLocker.unsafe<{ pid: number }[]>(
          "SELECT pg_backend_pid()::int AS pid",
        );
        const lockerPid = lockerIdentity.pid;
        const activeLockerTransaction = prefixLocker.begin(async (tx) => {
          const [grant] = await tx.unsafe<{ id: string }[]>(
            "SELECT id FROM billing_pilot_grants WHERE workspace_id=$1",
            [scope.id],
          );
          if (!grant) throw new Error("The enrolled pilot grant disappeared.");
          await tx.unsafe(
            "SELECT id FROM billing_pilot_grants WHERE id=$1 FOR UPDATE",
            [grant.id],
          );
          await tx.unsafe(
            "SELECT grant_id,meter FROM billing_pilot_usage WHERE grant_id=$1 AND workspace_id=$2 ORDER BY meter FOR UPDATE",
            [grant.id, scope.id],
          );
          markPrefixAcquired();
          await prefixHeld;
        });
        lockerTransaction = activeLockerTransaction;
        await withTimeout(
          Promise.race([
            prefixAcquired,
            activeLockerTransaction.then(() => {
              throw new Error(
                "Native pilot prefix transaction exited before acquiring its lock.",
              );
            }),
          ]),
          5_000,
          "Native fixture did not acquire the pilot grant and usage locks.",
        );

        const activeRetry = handlers.uploads.POST(
          scope.request(
            "uploads",
            { context: "product_image", declaredBytes: 10 },
            { "Idempotency-Key": idempotencyKey },
          ),
        );
        retryPromise = activeRetry;
        void activeRetry.catch(() => undefined);
        const deadline = Date.now() + 5_000;
        let blockedPid: number | undefined;
        while (Date.now() < deadline && blockedPid === undefined) {
          const waiters = await observer.unsafe<
            { pid: number; query: string; blocking_pids: number[] }[]
          >(
            "SELECT pid,query,pg_blocking_pids(pid) AS blocking_pids FROM pg_stat_activity WHERE datname=current_database() AND application_name=$1 AND wait_event_type='Lock'",
            [requestApplicationName],
          );
          const blocked = waiters.find((waiter) =>
            waiter.blocking_pids.includes(lockerPid),
          );
          if (blocked) {
            expect(blocked.query.toLowerCase()).toContain(
              "billing_pilot_grants",
            );
            blockedPid = blocked.pid;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(blockedPid).toBeDefined();

        await observer.begin(async (tx) => {
          await tx`SELECT id FROM creative_media WHERE id=${firstSession.uploadId} FOR UPDATE NOWAIT`;
        });
        releasePrefix();
        await withTimeout(
          activeLockerTransaction,
          5_000,
          "Native pilot prefix lock did not release.",
        );
        const resumedResponse = await withTimeout(
          activeRetry,
          5_000,
          "Same-key pilot retry did not resume.",
        );
        expect(resumedResponse.status).toBe(200);
        const resumedSession = (await resumedResponse.json()).data;
        expect(resumedSession.uploadId).toBe(firstSession.uploadId);
        expect(resumedSession.uploadToken).toBe(resumedToken);
        expect(resumedSession.uploadToken).not.toBe(firstSession.uploadToken);
        expect(beginStorage).toHaveBeenCalledTimes(1);
        expect(resume).toHaveBeenCalledTimes(1);
        expect(resume).toHaveBeenCalledWith(
          expect.objectContaining({
            objectKey: `creative/private/${scope.id}/uploads/${firstSession.uploadId}`,
            multipartUploadId: "fixture-multipart",
          }),
        );
        const mediaRows =
          await client`SELECT id,reservation_id,quota_ledger_family,multipart_upload_id FROM creative_media WHERE workspace_id=${scope.id}`;
        expect(mediaRows).toMatchObject([
          {
            id: firstSession.uploadId,
            reservation_id: expect.any(String),
            quota_ledger_family: "pilot",
            multipart_upload_id: "fixture-multipart",
          },
        ]);
        expect(
          await client`SELECT id FROM billing_pilot_reservations WHERE workspace_id=${scope.id} AND idempotency_key=${`creative:upload:${firstSession.uploadId}`}`,
        ).toHaveLength(1);
        expect(
          await client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} AND meter='storage.bytes'`,
        ).toEqual([{ used: "0", held: "10" }]);
        expect(
          await client`SELECT id FROM identity_audit_events WHERE workspace_id=${scope.id} AND action='creative.media.upload.begin' AND target_id=${firstSession.uploadId}`,
        ).toHaveLength(1);
      } catch (error: unknown) {
        scenarioFailure = error;
        scenarioFailed = true;
      } finally {
        releasePrefix();
        try {
          const cleanup = await Promise.allSettled([
            ...(lockerTransaction
              ? [
                  withTimeout(
                    lockerTransaction.catch(() => undefined),
                    5_000,
                    "Native pilot prefix locker cleanup timed out.",
                  ),
                ]
              : []),
            ...(retryPromise
              ? [
                  withTimeout(
                    retryPromise.catch(() => undefined),
                    5_000,
                    "Native pilot retry cleanup timed out.",
                  ),
                ]
              : []),
          ]);
          const failure = cleanup.find(
            (result) => result.status === "rejected",
          );
          if (failure?.status === "rejected") {
            cleanupFailure = failure.reason;
            cleanupFailed = true;
          }
        } catch (error: unknown) {
          cleanupFailure = error;
          cleanupFailed = true;
        }
        try {
          const closed = await Promise.allSettled([
            prefixLocker.end({ timeout: 2 }),
            observer.end({ timeout: 2 }),
          ]);
          const closeFailure = closed.find(
            (result) => result.status === "rejected",
          );
          if (!cleanupFailed && closeFailure?.status === "rejected") {
            cleanupFailure = closeFailure.reason;
            cleanupFailed = true;
          }
        } catch (error: unknown) {
          if (!cleanupFailed) {
            cleanupFailure = error;
            cleanupFailed = true;
          }
        }
      }
      if (scenarioFailed && cleanupFailed) {
        throw new AggregateError(
          [scenarioFailure, cleanupFailure],
          "Native pilot replay failed and cleanup also failed.",
        );
      }
      if (scenarioFailed) throw scenarioFailure;
      if (cleanupFailed) throw cleanupFailure;
    });

    it("does not turn missing commercial authority into a pilot grant or fallback hold", async () => {
      const scope = await workspace(false),
        id = randomUUID();
      await client`INSERT INTO creative_media(id,workspace_id,created_by,object_key,context,declared_bytes,expires_at) VALUES(${id},${scope.id},${scope.actorId},${`creative/private/${scope.id}/uploads/${id}`},'library',10,now()+interval '1 day')`;
      await expect(
        scope.quota.reserve({
          workspaceId: scope.id,
          actorId: scope.actorId,
          reservationKey: `creative:upload:${id}`,
          bytes: 10,
        }),
      ).rejects.toThrow();
      expect(
        await client`SELECT id FROM billing_pilot_grants WHERE workspace_id=${scope.id}`,
      ).toHaveLength(0);
      expect(
        await client`SELECT id FROM billing_pilot_reservations WHERE workspace_id=${scope.id}`,
      ).toHaveLength(0);
      expect(
        await client`SELECT quota_ledger_family,reservation_id FROM creative_media WHERE id=${id}`,
      ).toEqual([{ quota_ledger_family: null, reservation_id: null }]);
    });
    it.each([201, 10001])(
      "scans %i real rows and rolls back unresolved opening enrollment",
      async (count) => {
        const scope = await workspace(false);
        await client`INSERT INTO creative_media(id,workspace_id,created_by,object_key,context,declared_bytes,expires_at) SELECT id,${scope.id},${scope.actorId},'creative/private/'||${scope.id}||'/uploads/'||id::text,'library',10,now()+interval '1 day' FROM (SELECT gen_random_uuid() id FROM generate_series(1,${count})) objects`;
        await expect(
          enrollWorkspaceOwnerInFreePilot(scope.actor, scope.id, randomUUID()),
        ).rejects.toThrow();
        expect(
          await client`SELECT id FROM billing_pilot_grants WHERE workspace_id=${scope.id}`,
        ).toHaveLength(0);
        expect(
          await client`SELECT id FROM identity_operations WHERE result_workspace_id=${scope.id}`,
        ).toHaveLength(0);
        expect(
          await client`SELECT workspace_id FROM billing_pilot_actor_slots WHERE workspace_id=${scope.id}`,
        ).toHaveLength(0);
      },
    );
    it("recovers verified capture with fresh Identity and retains unknown-delete bytes after revocation", async () => {
      const scope = await workspace();
      const storageUpdatedAt = "2099-01-01T00:00:00Z";
      await client`UPDATE billing_pilot_usage
        SET updated_at=${storageUpdatedAt}::timestamptz,version=version+1
        WHERE workspace_id=${scope.id} AND meter='storage.bytes'`;
      const upload = await intent(scope);
      await client`UPDATE creative_media SET status='validating',quota_state='commit_pending',upload_state='quota_commit_pending',byte_size=10,mime='image/png',checksum_sha256=${"a".repeat(64)},storage_version='verified-object',multipart_state='complete' WHERE id=${upload.id}`;
      const runner = createMediaRecoveryRunner({
        repository: recovery(),
        storage: storage(),
        probe,
      });
      expect(await runner.run()).toMatchObject({ ready: 1 });
      expect(
        await client`SELECT status FROM creative_media WHERE id=${upload.id}`,
      ).toEqual([{ status: "ready" }]);
      const committed = await intent(scope);
      await client`UPDATE creative_media SET status='validating',quota_state='commit_pending',upload_state='quota_commit_pending',byte_size=10,mime='image/png',checksum_sha256=${"b".repeat(64)},storage_version='committed-before-ready',multipart_state='complete' WHERE id=${committed.id}`;
      await scope.quota.commit(committed.reservationId, 10);
      const abandoned = await intent(scope);
      await client`UPDATE creative_media SET quota_state='reserved' WHERE id=${abandoned.id}`;
      const successor = randomUUID();
      await client`INSERT INTO users(id,email) VALUES(${successor},${`${successor}@fixture.invalid`})`;
      await client.begin(async (tx) => {
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${scope.id},${successor})`;
        await tx`UPDATE identity_workspaces SET owner_user_id=${successor} WHERE id=${scope.id}`;
        await tx`DELETE FROM identity_memberships WHERE workspace_id=${scope.id} AND user_id=${scope.actorId}`;
      });
      await client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=now() WHERE workspace_id=${scope.id}`;
      expect(await runner.run()).toMatchObject({ cleaned: 0, deferred: 2 });
      expect(
        await client`SELECT held::text,used::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} AND meter='storage.bytes'`,
      ).toEqual([{ held: "10", used: "20" }]);
      await client`UPDATE creative_media SET recovery_lease_until=clock_timestamp()-interval '1 second' WHERE id IN (${abandoned.id},${committed.id})`;
      await expect(
        scope.quota.commit(committed.reservationId, 10),
      ).rejects.toThrow();
      const cleanup = createMediaRecoveryRunner({
        repository: recovery(),
        storage: storage("fixture-delete-receipt"),
        probe,
      });
      expect(await cleanup.run()).toMatchObject({ cleaned: 2 });
      expect(
        await client`SELECT held::text,used::text,
          updated_at=${storageUpdatedAt}::timestamptz AS timestamp_preserved
          FROM billing_pilot_usage WHERE workspace_id=${scope.id} AND meter='storage.bytes'`,
      ).toEqual([{ held: "0", used: "10", timestamp_preserved: true }]);
      expect(
        await client`SELECT requested::text,committed::text,held::text,released::text FROM billing_pilot_reservation_lines WHERE reservation_id=${committed.reservationId}`,
      ).toEqual([
        { requested: "10", committed: "10", held: "0", released: "0" },
      ]);
      expect(
        await client`SELECT kind FROM billing_pilot_storage_effects WHERE media_id=${committed.id} ORDER BY created_at,id`,
      ).toHaveLength(3);
      expect(
        await client`SELECT quota_state FROM creative_media WHERE id=${committed.id}`,
      ).toEqual([{ quota_state: "deleted" }]);
    });
    it("rechecks the database lease clock after a real workspace lock wait", async () => {
      const scope = await workspace(),
        upload = await intent(scope),
        leaseToken = randomUUID();
      await client`UPDATE creative_media SET status='validating',quota_state='commit_pending',upload_state='quota_commit_pending',byte_size=10,mime='image/png',checksum_sha256=${"a".repeat(64)},storage_version='verified-object',multipart_state='complete',recovery_lease_token=${leaseToken},recovery_fence=1,recovery_lease_until=clock_timestamp()+interval '300 milliseconds' WHERE id=${upload.id}`;
      await expect(
        db.transaction((tx) =>
          getPilotStorageComposition().storageQuota.captureRecovery(
            tx,
            serviceCapabilityForCli("creative.jobs.run"),
            {
              workspaceId: scope.id,
              mediaId: upload.id,
              leaseToken,
              fenceVersion: 2,
            },
          ),
        ),
      ).rejects.toThrow("evidence is unavailable");
      let release: () => void = () => {};
      let locked: () => void = () => {};
      const waiting = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const blocker = client.begin(async (tx) => {
        await tx`SELECT id FROM identity_workspaces WHERE id=${scope.id} FOR UPDATE`;
        locked();
        await gate;
      });
      await waiting;
      const attempt = db.transaction((tx) =>
        getPilotStorageComposition().storageQuota.captureRecovery(
          tx,
          serviceCapabilityForCli("creative.jobs.run"),
          {
            workspaceId: scope.id,
            mediaId: upload.id,
            leaseToken,
            fenceVersion: 1,
          },
        ),
      );
      const rejected = expect(attempt).rejects.toThrow(
        "evidence is unavailable",
      );
      await new Promise((resolve) => setTimeout(resolve, 450));
      release();
      await blocker;
      await rejected;
      expect(
        await client`SELECT held::text,used::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} AND meter='storage.bytes'`,
      ).toEqual([{ held: "10", used: "0" }]);
      expect(
        await client`SELECT kind FROM billing_pilot_storage_effects WHERE media_id=${upload.id}`,
      ).toEqual([{ kind: "hold" }]);
    });
    it("rolls back terminal ledger effects when the actual database lease expires during the audit", async () => {
      const scope = await workspace(),
        upload = await intent(scope);
      await client`UPDATE creative_media SET quota_state='reserved',status='rejected',upload_state='cleanup_pending' WHERE id=${upload.id}`;
      await client.unsafe(
        `CREATE FUNCTION ${namespace}.delay_terminal_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='creative.media.quota_terminal' AND NEW.target_id='${upload.id}' THEN PERFORM pg_sleep(0.7); END IF; RETURN NEW; END; $$; CREATE TRIGGER delay_terminal_audit BEFORE INSERT ON identity_audit_events FOR EACH ROW EXECUTE FUNCTION ${namespace}.delay_terminal_audit()`,
      );
      const [clock] = await client<
        { time: string }[]
      >`SELECT clock_timestamp()::text AS time`;
      const runner = createMediaRecoveryRunner({
        repository: recovery(),
        storage: storage("fixture-delayed-audit-delete"),
        probe,
        now: () => new Date(Date.parse(clock.time) - 119500),
      });
      try {
        expect(await runner.run()).toMatchObject({ cleaned: 0, failed: 1 });
        expect(
          await client`SELECT held::text,used::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} AND meter='storage.bytes'`,
        ).toEqual([{ held: "10", used: "0" }]);
        expect(
          await client`SELECT kind FROM billing_pilot_storage_effects WHERE media_id=${upload.id}`,
        ).toEqual([{ kind: "hold" }]);
        expect(
          await client`SELECT id FROM identity_audit_events WHERE target_id=${upload.id} AND action='creative.media.quota_terminal'`,
        ).toHaveLength(0);
      } finally {
        await client.unsafe(
          `DROP TRIGGER delay_terminal_audit ON identity_audit_events; DROP FUNCTION ${namespace}.delay_terminal_audit()`,
        );
      }
    });
    it("rolls back exact provider cleanup when its final audit loses the lease fence", async () => {
      const scope = await workspace(),
        upload = await intent(scope);
      await client`UPDATE creative_media SET quota_state='reserved',status='rejected',upload_state='cleanup_pending' WHERE id=${upload.id}`;
      await client.unsafe(
        `CREATE FUNCTION ${namespace}.lose_terminal_fence() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='creative.media.quota_terminal' AND NEW.target_id='${upload.id}' THEN UPDATE creative_media SET recovery_fence=recovery_fence+1 WHERE id='${upload.id}'; END IF; RETURN NEW; END; $$; CREATE TRIGGER lose_terminal_fence BEFORE INSERT ON identity_audit_events FOR EACH ROW EXECUTE FUNCTION ${namespace}.lose_terminal_fence()`,
      );
      const runner = createMediaRecoveryRunner({
        repository: recovery(),
        storage: storage("fixture-final-fence-delete"),
        probe,
      });
      try {
        expect(await runner.run()).toMatchObject({ failed: 1 });
        expect(
          await client`SELECT held::text,used::text FROM billing_pilot_usage WHERE workspace_id=${scope.id} AND meter='storage.bytes'`,
        ).toEqual([{ held: "10", used: "0" }]);
        expect(
          await client`SELECT kind FROM billing_pilot_storage_effects WHERE media_id=${upload.id}`,
        ).toEqual([{ kind: "hold" }]);
        expect(
          await client`SELECT id FROM identity_audit_events WHERE target_id=${upload.id} AND action='creative.media.quota_terminal'`,
        ).toHaveLength(0);
        expect(
          await client`SELECT outcome FROM creative_media_effects WHERE media_id=${upload.id} AND effect_kind='delete'`,
        ).toEqual([{ outcome: "deleted" }]);
      } finally {
        await client.unsafe(
          `DROP TRIGGER lose_terminal_fence ON identity_audit_events; DROP FUNCTION ${namespace}.lose_terminal_fence()`,
        );
      }
    });
  },
);
