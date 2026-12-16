/** Actual free-Pilot generation/OAuth producers; no stored positive proofs are seeded. */
import { randomBytes, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { S3Client } from "@aws-sdk/client-s3";
import { expect, vi } from "vitest";
import { requireActor } from "@/lib/auth/actor";
import {
  createDeletionTransport,
  createDeletionWorkspace,
  type DeletionDatabase,
  deletionOrigin,
  deletionServiceToken,
  mutationRequest,
} from "@/modules/creative/infrastructure/generated-output-deletion.native-fixture";
import { createDefaultPilotOAuthConnections } from "./pilot-oauth-runtime";
export const linkedCaption =
  "Owned generated title\nOriginal unchanged caption";
export function configureLinkedWorkflow() {
  vi.stubEnv(
    "DATABASE_URL",
    "postgresql://fixture:fixture@127.0.0.1:1/unreachable_placeholder",
  );
  vi.stubEnv("APP_ORIGIN", deletionOrigin);
  vi.stubEnv("INTERNAL_JOB_TOKEN", deletionServiceToken);
  vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run,publishing.jobs.run");
  vi.stubEnv("GOOGLE_CLIENT_ID", "owned-linked-client");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "owned-linked-secret");
  vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "linked-v1");
  vi.stubEnv(
    "PUBLISHING_KEYRING_KEYS",
    JSON.stringify({ "linked-v1": randomBytes(32).toString("base64") }),
  );
  for (const [key, value] of Object.entries({
    CREATIVE_MEDIA_STORAGE_PROVIDER: "r2",
    CREATIVE_MEDIA_R2_ACCOUNT_ID: "a".repeat(32),
    CREATIVE_MEDIA_R2_BUCKET: "owned-deletion-native",
    CREATIVE_MEDIA_R2_ACCESS_KEY_ID: "controlled-access",
    CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY: "controlled-secret",
    CREATIVE_MEDIA_SESSION_SECRET: "0123456789abcdef0123456789abcdef",
  }))
    vi.stubEnv(key, value);
  const generation = createDeletionTransport();
  const subject = `owned-linked-${randomUUID()}`;
  const oauthCalls: string[] = [];
  const publicationCalls: {
    method: string;
    path: string;
    bytes?: Uint8Array;
    body?: string;
  }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const u = new URL(input instanceof Request ? input.url : String(input));
    if (
      u.hostname === "api.replicate.com" ||
      u.hostname === "test.replicate.delivery"
    )
      return generation.fetch(input, init);
    if (
      u.origin === "https://www.googleapis.com" &&
      u.pathname === "/upload/youtube/v3/videos"
    ) {
      publicationCalls.push({
        method: init?.method ?? "GET",
        path: u.pathname,
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
        ...(init?.body instanceof Uint8Array
          ? { bytes: new Uint8Array(init.body) }
          : init?.body instanceof Blob
            ? { bytes: new Uint8Array(await init.body.arrayBuffer()) }
            : {}),
      });
      if (init?.method === "POST")
        return new Response(null, {
          status: 200,
          headers: {
            location:
              "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=owned-linked",
          },
        });
      return Response.json(
        { id: "owned-linked-public-video" },
        { status: 201 },
      );
    }
    if (
      u.origin === "https://www.googleapis.com" &&
      u.pathname === "/youtube/v3/videos"
    ) {
      publicationCalls.push({
        method: init?.method ?? "GET",
        path: u.pathname,
      });
      return Response.json({
        items: [
          {
            id: "owned-linked-public-video",
            snippet: { channelId: subject },
            status: { privacyStatus: "public", uploadStatus: "processed" },
            processingDetails: { processingStatus: "succeeded" },
          },
        ],
      });
    }
    oauthCalls.push(`${init?.method ?? "GET"} ${u.origin}${u.pathname}`);
    if (u.origin === "https://oauth2.googleapis.com" && u.pathname === "/token")
      return Response.json({
        access_token: "owned-linked-private-token",
        expires_in: 3600,
        scope:
          "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
      });
    if (
      u.origin === "https://www.googleapis.com" &&
      u.pathname === "/youtube/v3/channels"
    )
      return Response.json({
        items: [{ id: subject, snippet: { title: "Owned linked account" } }],
      });
    throw Error(`external_http_forbidden:${u.origin}${u.pathname}`);
  };
  vi.stubGlobal("fetch", fetcher);
  return { generation, fetch: fetcher, subject, oauthCalls, publicationCalls };
}
export function linkedRequest(
  workspaceId: string,
  path: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
) {
  return new Request(
    `${deletionOrigin}/api/publishing/workspaces/${workspaceId}/${path}`,
    {
      method,
      headers: {
        origin: deletionOrigin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
  );
}
export async function linkedData(response: Response) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBeLessThan(300);
  return body.data;
}
export async function produceLinkedSource(
  db: DeletionDatabase,
  bindActor: (id: string) => void,
  transport: ReturnType<typeof configureLinkedWorkflow>,
  options: {
    owner?: Awaited<ReturnType<typeof createDeletionWorkspace>>;
    caption?: string;
    accountId?: string;
  } = {},
) {
  const f = options.owner ?? (await createDeletionWorkspace(db));
  const caption = options.caption ?? linkedCaption;
  const putsBefore = transport.generation.storageRequests.filter(
    (r) => r.method === "PUT",
  ).length;
  bindActor(f.actor.clerkUserId);
  const collections = await import(
    "@/app/api/workspaces/[workspaceId]/creative/creatives/route"
  );
  const { creative } = await linkedData(
    await collections.POST(
      mutationRequest(f, "creatives", {
        title: "Owned linked video",
        formatKey: "ai",
        modeKey: "ai:video",
        origin: { source: "native_genuine_pilot" },
      }),
    ),
  );
  const variants = await import(
    "@/app/api/workspaces/[workspaceId]/creative/creatives/[creativeId]/variants/route"
  );
  const { variant } = await linkedData(
    await variants.POST(
      mutationRequest(f, `creatives/${creative.id}/variants`, {
        input: {},
        language: "en",
      }),
      { params: Promise.resolve({ creativeId: creative.id }) },
    ),
  );
  const annotations = await import(
    "@/app/api/workspaces/[workspaceId]/creative/variants/[variantId]/annotations/route"
  );
  const { annotation } = await linkedData(
    await annotations.PATCH(
      mutationRequest(
        f,
        `variants/${variant.id}/annotations`,
        { expectedVersion: 1, caption, feedback: null },
        randomUUID(),
        "PATCH",
      ),
      { params: Promise.resolve({ variantId: variant.id }) },
    ),
  );
  const quotes = await import(
    "@/app/api/workspaces/[workspaceId]/creative/quotes/route"
  );
  const quote = await linkedData(
    await quotes.POST(
      mutationRequest(f, "quotes", {
        operation: "video",
        creativeId: creative.id,
        variantId: variant.id,
        annotationRevisionId: annotation.revisionId,
        formatKey: "ai",
        modeKey: "ai:video",
        model: "replicate-video",
        prompt: "Owned generated linked source",
        options: {},
        inspiration: [],
        media: [],
        sets: [],
      }),
    ),
  );
  const jobs = await import(
    "@/app/api/workspaces/[workspaceId]/creative/jobs/route"
  );
  const approved = await linkedData(
    await jobs.POST(
      mutationRequest(f, "jobs", { quoteId: quote.quoteId, approved: true }),
    ),
  );
  for (let attempt = 0; attempt < 8; attempt++) {
    const runner = await import("@/app/api/internal/creative/runner/route");
    await linkedData(
      await runner.POST(
        new Request(`${deletionOrigin}/api/internal/creative/runner`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${deletionServiceToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ limit: 20 }),
        }),
      ),
    );
    const [state] =
      await db.client`SELECT settlement_state FROM creative_jobs WHERE workspace_id=${f.id} AND id=${approved.jobId}`;
    if (state?.settlement_state === "captured") break;
    await db.client`UPDATE creative_outbox SET next_attempt_at=clock_timestamp() WHERE workspace_id=${f.id} AND job_id=${approved.jobId} AND status='pending'`;
  }
  const [source] =
    await db.client`SELECT m.id,m.version::text,m.status,m.quota_state,j.settlement_state,j.output_quota_state,q.generation_funding_protocol AS funding_protocol,j.input_snapshot,j.result_manifest FROM creative_media m JOIN creative_jobs j ON j.workspace_id=m.workspace_id AND j.id=m.source_job_id JOIN creative_quotes q ON q.workspace_id=j.workspace_id AND q.id=j.quote_id WHERE m.workspace_id=${f.id} AND j.id=${approved.jobId}`;
  expect(source).toMatchObject({
    status: "ready",
    quota_state: "committed",
    settlement_state: "captured",
    output_quota_state: "committed",
    funding_protocol: "pilot_creative_v1",
  });
  expect(source.input_snapshot).toMatchObject({
    creativeId: creative.id,
    variantId: variant.id,
    annotationRevisionId: annotation.revisionId,
  });
  expect(
    transport.generation.storageRequests.filter((r) => r.method === "PUT"),
  ).toHaveLength(putsBefore + 1);
  const material = {
    ...f,
    caption,
    creativeId: creative.id,
    variantId: variant.id,
    annotationId: annotation.revisionId,
    jobId: approved.jobId,
    mediaId: source.id,
    assetVersion: source.version,
  };
  if (options.accountId) return { ...material, accountId: options.accountId };
  const actor = await requireActor(),
    api = createDefaultPilotOAuthConnections();
  const opening = await api.opening(actor, f.id);
  if (!opening.snapshotSequence) throw Error("actual_opening_required");
  await api.recoverOpening(actor, f.id, {
    operationId: randomUUID(),
    expectedSnapshotSequence: opening.snapshotSequence,
    disclosureVersion: "current-publishing-connections-v1",
  });
  const started = await api.start(actor, f.id, "youtube", {
    mode: "connect",
    requestKey: randomUUID(),
  });
  const state = new URL(started.authorizationUrl).searchParams.get("state");
  if (!state) throw Error("actual_state_required");
  await api.callback(actor, "youtube", {
    state,
    code: "controlled-linked-code",
  });
  const choices = await api.candidates(actor, f.id, started.flowId);
  const connected = await api.select(actor, f.id, started.flowId, {
    providerSubject: transport.subject,
    expectedFlowRevision: choices.revision,
  });
  expect(transport.oauthCalls).toHaveLength(2);
  return { ...material, accountId: connected.accountId };
}

/** Controlled SDK reads over actual bytes/metadata previously persisted by real SDK PUT. */
export function observeProducedObjectReads(
  transport: ReturnType<typeof configureLinkedWorkflow>,
) {
  const reads: { key: string; range?: string; bytes: number }[] = [];
  const actual = S3Client.prototype.send;
  const replacement = async function (
    this: S3Client,
    command: unknown,
    ..._args: unknown[]
  ) {
    const c = command as {
      constructor: { name: string };
      input: { Key?: string; Range?: string };
    };
    if (!["HeadObjectCommand", "GetObjectCommand"].includes(c.constructor.name))
      throw Error("unexpected_storage_write_after_genuine_source_capture");
    const entry = [...transport.generation.objects.entries()].find(([path]) =>
      path.endsWith(`/${c.input.Key}`),
    );
    if (!entry) throw Error("read_of_unproduced_object_denied");
    const object = entry[1];
    const metadata = Object.fromEntries(
      Object.entries(object.headers)
        .filter(([k]) => k.startsWith("x-amz-meta-"))
        .map(([k, v]) => [k.slice(11), v]),
    );
    const headers = {
      ContentLength: object.bytes.length,
      ContentType: object.headers["content-type"],
      Metadata: metadata,
      ETag: '"controlled-deletion-etag"',
      $metadata: { httpStatusCode: 200, requestId: "owned-read-transport" },
    };
    if (c.constructor.name === "HeadObjectCommand") return headers;
    const range = c.input.Range?.match(/^bytes=(\d+)-(\d+)$/);
    const start = range ? Number(range[1]) : 0,
      end = range ? Number(range[2]) : object.bytes.length - 1;
    const bytes = object.bytes.slice(start, end + 1);
    reads.push({
      key: String(c.input.Key),
      range: c.input.Range,
      bytes: bytes.length,
    });
    return {
      ...headers,
      ContentLength: bytes.length,
      ...(range
        ? { ContentRange: `bytes ${start}-${end}/${object.bytes.length}` }
        : {}),
      Body: Readable.from([bytes]),
    };
  };
  const spy = vi
    .spyOn(S3Client.prototype, "send")
    .mockImplementation(replacement as unknown as typeof actual);
  return { reads, restore: () => spy.mockRestore() };
}
