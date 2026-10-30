import { describe, expect, it, vi } from "vitest";
import {
  assertMediaInput,
  inspectDecodedMediaPolicy,
} from "./decoded-media-policy";

describe("shared decoder policy", () => {
  it.each([0, -1, 104_857_601, Number.NaN])(
    "rejects invalid byte length %s before execution",
    async (length) => {
      const run = vi.fn();
      await expect(
        inspectDecodedMediaPolicy(length, "image/png", run),
      ).rejects.toThrow();
      expect(run).not.toHaveBeenCalled();
    },
  );
  it("rejects unsupported MIME before allocating a decoder", () => {
    expect(() => assertMediaInput(4, "image/svg+xml")).toThrow();
  });
  it("requires full image decoding after metadata acceptance", async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce({ stdout: "PNG 16 16" })
      .mockRejectedValueOnce(new Error("truncated"));
    await expect(
      inspectDecodedMediaPolicy(64, "image/png", run),
    ).rejects.toThrow("truncated");
    expect(run.mock.calls.map(([program]) => program)).toEqual([
      "identify",
      "convert",
    ]);
  });
  it("rejects oversized dimensions before full decoding", async () => {
    const run = vi.fn().mockResolvedValue({ stdout: "PNG 8192 8192" });
    await expect(
      inspectDecodedMediaPolicy(64, "image/png", run),
    ).rejects.toThrow("dimensions");
    expect(run).toHaveBeenCalledTimes(1);
  });
  it("rejects auxiliary streams and pronunciation duration overflow", async () => {
    for (const metadata of [
      {
        format: { format_name: "mp3", duration: "61" },
        streams: [{ codec_type: "audio", codec_name: "mp3" }],
      },
      {
        format: { format_name: "mp3", duration: "1" },
        streams: [
          { codec_type: "audio", codec_name: "mp3" },
          { codec_type: "data" },
        ],
      },
    ]) {
      const run = vi
        .fn()
        .mockResolvedValue({ stdout: JSON.stringify(metadata) });
      await expect(
        inspectDecodedMediaPolicy(64, "audio/mpeg", run),
      ).rejects.toThrow();
      expect(run).toHaveBeenCalledTimes(1);
    }
  });
  it("permits FFmpeg's MP3 decoder alias while retaining MP3 media validation", async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          format: { format_name: "mp3", duration: "1" },
          streams: [{ codec_type: "audio", codec_name: "mp3" }],
        }),
      })
      .mockResolvedValueOnce({ stdout: "" });
    await expect(
      inspectDecodedMediaPolicy(64, "audio/mpeg", run),
    ).resolves.toEqual({
      kind: "audio",
      mime: "audio/mpeg",
      durationMs: 1000,
    });
    for (const [, args] of run.mock.calls) {
      const whitelist = args[args.indexOf("-codec_whitelist") + 1];
      expect(whitelist.split(",")).toContain("mp3float");
    }
    expect(run.mock.calls.map(([program]) => program)).toEqual([
      "ffprobe",
      "ffmpeg",
    ]);
  });
  it("accepts valid video only after full decoding all audio and video streams", async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "1" },
          streams: [
            { codec_type: "video", codec_name: "h264", width: 16, height: 16 },
            { codec_type: "audio", codec_name: "aac" },
          ],
        }),
      })
      .mockResolvedValueOnce({ stdout: "" });
    await expect(
      inspectDecodedMediaPolicy(64, "video/mp4", run),
    ).resolves.toEqual({
      kind: "video",
      mime: "video/mp4",
      width: 16,
      height: 16,
      durationMs: 1000,
    });
    expect(run.mock.calls[1][0]).toBe("ffmpeg");
    expect(run.mock.calls[1][1]).toEqual(
      expect.arrayContaining([
        "-xerror",
        "0:v:0",
        "0:a?",
        "-filter_threads",
        "-filter_complex_threads",
      ]),
    );
  });
});
