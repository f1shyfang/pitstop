import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { S3Client } from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlacementSnapshot } from "@/modules/publishing/contracts";
import { performYouTubePublicationPhase } from "@/modules/publishing/infrastructure/providers/youtube-publication";
import { createProviderTransport } from "@/modules/publishing/infrastructure/transport";
import { createS3PrivateMediaStorage } from "./s3-private-storage";

const workspaceId = "11111111-1111-4111-8111-111111111111",
  key = `creative/private/${workspaceId}/objects/owned`,
  bytes = Buffer.from([0, 1, 2, 3]),
  sha = createHash("sha256").update(bytes).digest("hex"),
  version = Buffer.from(
    JSON.stringify({ purpose: "object", workspaceId, key }),
  ).toString("base64url");
const snapshot: PlacementSnapshot = {
  creativeVersionId: "controlled",
  mediaId: "controlled",
  mediaSha256: sha,
  mediaBytes: 4,
  mediaContentType: "video/mp4",
  accountId: "controlled",
  mode: "youtube_shorts",
  caption: "Approved title",
  audience: "public",
  disclosures: ["synthetic_media"],
  disclosurePolicyRevision: 1,
  sourceRevision: 1,
  providerOptions: { madeForKids: false, notifySubscribers: false },
  scheduledAt: "2026-11-15T00:00:00Z",
  timeZone: "UTC",
  chosenOffset: "+00:00",
};
afterEach(() => vi.restoreAllMocks());
describe("real distribution storage read deadline (controlled SDK transport)", () => {
  for (const stage of ["HEAD", "GET", "body"] as const)
    it(`aborts blocked ${stage} and sends zero Google requests`, async () => {
      let sdkAborted = false,
        bodyDestroyed = false;
      const client = new S3Client({
        region: "auto",
        endpoint: "https://owned.r2.cloudflarestorage.com",
        credentials: {
          accessKeyId: "controlled",
          secretAccessKey: "controlled",
        },
      });
      const head = {
        ContentLength: 4,
        ContentType: "video/mp4",
        Metadata: { workspace: workspaceId, sha256: sha },
      };
      const blockedBody = new Readable({
        read() {},
        destroy(error, done) {
          bodyDestroyed = true;
          done(error);
        },
      });
      vi.spyOn(client, "send").mockImplementation(
        async (command: any, options?: any) => {
          const isHead = command.constructor.name === "HeadObjectCommand";
          if ((stage === "HEAD" && isHead) || (stage === "GET" && !isHead))
            return new Promise((_resolve, reject) =>
              options?.abortSignal?.addEventListener(
                "abort",
                () => {
                  sdkAborted = true;
                  reject(new Error("controlled_sdk_aborted"));
                },
                { once: true },
              ),
            );
          if (isHead) return head;
          return {
            ...head,
            ContentRange: "bytes 0-3/4",
            Body: stage === "body" ? blockedBody : Readable.from([bytes]),
          };
        },
      );
      const storage = createS3PrivateMediaStorage({
        provider: "r2",
        bucket: "owned",
        region: "auto",
        endpoint: "https://owned.r2.cloudflarestorage.com",
        sessionSecret: "owned-secret".repeat(4),
        client,
      });
      const google = vi.fn(async () =>
          Response.json({ id: "must-not-publish" }),
        ),
        deadlineAtMs = Date.now() + 40;
      const started = Date.now();
      await expect(
        performYouTubePublicationPhase(createProviderTransport(google), {
          phase: "upload",
          snapshot,
          token: "controlled",
          originalChannelId: "controlled",
          uploadUrl:
            "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=original",
          nextOffset: 0,
          readRange: async (start, endExclusive) =>
            (
              await storage.readRangeImmutable({
                workspaceId,
                objectKey: key,
                objectVersion: version,
                start,
                endExclusive,
                maxBytes: 4,
                expectedChecksumSha256: sha,
                budget: { deadlineAtMs },
              })
            ).bytes,
        }),
      ).rejects.toThrow();
      expect(Date.now() - started).toBeLessThan(1000);
      expect(google).not.toHaveBeenCalled();
      expect(stage === "body" ? bodyDestroyed : sdkAborted).toBe(true);
      client.destroy();
    });
  it("rejects nonfinite deadlines before SDK activity and retains absent-budget reads", async () => {
    const client = new S3Client({ region: "auto" }),
      send = vi
        .spyOn(client, "send")
        .mockImplementation(async (command: any) =>
          command.constructor.name === "HeadObjectCommand"
            ? {
                ContentLength: 4,
                Metadata: { workspace: workspaceId, sha256: sha },
              }
            : {
                ContentLength: 4,
                ContentRange: "bytes 0-3/4",
                Body: Readable.from([bytes]),
              },
        );
    const storage = createS3PrivateMediaStorage({
        bucket: "owned",
        region: "auto",
        sessionSecret: "owned-secret".repeat(4),
        client,
      }),
      input = {
        workspaceId,
        objectKey: key,
        objectVersion: version,
        start: 0,
        endExclusive: 4,
        maxBytes: 4,
        expectedChecksumSha256: sha,
      };
    for (const deadlineAtMs of [NaN, Infinity, -Infinity])
      await expect(
        storage.readRangeImmutable({ ...input, budget: { deadlineAtMs } }),
      ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect((await storage.readRangeImmutable(input)).bytes).toEqual(
      new Uint8Array(bytes),
    );
    client.destroy();
  });
});
