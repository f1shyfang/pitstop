import { describe, expect, it } from "vitest";
import {
  createDecodedMediaProbe,
  isDecodedMediaProbeAvailable,
} from "./decoded-media-probe";

describe("decoded media probe availability", () => {
  it("fails closed when any required sandbox executable is missing", () => {
    const config = {
      ffprobePath: "/missing/ffprobe",
      ffmpegPath: "/missing/ffmpeg",
      identifyPath: "/missing/identify",
      convertPath: "/missing/convert",
      bwrapPath: "/missing/bwrap",
      prlimitPath: "/missing/prlimit",
    };
    expect(isDecodedMediaProbeAvailable(config)).toBe(false);
    expect(() => createDecodedMediaProbe(config)).toThrow(
      "network and process-isolated sandbox",
    );
  });
});
