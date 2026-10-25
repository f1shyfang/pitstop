import { describe, expect, it, vi } from "vitest";
import { createProviderTransport, type ProviderTransport } from "../transport";
import { instagramPublishReel } from "./instagram";
import { linkedinInitializeVideo } from "./linkedin";
import { tiktokEvidence, tiktokUploadChunks } from "./tiktok";
import { youtubeChunks, youtubeUploadChunk } from "./youtube";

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
    const transport: ProviderTransport = {
      request: async () =>
        new Response(null, {
          status: 308,
          headers: { range: "bytes=0-524287" },
        }),
    };
    const result = await youtubeUploadChunk(transport, {
      uploadUrl: "https://upload.youtube.com/session",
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
  });

  it("uses server-returned LinkedIn ranges and rejects an oversized instruction", async () => {
    const fetcher = vi.fn(async () =>
      json({
        value: {
          video: "urn:li:video:abc",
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
    const oversized: ProviderTransport = {
      request: async () =>
        json({
          value: {
            video: "urn:li:video:abc",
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
});
