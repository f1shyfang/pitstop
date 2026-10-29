import { describe, expect, it, vi } from "vitest";
import {
  createProviderTransport,
  ProviderRequestUnknownError,
  type ProviderTransport,
} from "../transport";
import {
  instagramCreateReel,
  instagramPublicEvidence,
  instagramPublishReel,
} from "./instagram";
import {
  linkedinCreatePublicPost,
  linkedinFinalizeVideo,
  linkedinInitializeVideo,
} from "./linkedin";
import {
  tiktokEvidence,
  tiktokFetchPostStatus,
  tiktokInitialize,
  tiktokUploadChunk,
  tiktokUploadChunks,
} from "./tiktok";
import {
  youtubeChunks,
  youtubeProbeUpload,
  youtubeStartUpload,
  youtubeUploadChunk,
  youtubeVideoEvidence,
} from "./youtube";

const json = (value: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

describe("real provider protocol adapters with network-blocking transports", () => {
  it("enforces TikTok decimal 5,000,000-byte chunk floor and bounded merged tail", () => {
    expect(tiktokUploadChunks(4_999_999)).toEqual([
      expect.objectContaining({ length: 4_999_999, final: true }),
    ]);
    expect(tiktokUploadChunks(5_000_000).map((chunk) => chunk.length)).toEqual([
      5_000_000,
    ]);
    expect(
      tiktokUploadChunks(9 * 1024 * 1024).map((chunk) => chunk.length),
    ).toEqual([9 * 1024 * 1024]);
    expect(tiktokUploadChunks(10_000_000).map((chunk) => chunk.length)).toEqual(
      [5_000_000, 5_000_000],
    );
    expect(tiktokUploadChunks(15_000_001).map((chunk) => chunk.length)).toEqual(
      [5_000_000, 5_000_000, 5_000_001],
    );
    expect(
      tiktokEvidence({ status: "SEND_TO_USER_INBOX", inboxHandoff: true }).kind,
    ).toBe("inbox_handoff");
    expect(tiktokEvidence({ status: "PUBLISH_COMPLETE" }).kind).toBe("unknown");
  });

  it("keeps YouTube 256KiB alignment and resumes from the acknowledged range", async () => {
    expect(
      youtubeChunks(8 * 1024 * 1024 + 1).map((chunk) => chunk.length),
    ).toEqual([8 * 1024 * 1024, 1]);
    expect(() => youtubeChunks(1024, 1024)).toThrow();
    let uploadedToken = "";
    const transport: ProviderTransport = {
      request: async (_provider, request) => {
        uploadedToken = request.token ?? "";
        return new Response(null, {
          status: 308,
          headers: { range: "bytes=0-524287" },
        });
      },
    };
    const result = await youtubeUploadChunk(transport, {
      uploadUrl: "https://upload.youtube.com/session",
      token: "oauth-token",
      chunk: {
        start: 0,
        endInclusive: 524287,
        length: 524288,
        total: 2_000_000,
        final: false,
      },
      bytes: new Uint8Array(524288),
    });
    expect(result).toEqual({
      complete: false,
      nextStart: 524288,
      videoId: null,
    });
    expect(uploadedToken).toBe("oauth-token");
    const malformedRange: ProviderTransport = {
      request: async () =>
        new Response(null, {
          status: 308,
          headers: { range: "bytes=99-1000" },
        }),
    };
    await expect(
      youtubeUploadChunk(malformedRange, {
        uploadUrl: "https://upload.youtube.com/session",
        token: "token",
        chunk: {
          start: 0,
          endInclusive: 524287,
          length: 524288,
          total: 2_000_000,
          final: false,
        },
        bytes: new Uint8Array(524288),
      }),
    ).rejects.toBeInstanceOf(ProviderRequestUnknownError);
    const probeTransport: ProviderTransport = {
      request: async (_provider, request) => {
        expect(request.headers?.["Content-Range"]).toBe("bytes */2000000");
        expect(request.token).toBe("oauth-token");
        return new Response(null, {
          status: 308,
          headers: { range: "bytes=0-524287" },
        });
      },
    };
    await expect(
      youtubeProbeUpload(probeTransport, {
        uploadUrl: "https://upload.youtube.com/session",
        token: "oauth-token",
        totalBytes: 2_000_000,
      }),
    ).resolves.toMatchObject({ nextStart: 524288, complete: false });
  });

  it("accepts YouTube 308 acknowledgements through the fixed-host transport", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(null, {
          status: 308,
          headers: { range: "bytes=0-524287" },
        }),
    );
    const result = await youtubeUploadChunk(
      createProviderTransport(fetcher as typeof fetch),
      {
        uploadUrl: "https://upload.youtube.com/session?opaque=1",
        token: "test-token",
        chunk: {
          start: 0,
          endInclusive: 524287,
          length: 524288,
          total: 1_000_000,
          final: false,
        },
        bytes: new Uint8Array(524288),
      },
    );
    expect(result.nextStart).toBe(524288);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("uses server-returned LinkedIn ranges and rejects an oversized instruction", async () => {
    const fetcher = vi.fn(async () =>
      json({
        value: {
          video: "urn:li:video:abc",
          uploadToken: "opaque-upload-session",
          uploadInstructions: [
            {
              firstByte: 0,
              lastByte: 4194303,
              uploadUrl: "https://www.linkedin.com/upload/part1",
            },
            {
              firstByte: 4194304,
              lastByte: 5242879,
              uploadUrl: "https://www.linkedin.com/upload/part2",
            },
          ],
        },
      }),
    );
    const transport = createProviderTransport(fetcher as typeof fetch);
    const result = await linkedinInitializeVideo(transport, {
      version: "202610",
      token: "test",
      ownerUrn: "urn:li:person:abc",
      fileSizeBytes: 5_242_880,
    });
    expect(
      result.instructions.map((item) => [item.firstByte, item.lastByte]),
    ).toEqual([
      [0, 4_194_303],
      [4_194_304, 5_242_879],
    ]);
    const finalizeCalls: unknown[] = [];
    const finalizeTransport: ProviderTransport = {
      request: async (_provider, request) => {
        finalizeCalls.push(JSON.parse(String(request.body)) as unknown);
        return new Response(null, { status: 200 });
      },
    };
    const opaqueReceipt = "/ambry-video/signedId/example.bin";
    await linkedinFinalizeVideo(finalizeTransport, {
      version: "202610",
      token: "test",
      videoUrn: result.videoUrn,
      uploadToken: result.uploadToken,
      etagsInUploadOrder: [opaqueReceipt],
    });
    expect(finalizeCalls[0]).toMatchObject({
      finalizeUploadRequest: {
        uploadToken: "opaque-upload-session",
        uploadedPartIds: [opaqueReceipt],
      },
    });
    const oversized: ProviderTransport = {
      request: async () =>
        json({
          value: {
            video: "urn:li:video:abc",
            uploadToken: "token",
            uploadInstructions: [
              {
                firstByte: 0,
                lastByte: 16 * 1024 * 1024,
                uploadUrl: "https://www.linkedin.com/upload",
              },
            ],
          },
        }),
    };
    await expect(
      linkedinInitializeVideo(oversized, {
        version: "202610",
        token: "test",
        ownerUrn: "urn:li:organization:2",
        fileSizeBytes: 20 * 1024 * 1024,
      }),
    ).rejects.toThrow(/unsupported upload range/);
  });

  it("guards Instagram media publish behind FINISHED and fixed-host transport denies outside network", async () => {
    const transport: ProviderTransport = {
      request: async () => json({ id: "media-1" }),
    };
    await expect(
      instagramPublishReel(transport, {
        version: "v99.0",
        token: "x",
        instagramUserId: "1",
        containerId: "c",
        containerStatus: "IN_PROGRESS",
      }),
    ).rejects.toThrow(/not ready/);
    const deniedFetcher = vi.fn(async () => json({ ok: true }));
    const fixedTransport = createProviderTransport(
      deniedFetcher as typeof fetch,
    );
    await expect(
      fixedTransport.request("instagram", {
        url: "https://example.org/anything",
      }),
    ).rejects.toThrow(/allowlist/);
    expect(deniedFetcher).not.toHaveBeenCalled();
  });

  it("uses TikTok's inbox upload endpoint and preserves its handoff mode", async () => {
    let calledUrl = "";
    const transport: ProviderTransport = {
      request: async (_provider, request) => {
        calledUrl = request.url;
        return json({
          error: { code: "ok" },
          data: {
            publish_id: "publish-1",
            upload_url: "https://open-upload.tiktokapis.com/video/upload",
          },
        });
      },
    };
    const result = await tiktokInitialize(transport, {
      token: "test",
      videoSize: 5_000_000,
      title: "Caption",
      privacyLevel: "PUBLIC_TO_EVERYONE",
      mode: "inbox",
    });
    expect(calledUrl).toBe(
      "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/",
    );
    expect(result.publishId).toBe("publish-1");
  });

  it("verifies TikTok status envelope and preserves every public ID losslessly", async () => {
    const transport: ProviderTransport = {
      request: async () =>
        new Response(
          '{"data":{"publish_id":"p1","status":"PUBLISH_COMPLETE","publicaly_available_post_id":[9223372036854775001,1234567890123456789]},"error":{"code":"ok"}}',
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    };
    const result = await tiktokFetchPostStatus(transport, {
      token: "access-token",
      publishId: "p1",
    });
    expect(result).toMatchObject({ kind: "public", public: true });
    expect(result.publicIds).toEqual([
      "9223372036854775001",
      "1234567890123456789",
    ]);
    const badEnvelope: ProviderTransport = {
      request: async () =>
        json({
          data: {
            publish_id: "p1",
            status: "PUBLISH_COMPLETE",
            publicaly_available_post_id: ["123"],
          },
          error: { code: "permission_denied" },
        }),
    };
    await expect(
      tiktokFetchPostStatus(badEnvelope, { token: "x", publishId: "p1" }),
    ).resolves.toMatchObject({ kind: "unknown", public: false });
  });

  it("requires provider identity and terminal public evidence to match", async () => {
    const instagram = await instagramPublicEvidence(
      {
        request: async () =>
          json({
            id: "other-media",
            permalink: "https://www.instagram.com/p/x/",
          }),
      },
      { version: "v99.0", token: "x", mediaId: "requested-media" },
    );
    expect(instagram).toMatchObject({ kind: "unknown", public: false });

    const youtube = async (uploadStatus: string, processingStatus: string) =>
      youtubeVideoEvidence(
        {
          request: async () =>
            json({
              items: [
                {
                  id: "video-1",
                  status: { privacyStatus: "public", uploadStatus },
                  processingDetails: { processingStatus },
                },
              ],
            }),
        },
        { token: "x", videoId: "video-1" },
      );
    await expect(youtube("rejected", "succeeded")).resolves.toMatchObject({
      kind: "failed",
      public: false,
    });
    await expect(youtube("processed", "terminated")).resolves.toMatchObject({
      kind: "failed",
      public: false,
    });
    await expect(youtube("unexpected", "succeeded")).resolves.toMatchObject({
      kind: "unknown",
      public: false,
    });
    await expect(youtube("processed", "succeeded")).resolves.toMatchObject({
      kind: "public",
      public: true,
    });
  });

  it("preserves supported disclosures and rejects unsupported mandatory labels before effects", async () => {
    const tiktokBodies: string[] = [];
    const tiktok: ProviderTransport = {
      request: async (_provider, request) => {
        tiktokBodies.push(String(request.body));
        return json({
          error: { code: "ok" },
          data: {
            publish_id: "p",
            upload_url: "https://open-upload.tiktokapis.com/u",
          },
        });
      },
    };
    await expect(
      tiktokInitialize(tiktok, {
        token: "x",
        videoSize: 5_000_000,
        title: "title",
        privacyLevel: "PUBLIC_TO_EVERYONE",
        mode: "direct",
        requiredDisclosures: ["synthetic_media"],
      }),
    ).rejects.toThrow(/cannot represent/);
    await tiktokInitialize(tiktok, {
      token: "x",
      videoSize: 5_000_000,
      title: "title",
      privacyLevel: "PUBLIC_TO_EVERYONE",
      mode: "direct",
      disclosures: { isAigc: true },
      requiredDisclosures: ["synthetic_media"],
    });
    expect(JSON.parse(tiktokBodies[0]!).post_info.is_aigc).toBe(true);

    let youtubeBody = "";
    const youtube: ProviderTransport = {
      request: async (_provider, request) => {
        youtubeBody = String(request.body);
        return new Response(null, {
          status: 200,
          headers: { location: "https://upload.youtube.com/session" },
        });
      },
    };
    await expect(
      youtubeStartUpload(youtube, {
        token: "x",
        title: "title",
        description: "description",
        videoSize: 1_000_000,
        requiredDisclosures: ["paid_product_placement"],
      }),
    ).rejects.toThrow(/cannot represent/);
    await youtubeStartUpload(youtube, {
      token: "x",
      title: "title",
      description: "description",
      videoSize: 1_000_000,
      containsSyntheticMedia: true,
      hasPaidProductPlacement: true,
      requiredDisclosures: ["synthetic_media", "paid_product_placement"],
    });
    expect(JSON.parse(youtubeBody)).toMatchObject({
      status: { containsSyntheticMedia: true },
      paidProductPlacementDetails: { hasPaidProductPlacement: true },
    });

    await expect(
      instagramCreateReel(
        { request: async () => json({ id: "container" }) },
        {
          version: "v99.0",
          token: "x",
          instagramUserId: "i",
          hostedVideoUrl: "https://cdn.example.test/media.mp4",
          caption: "caption",
          requiredDisclosures: ["paid_product_placement"],
        },
      ),
    ).rejects.toThrow(/cannot represent/);
    await expect(
      linkedinCreatePublicPost(
        { request: async () => json({ id: "post" }) },
        {
          version: "202610",
          token: "x",
          authorUrn: "urn:li:person:1",
          videoUrn: "urn:li:video:1",
          caption: "caption",
          requiredDisclosures: ["synthetic_media"],
        },
      ),
    ).rejects.toThrow(/cannot represent/);
  });

  it("accepts TikTok cumulative acknowledgements for later chunks", async () => {
    const chunks = tiktokUploadChunks(15_000_000);
    const fetcher = vi.fn(
      async () =>
        new Response(null, {
          status: 206,
          headers: { "content-range": "bytes 0-9999999/15000000" },
        }),
    );
    await expect(
      tiktokUploadChunk(createProviderTransport(fetcher as typeof fetch), {
        uploadUrl: "https://upload.us.tiktokapis.com/video/upload?token=opaque",
        chunk: chunks[1]!,
        bytes: new Uint8Array(chunks[1]!.length),
      }),
    ).resolves.toMatchObject({ complete: false });
  });

  it("keeps provider response bounds active after headers and sanitizes signed request failures", async () => {
    const largeFetcher = vi.fn(
      async () => new Response(new Uint8Array(512_001), { status: 200 }),
    );
    await expect(
      createProviderTransport(largeFetcher as typeof fetch).request("youtube", {
        url: "https://www.googleapis.com/youtube/v3/videos",
      }),
    ).rejects.toBeInstanceOf(ProviderRequestUnknownError);
    const throwingFetcher = vi.fn(async () => {
      throw new Error("https://upload.youtube.com/session?token=sensitive");
    });
    await expect(
      createProviderTransport(throwingFetcher as typeof fetch).request(
        "youtube",
        {
          url: "https://upload.youtube.com/session?token=sensitive",
          method: "PUT",
          token: "sensitive",
        },
      ),
    ).rejects.toBeInstanceOf(ProviderRequestUnknownError);
    try {
      await createProviderTransport(throwingFetcher as typeof fetch).request(
        "youtube",
        {
          url: "https://upload.youtube.com/session?token=sensitive",
          method: "PUT",
          token: "sensitive",
        },
      );
    } catch (error) {
      expect(String(error)).not.toContain("sensitive");
    }
  });
});
