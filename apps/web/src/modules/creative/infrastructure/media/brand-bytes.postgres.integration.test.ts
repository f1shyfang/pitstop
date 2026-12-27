import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as context } from "@/app/api/brand/[workspaceId]/context/route";
import {
  PATCH as classify,
  DELETE as detach,
} from "@/app/api/brand/[workspaceId]/media/[linkId]/route";
import { PUT as reorder } from "@/app/api/brand/[workspaceId]/media/order/route";
import { GET as library } from "@/app/api/brand/[workspaceId]/media/route";
import { DELETE as archive } from "@/app/api/brand/[workspaceId]/products/[productId]/route";
import { POST as submit } from "@/app/api/brand/[workspaceId]/products/route";
import {
  POST as confirm,
  PUT as pronunciation,
} from "@/app/api/brand/[workspaceId]/pronunciation/route";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { createBrandMediaUploadPort } from "@/modules/brand/client/creative-media-upload";
import type {
  BrandMediaPurpose,
  BrandUploadProgress,
} from "@/modules/brand/client/media-upload-port";
import type {
  BrandMediaPage,
  BrandMediaView,
} from "@/modules/brand/domain/media";
import { resetBrandCompositionForTests } from "@/modules/brand/presentation/runtime";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { capturePlanningCampaignBrandSnapshot } from "@/modules/planning/infrastructure/brand-snapshot-runtime";
import type { MediaProbePort } from "../../application/media-service";
import { createMediaHandlers } from "../../presentation/media-handlers";
import { captureCreativeBrandSnapshot } from "../brand-consumer";
import { providerBrandContext } from "../providers/brand-context";
import { sharedCreativeIdentity } from "../shared-identity";
import {
  privateFileStorage,
  sha,
  unused,
} from "./brand-private-files.test-fixture";
import { runBoundedDecoderChild } from "./decoded-media-child";
import { inspectDecodedMediaPolicy } from "./decoded-media-policy";
import { createPostgresMediaUploadRepository } from "./postgres-media-repository";
import { createRequestMediaQuota } from "./request-media-quota";

const generated = new Set<string>();
// This is a controlled adapter for synthetic inputs. Run the production
// allowlist and full decode without requiring a deployment-specific sandbox.
// Never pass bytes from a caller or a downloaded sample to these processes.
function fixtureProbe(root: string): MediaProbePort {
  return {
    async inspect(bytes, mime) {
      if (!generated.has(sha(bytes)))
        throw new Error("Only generated fixtures may be decoded");
      const file = join(root, randomUUID());
      await writeFile(file, bytes, { flag: "wx", mode: 0o600 });
      try {
        return await inspectDecodedMediaPolicy(
          bytes.length,
          mime,
          (program, args) =>
            runBoundedDecoderChild(
              program,
              args.map((arg) => arg.replace("/input/media", file)),
              {
                cwd: root,
                env: {
                  NODE_ENV: "test",
                  PATH: "/usr/bin:/bin",
                  LANG: "C",
                  LC_ALL: "C",
                  MAGICK_THREAD_LIMIT: "1",
                },
              },
            ),
        );
      } finally {
        await rm(file);
      }
    },
  };
}
function sample(
  root: string,
  name: string,
  source: string,
  output: string[],
  type: string,
) {
  const dest = join(root, randomUUID());
  execFileSync(
    "ffmpeg",
    [
      "-nostdin",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      source,
      "-threads",
      "1",
      ...output,
      dest,
    ],
    { timeout: 10000 },
  );
  const bytes = readFileSync(dest);
  generated.add(sha(bytes));
  return new File([new Uint8Array(bytes)], name, { type });
}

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
const url = process.env.BRAND_MEDIA_NATIVE_DATABASE_URL;
const origin = "https://brand.test.invalid";

async function data(response: Response) {
  const payload = await response.json();
  expect(response.ok, JSON.stringify(payload.error)).toBe(true);
  return payload.data;
}

describe.skipIf(!url)(
  "Brand private files and consumer snapshots on native PostgreSQL",
  () => {
    let h: ResearchFixture;
    let root: string;
    let handlers: ReturnType<typeof createMediaHandlers>;
    beforeAll(async () => {
      if (!url) throw new Error("Native Brand media URL required");

      h = await openResearchFixture(url);
      // Use the same allocated client and schema. The research-specific
      // transaction wrapper does not forward isolation options.
      current.db = drizzle(h.client, { schema });
      root = await mkdtemp(join(tmpdir(), "brand-private-"));
      vi.stubEnv("APP_ORIGIN", origin);
      const billing = createBillingConsumerRuntime({});
      handlers = createMediaHandlers({
        identity: sharedCreativeIdentity,
        quotaForRequest: (request) =>
          createRequestMediaQuota({
            request,
            identity: sharedCreativeIdentity,
            billing,
          }),
        media: { storage: privateFileStorage(root), probe: fixtureProbe(root) },
        mediaRepository: createPostgresMediaUploadRepository,
        setRepository: unused,
        personaRepository: unused,
        logError(error) {
          throw error;
        },
      });
    }, 120000);
    afterAll(async () => {
      vi.unstubAllGlobals();
      resetBrandCompositionForTests();
      current.db = undefined;
      if (root) await rm(root, { recursive: true, force: true });
      if (h) await h.close();
      vi.unstubAllEnvs();
    });

    async function setup() {
      const { owner, workspaceId } = await h.ownerFixture();
      current.clerkId = owner.actor.clerkUserId;
      const params = { params: Promise.resolve({ workspaceId }) };
      const request = (path: string, method = "GET", body?: unknown) =>
        new Request(`${origin}/api/brand/${workspaceId}/${path}`, {
          method,
          headers: {
            origin,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "idempotency-key": randomUUID(),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      const port = createBrandMediaUploadPort({
        currentWorkspace: () => ({
          status: "ready",
          selectedWorkspace: { id: workspaceId },
          generation: 1,
        }),
        async request(path, init) {
          const headers = new Headers(init?.headers);
          headers.set("origin", origin);
          headers.set("sec-fetch-site", "same-origin");
          headers.set("content-type", "application/json");
          const req = new Request(
            origin + path.replace(":workspaceId", workspaceId),
            { ...init, headers },
          );
          if (path.endsWith("/uploads"))
            return data(await handlers.uploads.POST(req));
          const mediaId = path.split("/").at(-2) ?? "";
          return data(
            await handlers.finalize.POST(req, {
              params: Promise.resolve({ mediaId }),
            }),
          );
        },
      });
      const upload = async (purpose: BrandMediaPurpose, ...files: File[]) => {
        const progress: BrandUploadProgress[] = [];
        const ready = await port.uploadFiles({
          workspaceId,
          generation: 1,
          purpose,
          files,
          signal: new AbortController().signal,
          onProgress: (event) => progress.push(event),
        });
        expect(progress).toContainEqual({
          phase: "uploading",
          completedFiles: 0,
          totalFiles: files.length,
        });
        expect(progress.at(-1)).toEqual({
          phase: "checking",
          completedFiles: files.length,
          totalFiles: files.length,
        });
        return ready.map(({ assetId, version }) => ({
          assetId,
          expectedAssetVersion: version,
        }));
      };
      const list = async (filter: string): Promise<BrandMediaView[]> => {
        const page: BrandMediaPage = await data(
          await library(request(`media?${filter}`), params),
        );
        return page.items;
      };
      const preview = (row: BrandMediaView) => {
        if (!row.previewUrl || !row.assetId)
          throw new Error("Expected a preview");
        return handlers.preview.GET(new Request(origin + row.previewUrl), {
          params: Promise.resolve({ mediaId: row.assetId }),
        });
      };
      const play = async (row: BrandMediaView, file: File) => {
        const response = await preview(row);
        expect(response.status).toBe(302);
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        const bytes = await (
          await fetch(response.headers.get("Location") ?? "")
        ).arrayBuffer();
        expect(sha(new Uint8Array(bytes))).toBe(
          sha(new Uint8Array(await file.arrayBuffer())),
        );
        expect(row).toMatchObject({
          mimeType: file.type,
          measuredBytes: file.size,
          availability: "ready",
        });
        if (file.type === "audio/wav" || file.type === "video/mp4") {
          // Decode the private readback again to PCM or raw frames and check
          // the actual playback length independently of the saved metadata.
          const audio = file.type === "audio/wav";
          const frames = execFileSync(
            "ffmpeg",
            [
              "-nostdin",
              "-v",
              "error",
              "-threads",
              "1",
              "-i",
              "pipe:0",
              "-threads",
              "1",
              ...(audio
                ? ["-f", "s16le"]
                : ["-pix_fmt", "rgb24", "-f", "rawvideo"]),
              "pipe:1",
            ],
            { input: Buffer.from(bytes), timeout: 10000 },
          );
          expect(frames.length).toBe(
            audio ? Number(row.durationSeconds) * 16000 * 2 : 96 * 96 * 3 * 10,
          );
        }
      };
      const db = current.db;
      if (!db) throw new Error("Fixture not open");
      const snapshot = (expectedKnowledgeRevision: number) =>
        db.transaction(
          (tx) =>
            capturePlanningCampaignBrandSnapshot(
              tx,
              { workspaceId, actorId: owner.actor.userId },
              { kind: "current", expectedKnowledgeRevision },
              owner,
            ),
          { isolationLevel: "repeatable read" },
        );
      const creative = (revision: number) => {
        if (!sharedCreativeIdentity.withWorkspaceSnapshot)
          throw new Error("Creative snapshot transaction unavailable");
        return sharedCreativeIdentity.withWorkspaceSnapshot(
          new Request(`${origin}/api/workspaces/${workspaceId}/creative`),
          (principal, tx) =>
            captureCreativeBrandSnapshot({
              tx,
              workspaceId,
              actorId: principal.actorId,
              expectedRevision: String(revision),
              capturedAt: new Date(),
            }),
        );
      };
      const revoke = async (assetId: string) =>
        h.client`UPDATE creative_media SET status='archived',version=version+1 WHERE workspace_id=${workspaceId} AND id=${assetId}`;
      return {
        workspaceId,
        params,
        request,
        upload,
        list,
        preview,
        play,
        snapshot,
        creative,
        revoke,
      };
    }

    it("uploads and replaces pronunciation, invalidates confirmation and denies revoked audio", async () => {
      const f = await setup();
      const audio = (duration: number) =>
        sample(
          root,
          "voice.wav",
          `anullsrc=r=16000:cl=mono:d=${duration}`,
          ["-c:a", "pcm_s16le", "-f", "wav"],
          "audio/wav",
        );
      const [first, second] = [audio(0.25), audio(0.5)];
      const [a, b] = await f.upload("pronunciation", first, second);
      const save = (expectedRevision: number, ref: typeof a | null) =>
        pronunciation(
          f.request("pronunciation", "PUT", {
            expectedRevision,
            text: "test",
            audio: ref,
          }),
          f.params,
        );
      const approve = (expectedRevision: number) =>
        confirm(
          f.request("pronunciation", "POST", {
            expectedRevision,
            action: "confirm",
          }),
          f.params,
        );
      const read = async () =>
        (await data(await context(f.request("context"), f.params)))
          .pronunciation;
      await data(await save(0, a));
      const [original] = await f.list("usage=pronunciation");
      await f.play(original, first);
      await data(await approve(1));
      expect(await read()).toMatchObject({
        confirmed: true,
        audio: { assetId: a.assetId },
      });
      const prior = await f.snapshot(2);
      const creative = await f.creative(2);
      expect(creative.pronunciation).toEqual(prior.pronunciation);
      expect(providerBrandContext(creative)?.pronunciation).toEqual({
        text: "test",
        confirmed: true,
      });
      await data(await save(2, b));
      expect(await read()).toMatchObject({
        confirmed: false,
        audio: { assetId: b.assetId },
      });
      const [replacement] = await f.list("usage=pronunciation");
      await f.play(replacement, second);
      await data(await approve(3));
      await f.revoke(b.assetId);
      expect(await read()).toMatchObject({ confirmed: false });
      expect((await f.snapshot(4)).pronunciation).toMatchObject({
        confirmed: false,
        audio: null,
      });
      expect(prior.pronunciation).toMatchObject({
        confirmed: true,
        audio: { assetId: a.assetId },
      });
      expect((await f.preview(replacement)).status).toBe(400);
      expect(
        providerBrandContext(await f.creative(4))?.pronunciation,
      ).toBeUndefined();
      expect(creative.pronunciation).toEqual(prior.pronunciation);
      await data(await save(4, null));
      expect(await f.list("usage=pronunciation")).toEqual([]);
    }, 30000);

    it("retains ordered product media, promotes a fallback when revoked, and preserves the original Planning snapshot", async () => {
      const f = await setup();
      const image = (color: string) =>
        sample(
          root,
          `${color}.png`,
          `color=c=${color}:s=96x96`,
          ["-frames:v", "1", "-c:v", "png", "-f", "image2"],
          "image/png",
        );
      const demo = sample(
        root,
        "demo.mp4",
        "testsrc2=size=96x96:duration=1:rate=10",
        ["-c:v", "mpeg4", "-f", "mp4"],
        "video/mp4",
      );
      const red = image("red"),
        blue = image("blue");
      const [a, b] = await f.upload("product_image", red, blue);
      const [video] = await f.upload("product_demo", demo);
      const productRequest = (photo: typeof b) =>
        f.request("products", "POST", {
          expectedRevision: 0,
          name: "Demo product",
          photos: [a, photo],
          demo: video,
        });
      const stale = await submit(
        productRequest({ ...b, expectedAssetVersion: "999" }),
        f.params,
      );
      expect(stale.status).toBe(404);
      expect((await f.snapshot(0)).selectedMode).toMatchObject({
        products: [],
      });
      expect(await f.list("usage=product_image")).toEqual([]);
      const create = productRequest(b);
      const retry = create.clone();
      const product = await data(await submit(create, f.params));
      const replay = await data(await submit(retry, f.params));
      expect(replay).toMatchObject({
        replayed: true,
        committedRevision: 1,
        result: product.result,
      });
      const productId = product.profile.products[0].id;
      const photos = () => f.list(`usage=product_image&productId=${productId}`);
      const [primary, secondary] = await photos();
      expect(primary).toMatchObject({ assetId: a.assetId, isMain: true });
      expect(secondary).toMatchObject({ assetId: b.assetId, isMain: false });
      await f.play(primary, red);
      await f.play(secondary, blue);
      const [preview] = await f.list(`usage=demo&productId=${productId}`);
      await f.play(preview, demo);
      await data(
        await reorder(
          f.request("media/order", "PUT", {
            expectedRevision: 1,
            usage: "product_image",
            productId,
            linkIds: [secondary.id, primary.id],
          }),
          f.params,
        ),
      );
      expect(await photos()).toMatchObject([
        { assetId: b.assetId, isMain: true },
        { assetId: a.assetId, isMain: false },
      ]);
      const prior = await f.snapshot(2);
      const creative = await f.creative(2);
      expect(creative.selectedMode).toEqual(prior.selectedMode);
      expect(JSON.stringify(providerBrandContext(creative))).not.toContain(
        video.assetId,
      );
      expect(prior.selectedMode).toMatchObject({
        products: [
          {
            photos: [
              { assetId: b.assetId, isMain: true },
              { assetId: a.assetId, isMain: false },
            ],
            demo: { assetId: video.assetId },
          },
        ],
      });
      await f.revoke(b.assetId);
      expect(await photos()).toMatchObject([
        { availability: "unavailable", previewUrl: null, isMain: false },
        { assetId: a.assetId, isMain: true },
      ]);
      expect((await f.snapshot(2)).selectedMode).toMatchObject({
        products: [{ photos: [{ assetId: a.assetId, isMain: true }] }],
      });
      const linkId = primary.id;
      const link = {
        params: Promise.resolve({ workspaceId: f.workspaceId, linkId }),
      };
      await data(
        await classify(
          f.request(`media/${linkId}`, "PATCH", {
            expectedRevision: 2,
            usage: "general_photo",
            productId: null,
          }),
          link,
        ),
      );
      expect(await f.list("usage=general_photo")).toMatchObject([
        { assetId: a.assetId },
      ]);
      await data(
        await detach(
          f.request(`media/${linkId}`, "DELETE", { expectedRevision: 3 }),
          link,
        ),
      );
      expect(await f.list("usage=general_photo")).toEqual([]);
      await data(
        await archive(
          f.request(`products/${productId}`, "DELETE", { expectedRevision: 4 }),
          {
            params: Promise.resolve({ workspaceId: f.workspaceId, productId }),
          },
        ),
      );
      expect((await f.snapshot(5)).selectedMode).toMatchObject({
        products: [],
      });
      expect(providerBrandContext(await f.creative(5))?.products).toEqual([]);
      expect(providerBrandContext(creative)?.products).toMatchObject([
        { name: "Demo product" },
      ]);
      await expect(f.snapshot(2)).rejects.toMatchObject({
        code: "VERSION_CONFLICT",
      });
      expect(prior.selectedMode).toMatchObject({
        products: [
          {
            id: productId,
            photos: [{ assetId: b.assetId }, { assetId: a.assetId }],
            demo: { assetId: video.assetId },
          },
        ],
      });
    }, 30000);

    it("denies a removed member's cached preview path and confirmation request", async () => {
      const f = await setup();
      const clip = sample(
        root,
        "clip.wav",
        "anullsrc=r=16000:cl=mono:d=0.125",
        ["-c:a", "pcm_s16le", "-f", "wav"],
        "audio/wav",
      );
      const [audio] = await f.upload("pronunciation", clip);
      await data(
        await pronunciation(
          f.request("pronunciation", "PUT", {
            expectedRevision: 0,
            text: "clip",
            audio,
          }),
          f.params,
        ),
      );
      const member = await h.ownerFixture();
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${member.actor.userId})`;
      current.clerkId = member.actor.clerkUserId;
      const [cached] = await f.list("usage=pronunciation");
      await f.play(cached, clip);
      const pending = f.request("pronunciation", "POST", {
        expectedRevision: 1,
        action: "confirm",
      });
      await h.client`DELETE FROM identity_memberships WHERE workspace_id=${f.workspaceId} AND user_id=${member.actor.userId}`;
      const denied = await f.preview(cached);
      expect([403, 404]).toContain(denied.status);
      expect(denied.headers.has("Location")).toBe(false);
      expect([403, 404]).toContain((await confirm(pending, f.params)).status);
      expect((await f.snapshot(1)).pronunciation.confirmed).toBe(false);
    }, 30000);
  },
);
