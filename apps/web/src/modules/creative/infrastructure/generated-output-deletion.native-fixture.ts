import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { S3ClientConfig } from "@aws-sdk/client-s3";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { expect } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { beginPilotEnrollmentInTransaction } from "@/modules/billing/application/pilot-service";
import {
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "@/modules/billing/domain/pilot-policy";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import {
  grantPilotWorkspaceInTransaction,
  installPilotPolicyInTransaction,
} from "@/modules/billing/infrastructure/pilot-repository";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import { userId, workspaceId } from "@/modules/identity/domain/ids";
import { creativeDeletionNativeTarget } from "@/test/creative-deletion-native-target";
import type { CreativeTransaction } from "../domain/contracts";
import { createMediaHandlers } from "../presentation/media-handlers";
import { appendCreativeAudit } from "./audit";
import { creativeSqlRows, creativeSqlStatement } from "./drizzle-sql-bridge";
import { createCreativePilotStorageOpeningCollector } from "./media/pilot-storage-opening";
import { createPostgresMediaUploadRepository } from "./media/postgres-media-repository";
import { createR2GeneratedOutputStorage } from "./media/r2-generated-output-storage";
import { createRequestMediaQuota } from "./media/request-media-quota";
import { OPENAI_BRAND_IMAGE_RESPONSES_MODEL } from "./providers/openai-brand-image-reference";
import { sharedCreativeIdentity } from "./shared-identity";

export const deletionOrigin = "https://creative-deletion.test.invalid";
export const controlledModelVersion = "c".repeat(64);
export const deletionServiceToken =
  "creative-deletion-owned-native-service-token-000000";
export function assertDeletionTestTarget(raw: string) {
  const url = new URL(raw);
  const identity = (value: string) => {
    const u = new URL(value);
    return `${["localhost", "[::1]"].includes(u.hostname) ? "127.0.0.1" : u.hostname}:${u.port || "5432"}${u.pathname}`;
  };
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    !/^\/test_[a-zA-Z0-9_]+$/.test(url.pathname) ||
    [process.env.DATABASE_URL, process.env.DATABASE_URL_UNPOOLED].some(
      (value) => value && identity(value) === identity(raw),
    )
  )
    throw new Error(
      "Creative deletion native suite requires an explicit isolated loopback test_* database distinct from application URLs.",
    );
  return raw;
}

/** Same registered SQL as the app, schema-qualified into an owned namespace.
 * Root separately runs the guarded CLI fresh/rerun/upgrade/parity. This fixture
 * does not claim namespace adaptation is that unmodified public-schema proof. */
export async function createDeletionNativeDatabase(raw: string) {
  const nativeTarget = creativeDeletionNativeTarget(raw);
  const namespace = `creative_deletion_${randomUUID().replaceAll("-", "")}`;
  const client = postgres(assertDeletionTestTarget(raw), {
    max: 5,
    connect_timeout: 5,
    idle_timeout: 5,
    connection: {
      search_path: `${namespace},public`,
      statement_timeout: 15_000,
      idle_in_transaction_session_timeout: 15_000,
    },
    onnotice() {},
  });
  let owned = false;
  try {
    const [identity] =
      await client`SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,current_database() AS database,current_user AS role,host(inet_server_addr()) AS address,inet_server_port() AS port,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`;
    nativeTarget.assertIdentity(
      identity as Parameters<typeof nativeTarget.assertIdentity>[0],
    );
    const extensions = await client<
      { extname: string; extversion: string; nspname: string }[]
    >`SELECT e.extname,e.extversion,n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname IN('vector','pgcrypto')`;
    nativeTarget.assertExtensions(
      extensions as Parameters<typeof nativeTarget.assertExtensions>[0],
    );
    console.info(
      "ATTESTED deletion native allocation",
      JSON.stringify(identity),
      "extensions",
      JSON.stringify(extensions),
    );
    await client.unsafe(`CREATE SCHEMA ${namespace}`);
    owned = true;
    console.info("CREATED owned deletion namespace", namespace);
    const folder = fileURLToPath(
      new URL("../../../../drizzle/", import.meta.url),
    );
    const journal = JSON.parse(
      await readFile(`${folder}/meta/_journal.json`, "utf8"),
    ) as { entries: { tag: string }[] };
    expect(journal.entries.length).toBeGreaterThanOrEqual(44);
    expect(journal.entries[37]?.tag).toBe(
      "0051_tiktok_generated_distribution_revision",
    );
    expect(journal.entries[43]?.tag).toBe(
      "0057_pilot_planning_relay_brand_context",
    );
    for (const entry of journal.entries) {
      const sql = (await readFile(`${folder}/${entry.tag}.sql`, "utf8"))
        .replace(
          /CREATE EXTENSION IF NOT EXISTS (?:vector|pgcrypto);/g,
          "-- Extension already installed and independently attested; fixture never writes public extensions.",
        )
        .replaceAll('"public".', `"${namespace}".`)
        .replaceAll("public.", `${namespace}.`);
      await client.unsafe(sql);
    }
    const database = drizzle(client, { schema }) as unknown as AppDb;
    await database.transaction((tx) => installPilotPolicyInTransaction(tx));
    return {
      client,
      database,
      namespace,
      async close() {
        try {
          await client.unsafe(`DROP SCHEMA ${namespace} CASCADE`);
          const [row] =
            await client`SELECT to_regnamespace(${namespace}) AS owned`;
          expect(row?.owned).toBeNull();
          console.info("CLEANUP owned deletion namespace absent", namespace);
        } finally {
          await client.end({ timeout: 5 });
        }
      },
    };
  } catch (error) {
    try {
      if (owned) await client.unsafe(`DROP SCHEMA ${namespace} CASCADE`);
    } finally {
      await client.end({ timeout: 5 });
    }
    throw error;
  }
}
export type DeletionDatabase = Awaited<
  ReturnType<typeof createDeletionNativeDatabase>
>;
export async function createDeletionWorkspace(
  db: DeletionDatabase,
  member?: Actor,
) {
  const actor =
    member ??
    ({
      userId: userId(randomUUID()),
      clerkUserId: `deletion-${randomUUID()}`,
      sessionId: "owned-deletion-native",
    } as Actor);
  if (!member)
    await db.client`INSERT INTO users(id,email,clerk_user_id) VALUES(${actor.userId},${`${actor.userId}@deletion.invalid`},${actor.clerkUserId})`;
  const id = workspaceId(randomUUID());
  await db.client.begin(async (tx) => {
    await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${id},'Owned deletion test',${actor.userId})`;
    await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${id},${actor.userId})`;
  });
  await db.database.transaction(async (tx) => {
    const enrollment = await beginPilotEnrollmentInTransaction(tx, actor);
    const context = await requireWorkspaceInTransaction(tx, actor, id, "owner");
    const operationId = randomUUID();
    await recordPilotOwnerEnrollmentIntentInTransaction(
      tx,
      actor,
      id,
      operationId,
      {
        policyVersion: PILOT_POLICY_VERSION,
        policyHash: PILOT_POLICY_HASH,
        disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
      },
    );
    await grantPilotWorkspaceInTransaction(
      tx,
      context,
      { source: "owner_enrollment", operationId },
      enrollment,
      { "storage.bytes": createCreativePilotStorageOpeningCollector() },
    );
  });
  return { actor, id };
}
export type DeletionWorkspace = Awaited<
  ReturnType<typeof createDeletionWorkspace>
>;
export async function creativeTransaction(
  tx: AppTx,
  f: DeletionWorkspace,
): Promise<CreativeTransaction> {
  const context = await requireWorkspaceInTransaction(
    tx,
    f.actor,
    f.id,
    "member",
  );
  return {
    appTx: tx,
    workspaceContext: context,
    unsafe: async <T extends Record<string, unknown>>(
      query: string,
      values: readonly unknown[] = [],
    ) =>
      creativeSqlRows<T>(await tx.execute(creativeSqlStatement(query, values))),
    audit: (event) =>
      appendCreativeAudit(tx, {
        ...event,
        workspaceId: f.id,
        actorId: f.actor.userId,
      }),
  };
}

/** Real provider/R2 adapters use only these controlled transports. Synthetic
 * bytes and a controlled probe do not establish live decoder/provider safety. */
export function createDeletionTransport() {
  const image = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const video = new Uint8Array([
    0, 0, 0, 20, 102, 116, 121, 112, 109, 112, 52, 50,
  ]);
  const providerRequests: { url: string; method: string }[] = [];
  const storageRequests: { method: string; path: string }[] = [];
  const responses = new Map<string, Record<string, unknown>>();
  const objects = new Map<
    string,
    { bytes: Uint8Array; headers: Record<string, string> }
  >();
  let loseDeleteAck = false;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input),
      method = init?.method ?? "GET";
    providerRequests.push({ url, method });
    if (url === "https://api.openai.com/v1/responses" && method === "POST") {
      const body = JSON.parse(String(init?.body)),
        id = `resp_${randomUUID().replaceAll("-", "")}`;
      const result = {
        id,
        model: OPENAI_BRAND_IMAGE_RESPONSES_MODEL,
        status: "completed",
        background: true,
        store: true,
        max_output_tokens: 512,
        max_tool_calls: 1,
        tool_choice: body.tool_choice,
        tools: body.tools,
        metadata: body.metadata,
        output: [
          {
            type: "image_generation_call",
            id: `ig_${randomUUID().replaceAll("-", "")}`,
            status: "completed",
            action: body.metadata.creative_action,
            result: Buffer.from(image).toString("base64"),
          },
        ],
      };
      responses.set(`${url}/${id}`, result);
      return Response.json(result);
    }
    if (
      url === "https://api.replicate.com/v1/predictions" &&
      method === "POST"
    ) {
      const id = `prediction-${randomUUID()}`;
      const result = {
        id,
        version: controlledModelVersion,
        status: "succeeded",
        output: "https://test.replicate.delivery/deletion-video.mp4",
      };
      responses.set(`${url}/${id}`, result);
      return Response.json(result);
    }
    if (method === "GET" && responses.has(url))
      return Response.json(responses.get(url));
    if (
      url === "https://test.replicate.delivery/deletion-video.mp4" &&
      method === "GET"
    )
      return new Response(video, { headers: { "content-type": "video/mp4" } });
    throw new Error(`Unexpected controlled provider request ${method} ${url}`);
  };
  const handler = {
    async handle(request: {
      method: string;
      path: string;
      headers: Record<string, string>;
      body?: Uint8Array;
    }) {
      const { method, path } = request;
      storageRequests.push({ method, path });
      const reply = (
        statusCode: number,
        headers: Record<string, string> = {},
        bytes?: Uint8Array,
      ) => ({
        response: {
          statusCode,
          headers,
          body: Readable.from(bytes ? [bytes] : []),
        },
      });
      if (method === "PUT") {
        if (!(request.body instanceof Uint8Array))
          throw new Error("Unexpected non-byte SDK PUT body");
        objects.set(path, {
          bytes: new Uint8Array(request.body),
          headers: { ...request.headers },
        });
        return reply(200, {
          "x-amz-request-id": randomUUID(),
          etag: '"controlled-deletion-etag"',
        });
      }
      if (method === "DELETE") {
        objects.delete(path);
        if (loseDeleteAck)
          throw new Error(
            "Controlled lost DELETE response after physical removal",
          );
        return reply(200, { "x-amz-request-id": randomUUID() });
      }
      const object = objects.get(path);
      if (!object)
        return reply(
          404,
          {
            "x-amz-request-id": randomUUID(),
            "content-type": "application/xml",
          },
          Buffer.from("<Error><Code>NoSuchKey</Code></Error>"),
        );
      if (method === "HEAD" || method === "GET")
        return reply(
          200,
          {
            "x-amz-request-id": randomUUID(),
            etag: '"controlled-deletion-etag"',
            "content-length": String(object.bytes.length),
            "content-type":
              object.headers["content-type"] ?? "application/octet-stream",
            ...Object.fromEntries(
              Object.entries(object.headers).filter(([key]) =>
                key.startsWith("x-amz-meta-"),
              ),
            ),
          },
          method === "GET" ? object.bytes : undefined,
        );
      throw new Error(`Unexpected controlled R2 method ${method}`);
    },
    destroy() {},
  };
  return {
    fetch: fetchImpl,
    providerRequests,
    storageRequests,
    loseDeleteAck() {
      loseDeleteAck = true;
    },
    objects,
    storage: createR2GeneratedOutputStorage({
      accountId: "a".repeat(32),
      bucket: "owned-deletion-native",
      accessKeyId: "controlled-access",
      secretAccessKey: "controlled-secret",
      sessionSecret: "0123456789abcdef0123456789abcdef",
      requestHandler: handler as S3ClientConfig["requestHandler"],
    }),
  };
}
export function mutationRequest(
  f: DeletionWorkspace,
  path: string,
  body: unknown,
  key = randomUUID(),
  method = "POST",
) {
  return new Request(
    `${deletionOrigin}/api/workspaces/${f.id}/creative/${path}`,
    {
      method,
      headers: {
        origin: deletionOrigin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(body),
    },
  );
}

export const nativeBrandReferenceBytes = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aE2kAAAAASUVORK5CYII=",
  "base64",
);
const brandReferenceObjectVersion = "native-deletion-brand-reference-v1";
export async function uploadDeletionBrandReference(
  db: DeletionDatabase,
  f: DeletionWorkspace,
) {
  const { id } = f;
  const connection = db.client;
  const billing = createBillingConsumerRuntime({});
  const unused = async (): Promise<never> => {
    throw new Error("Unused Brand reference storage operation");
  };
  const uploadToken = "native-brand-reference-upload-token";
  const objectKey = (uploadId: string) =>
    `creative/private/${id}/uploads/${uploadId}`;
  const handlers = createMediaHandlers({
    identity: sharedCreativeIdentity,
    quotaForRequest: (request) =>
      createRequestMediaQuota({
        request,
        identity: sharedCreativeIdentity,
        billing,
      }),
    mediaRepository: createPostgresMediaUploadRepository,
    setRepository: () => {
      throw new Error("Unused media set repository");
    },
    personaRepository: () => {
      throw new Error("Unused persona repository");
    },
    logError(error) {
      throw error;
    },
    media: {
      storage: {
        issueRead: unused,
        putImmutable: unused,
        immutableKey: () => {
          throw new Error("Unused immutable key");
        },
        readImmutable: unused,
        readRange: unused,
        readRangeImmutable: unused,
        recoverMultipart: unused,
        remove: unused,
        uploadKey: ({ uploadId }) => objectKey(uploadId),
        async begin({ uploadId }) {
          return {
            objectKey: objectKey(uploadId),
            multipartUploadId: "native-brand-reference-multipart",
            partSize: 8_388_608,
            expectedParts: 1,
            parts: [
              {
                partNumber: 1,
                url: "https://storage.test.invalid/part",
                headers: {},
              },
            ],
            storageOrigin: "https://storage.test.invalid",
            uploadToken,
            uploadTokenHash: createHash("sha256")
              .update(uploadToken)
              .digest("hex"),
          };
        },
        async sealAndReadForVerification() {
          return {
            bytes: nativeBrandReferenceBytes,
            objectVersion: brandReferenceObjectVersion,
          };
        },
      },
      probe: {
        async inspect() {
          return { kind: "image", mime: "image/png", width: 1, height: 1 };
        },
      },
    },
  });
  function request(path: string, body: unknown) {
    return new Request(
      `${deletionOrigin}/api/workspaces/${id}/creative/${path}`,
      {
        method: "POST",
        headers: {
          origin: deletionOrigin,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          "Idempotency-Key": randomUUID(),
        },
        body: JSON.stringify(body),
      },
    );
  }
  const begin = await handlers.uploads.POST(
    request("uploads", {
      context: "library",
      declaredBytes: nativeBrandReferenceBytes.byteLength,
    }),
  );
  expect(begin.status, JSON.stringify(await begin.clone().json())).toBe(201);
  const session: { uploadId: string; uploadToken: string } = (
    await begin.json()
  ).data;
  const finalized = await handlers.finalize.POST(
    request(`media/${session.uploadId}/finalize`, {
      uploadToken: session.uploadToken,
      parts: [{ partNumber: 1, etag: "fixture-etag-0123456789" }],
    }),
    { params: Promise.resolve({ mediaId: session.uploadId }) },
  );
  expect(finalized.status, JSON.stringify(await finalized.clone().json())).toBe(
    200,
  );
  const [asset] = await connection`
        SELECT version::text, object_key, storage_version FROM creative_media
        WHERE workspace_id=${id} AND id=${session.uploadId} AND status='ready'
      `;
  if (!asset) throw new Error("Brand reference upload did not become ready");
  expect(asset).toMatchObject({
    object_key: objectKey(session.uploadId),
    storage_version: brandReferenceObjectVersion,
  });
  const brandRequest = (path: string, body: unknown, method: string) =>
    new Request(`${deletionOrigin}/api/brand/${id}/${path}`, {
      method,
      headers: {
        origin: deletionOrigin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify(body),
    });
  const profileRoute = await import(
    "@/app/api/brand/[workspaceId]/profile/route"
  );
  const profile = await profileRoute.PATCH(
    brandRequest(
      "profile",
      { expectedRevision: 0, patch: { name: "Deletion native Brand" } },
      "PATCH",
    ),
    { params: Promise.resolve({ workspaceId: id }) },
  );
  expect(profile.status, await profile.clone().text()).toBe(200);
  const mediaRoute = await import("@/app/api/brand/[workspaceId]/media/route");
  const linked = await mediaRoute.POST(
    brandRequest(
      "media",
      {
        expectedRevision: 1,
        usage: "general_photo",
        assets: [
          {
            assetId: session.uploadId,
            expectedAssetVersion: String(asset.version),
          },
        ],
      },
      "POST",
    ),
    { params: Promise.resolve({ workspaceId: id }) },
  );
  expect(linked.status, await linked.clone().text()).toBe(200);
  return {
    assetId: session.uploadId,
    version: String(asset.version),
    brandRevision: "2",
    retainedBytes: nativeBrandReferenceBytes.length,
    objectKey: objectKey(session.uploadId),
  };
}
