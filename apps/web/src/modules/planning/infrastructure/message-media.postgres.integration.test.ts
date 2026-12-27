import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/planning/[...segments]/route";
import { requireActor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { uploadCreativeMedia } from "@/modules/creative/client/media-upload";
import {
  privateFileStorage,
  sha,
  unused,
} from "@/modules/creative/infrastructure/media/brand-private-files.test-fixture";
import { createPostgresMediaUploadRepository } from "@/modules/creative/infrastructure/media/postgres-media-repository";
import { createRequestMediaQuota } from "@/modules/creative/infrastructure/media/request-media-quota";
import { sharedCreativeIdentity } from "@/modules/creative/infrastructure/shared-identity";
import { createMediaHandlers } from "@/modules/creative/presentation/media-handlers";
import { removeMemberWithDb } from "@/modules/identity/application/workspaces";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";

const current = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  clerkId: "",
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb() {
    if (!current.db) throw new Error("Owned database required");
    return current.db;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: current.clerkId, sessionId: "owned-canonical" }),
}));
const url = process.env.PLANNING_PILOT_SOURCE_TEST_DATABASE_URL;
const origin = "https://composer.test.invalid";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
async function data(response: Response) {
  const payload = await response.json();
  expect(response.ok, JSON.stringify(payload.error)).toBe(true);
  return payload.data;
}
describe.skipIf(!url)("Workspace composer and private Studio uploads", () => {
  let h: ResearchFixture;
  let root: string;
  let handlers: ReturnType<typeof createMediaHandlers>;
  beforeAll(async () => {
    if (!url) throw new Error("Native Planning database required");
    h = await openResearchFixture(url);
    current.db = drizzle(h.client, { schema });
    root = await mkdtemp(join(tmpdir(), "composer-private-"));
    vi.stubEnv("APP_ORIGIN", origin);
    vi.stubEnv("INTERNAL_JOB_TOKEN", "owned-test-job-token-000000000000000000");
    vi.stubEnv("INTERNAL_JOB_SCOPES", "planning.jobs.run");
    vi.stubEnv(
      "PLANNING_CURSOR_SECRET",
      "owned-planning-session-secret-0123456789",
    );
    vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", "true");
    vi.stubEnv("PLANNING_RELAY_GATEWAY_URL", "https://controlled.invalid");
    vi.stubEnv("PLANNING_RELAY_GATEWAY_MODEL", "controlled-fixture");
    vi.stubEnv(
      "PLANNING_RELAY_GATEWAY_TOKEN",
      "owned-controlled-token-0123456789",
    );
    const billing = createBillingConsumerRuntime({});
    handlers = createMediaHandlers({
      identity: sharedCreativeIdentity,
      quotaForRequest: (request) =>
        createRequestMediaQuota({
          request,
          identity: sharedCreativeIdentity,
          billing,
        }),
      media: {
        storage: privateFileStorage(root),
        probe: {
          async inspect(bytes, mime) {
            expect(sha(bytes)).toBe(sha(png));
            expect(mime).toBe("image/png");
            return { kind: "image", mime: "image/png", width: 1, height: 1 };
          },
        },
      },
      mediaRepository: createPostgresMediaUploadRepository,
      setRepository: unused,
      personaRepository: unused,
      logError(error) {
        throw error;
      },
    });
  }, 120000);
  afterAll(async () => {
    current.db = undefined;
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    if (root) await rm(root, { recursive: true, force: true });
    if (h) await h.close();
  });
  async function fixture() {
    const { workspaceId, actor } = await h.ownerFixture();
    current.clerkId = actor.clerkUserId;
    const request = (path: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      headers.set("origin", origin);
      headers.set("sec-fetch-site", "same-origin");
      headers.set("content-type", "application/json");
      return new Request(origin + path.replace(":workspaceId", workspaceId), {
        ...init,
        headers,
      });
    };
    const upload = async (
      context: "composer" | "library" | "product_image" = "composer",
    ) => {
      const item = await uploadCreativeMedia(
        {
          async request(path, init = {}) {
            const req = request(path, init);
            if (path.endsWith("/uploads"))
              return data(await handlers.uploads.POST(req));
            return data(
              await handlers.finalize.POST(req, {
                params: Promise.resolve({
                  mediaId: path.split("/").at(-2) ?? "",
                }),
              }),
            );
          },
        },
        new File([png], "private.png", { type: "image/png" }),
        context,
      );
      return { mediaId: item.id, version: item.version, kind: item.mediaType };
    };
    const post = (path: string, body: unknown, key = randomUUID()) =>
      POST(
        request(`/api/planning/${path}?workspaceId=${workspaceId}`, {
          method: "POST",
          headers: { "idempotency-key": key },
          body: JSON.stringify(body),
        }),
      );
    const thread = await data(
      await post("threads", { title: "Workspace media" }),
    );
    const path = `threads/${thread.id}/messages`;
    const send = (mediaIds: unknown, key = randomUUID(), intent = "general") =>
      post(path, { text: "Discuss our draft", intent, mediaIds }, key);
    const history = (extra = "") =>
      GET(
        new Request(
          `${origin}/api/planning/${path}?workspaceId=${workspaceId}${extra}`,
        ),
      );
    const preview = ({
      mediaId,
      version,
    }: {
      mediaId: string;
      version: number;
    }) =>
      handlers.preview.GET(
        new Request(
          `${origin}/api/workspaces/${workspaceId}/creative/media/${mediaId}/preview?version=${version}`,
        ),
        { params: Promise.resolve({ mediaId }) },
      );
    const unfinished = async () => {
      const result = await data(
        await handlers.uploads.POST(
          request("/api/workspaces/:workspaceId/creative/media/uploads", {
            method: "POST",
            headers: { "Idempotency-Key": randomUUID() },
            body: JSON.stringify({
              context: "composer",
              declaredBytes: png.length,
            }),
          }),
        ),
      );
      const [row] =
        await h.client`SELECT version FROM creative_media WHERE id=${result.uploadId}`;
      return { mediaId: result.uploadId, version: row?.version, kind: "image" };
    };
    return { workspaceId, actor, upload, send, history, preview, unfinished };
  }
  it("pins ordered ready uploads across replay, history and private preview without sharing files with Guido", async () => {
    const f = await fixture();
    const a = await f.upload(),
      b = await f.upload("library");
    const key = randomUUID();
    const response = await data(await f.send([b, a], key));
    expect(response.request.state).toBe("pending");
    expect(await data(await f.send([b, a], key))).toEqual({
      ...response,
      changed: false,
    });
    expect((await f.send([a, b], key)).status).toBe(409);
    const history = await data(await f.history());
    expect(history.items).toMatchObject([{ role: "user", media: [b, a] }]);
    expect(JSON.stringify(history)).not.toContain("creative/private");
    const preview = await f.preview(history.items[0].media[1]);
    expect(preview.status).toBe(302);
    expect(preview.headers.get("Cache-Control")).toBe("no-store");
    expect(
      sha(
        new Uint8Array(
          await (
            await fetch(preview.headers.get("location") ?? "")
          ).arrayBuffer(),
        ),
      ),
    ).toBe(sha(png));
    const rows =
      await h.client`SELECT prompt_text FROM planning_pilot_relay_operations WHERE workspace_id=${f.workspaceId}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.prompt_text).toContain("Discuss our draft");
    for (const value of [
      a.mediaId,
      b.mediaId,
      "private.png",
      "creative/private",
    ])
      expect(rows[0]?.prompt_text).not.toContain(value);
    await data(await f.send([a], randomUUID(), "image"));
    expect(
      (await data(await f.history("&beforeSequence=2"))).items,
    ).toMatchObject([{ media: [b, a] }]);
    expect(
      (await data(await f.history("&afterSequence=1"))).items,
    ).toMatchObject([{ media: [a] }]);
    expect(
      await h.client`SELECT used::int,held::int FROM billing_pilot_usage WHERE workspace_id=${f.workspaceId} AND meter='storage.bytes'`,
    ).toEqual([{ used: png.length * 2, held: 0 }]);
    await h.client`UPDATE creative_media SET version=version+1 WHERE workspace_id=${f.workspaceId} AND id=${a.mediaId}`;
    const stale = await data(await f.history());
    expect(stale.items).toMatchObject([
      { mediaUnavailable: true },
      { mediaUnavailable: true },
    ]);
    expect(JSON.stringify(stale)).not.toContain(a.mediaId);
    expect((await f.send([a])).status).toBe(404);
  });
  it.each([
    ["general", "new version"],
    ["general", "revoked grant"],
    ["image", "new version"],
  ])(
    "replays the accepted %s send after a lost response and a %s",
    async (intent, loss) => {
      const f = await fixture();
      const item = await f.upload();
      const key = randomUUID();
      const accepted = await data(await f.send([item], key, intent));
      if (loss === "revoked grant")
        await h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=clock_timestamp()
        WHERE workspace_id=${f.workspaceId} AND state='active'`;
      else
        await h.client`UPDATE creative_media SET version=version+1
        WHERE workspace_id=${f.workspaceId} AND id=${item.mediaId}`;

      const replay = await data(await f.send([item], key, intent));
      expect(replay).toMatchObject({
        message: { id: accepted.message.id },
        request: { id: accepted.request.id },
        changed: false,
      });
      if (intent === "general")
        expect(replay).toEqual({ ...accepted, changed: false });
      expect(JSON.stringify(replay)).not.toContain(item.mediaId);
      expect(
        (await f.send([{ ...item, version: item.version + 1 }], key, intent))
          .status,
      ).toBe(409);
      const fresh = randomUUID();
      expect((await f.send([item], fresh, intent)).status).toBe(404);
      expect(
        await h.client`SELECT id FROM planning_idempotency WHERE workspace_id=${f.workspaceId} AND key=${fresh}`,
      ).toHaveLength(0);
      const history = await data(await f.history());
      expect(history.items).toMatchObject([
        { id: accepted.message.id, mediaUnavailable: true },
      ]);
      expect(JSON.stringify(history)).not.toContain(item.mediaId);
      expect(
        await h.client`SELECT id FROM planning_requests WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(1);
      expect(
        await h.client`SELECT id FROM planning_pilot_relay_operations WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(intent === "general" ? 1 : 0);
    },
  );

  it("rejects invalid, oversized, unfinished and foreign selections atomically and withdraws revoked access", async () => {
    const foreign = await fixture();
    const other = await foreign.upload();
    const f = await fixture();
    const item = await f.upload(),
      product = await f.upload("product_image");
    for (const bad of [
      ["filename.png"],
      [item, item],
      [{ ...item, url: "https://bad.invalid" }],
      Array.from({ length: 11 }, () => ({ ...item, mediaId: randomUUID() })),
    ]) {
      expect((await f.send(bad)).status).toBe(422);
    }
    expect((await f.send([{ ...item, kind: "video" }])).status).toBe(404);
    for (const bad of [
      await f.unfinished(),
      other,
      product,
      { ...item, mediaId: randomUUID() },
    ]) {
      expect((await f.send([item, bad])).status).toBe(404);
    }
    expect((await data(await f.history())).items).toHaveLength(0);
    await data(await f.send([item]));
    const actor = await requireActor();
    await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${foreign.actor.userId})`;
    current.clerkId = foreign.actor.clerkUserId;
    expect((await data(await f.history())).items).toMatchObject([
      { media: [item] },
    ]);
    expect((await f.preview(item)).status).toBe(302);
    const memberKey = randomUUID();
    await data(await f.send([item], memberKey));
    current.clerkId = f.actor.clerkUserId;
    await removeMemberWithDb(h.db, actor, f.workspaceId, foreign.actor.userId);
    current.clerkId = foreign.actor.clerkUserId;
    expect((await f.history()).status).toBe(404);
    expect((await f.send([item], memberKey)).status).toBe(404);
    expect([403, 404]).toContain((await f.preview(item)).status);
  });

  it("filters Instagram copy outputs before paginating the workspace picker, leaving Studio intact", async () => {
    const f = await fixture();
    const first = await f.upload("library");
    const source = await f.upload("library");
    const output = await f.upload("library");
    // Model the database state after a library upload has been identified
    // as the output of an Instagram preparation. No video is read or published.
    await h.client`UPDATE creative_media SET mime='video/mp4',duration_ms=1000
      WHERE workspace_id=${f.workspaceId} AND id IN (${source.mediaId},${output.mediaId})`;
    await h.client`INSERT INTO creative_instagram_copy_preparations
     (workspace_id,actor_id,request_key,source_media_id,source_media_version,source_object_version,
      source_checksum_sha256,source_bytes,output_media_id,state,lease_token,fence,lease_until,source_kind)
     SELECT workspace_id,created_by,${randomUUID()},id,version,storage_version,checksum_sha256,byte_size,
       ${output.mediaId},'encoding',${randomUUID()},1,clock_timestamp()+interval '40 seconds','uploaded'
     FROM creative_media WHERE workspace_id=${f.workspaceId} AND id=${source.mediaId}`;
    const list = (extra = "") =>
      handlers.mediaCollection
        .GET(
          new Request(
            `${origin}/api/workspaces/${f.workspaceId}/creative/media?limit=1${extra}`,
          ),
        )
        .then(data);
    expect((await list()).media).toMatchObject([{ id: output.mediaId }]);
    expect((await f.send([{ ...output, kind: "video" }])).status).toBe(404);
    const selected = await list("&forMessage=true");
    expect(selected.media).toMatchObject([{ id: source.mediaId }]);
    expect(selected.nextCursor).toBeTruthy();
    const next = await list(
      `&forMessage=true&cursor=${encodeURIComponent(selected.nextCursor)}`,
    );
    expect(next.media).toMatchObject([{ id: first.mediaId }]);
    expect(next.nextCursor).toBeNull();
  });
});
