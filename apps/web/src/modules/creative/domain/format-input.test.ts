import { describe, expect, it } from "vitest";
import { validateGenerationFormatInput } from "./format-input";

const imageAsset = {
  assetId: "10000000-0000-4000-8000-000000000001",
  version: 2,
};
const videoAsset = {
  assetId: "20000000-0000-4000-8000-000000000002",
  version: 1,
};

describe("generation format input validation", () => {
  it("canonicalizes a supported AI image request without copying caller source references", () => {
    const result = validateGenerationFormatInput({
      formatKey: "ai",
      modeKey: "ai:image",
      operation: "image",
      prompt: "  A paper kite over the sea  ",
      options: { aspectRatio: "1:1", seed: 42 },
      media: [imageAsset],
    });

    expect(result).toEqual({
      ok: true,
      value: {
        formatKey: "ai",
        modeKey: "ai:image",
        operation: "image",
        prompt: "A paper kite over the sea",
        options: { aspectRatio: "1:1", seed: 42 },
        requiresMedia: false,
      },
    });
    if (result.ok) {
      expect(result.value).not.toHaveProperty("media");
      expect(result.value).not.toHaveProperty("sets");
    }
  });

  it("rejects unknown formats, modes, and mismatched operations", () => {
    expect(
      validateGenerationFormatInput({
        formatKey: "imaginary-format",
        modeKey: "video",
        operation: "video",
        prompt: "A prompt",
      }),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR" } });
    expect(
      validateGenerationFormatInput({
        formatKey: "ai",
        modeKey: "video",
        operation: "video",
        prompt: "A prompt",
      }),
    ).toMatchObject({ ok: false });
    expect(
      validateGenerationFormatInput({
        formatKey: "ai",
        modeKey: "ai:image",
        operation: "video",
        prompt: "A prompt",
      }),
    ).toMatchObject({ ok: false });
  });

  it("rejects unsupported options and out-of-range values instead of silently dropping them", () => {
    expect(
      validateGenerationFormatInput({
        formatKey: "talking-head-ugc",
        modeKey: "video",
        operation: "video",
        prompt: "A script",
        options: { aspectRatio: "1:1" },
      }),
    ).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("not supported") },
    });
    expect(
      validateGenerationFormatInput({
        formatKey: "ai",
        modeKey: "ai:image",
        operation: "image",
        prompt: "A prompt",
        options: { aspectRatio: "3:2" },
      }),
    ).toMatchObject({ ok: false });
    expect(
      validateGenerationFormatInput({
        formatKey: "ai",
        modeKey: "ai:image",
        operation: "image",
        prompt: "A prompt",
        options: { provider_private_option: "surprise" },
      }),
    ).toMatchObject({ ok: false });
  });

  it("requires media for formats with a source prerequisite and for slideshows", () => {
    for (const formatKey of [
      "product-spokesperson",
      "speaking-hook",
      "character-swap",
      "slideshow",
    ]) {
      const modeKey = formatKey === "slideshow" ? "slideshow" : "video";
      expect(
        validateGenerationFormatInput({
          formatKey,
          modeKey,
          operation: "video",
          prompt: "A prompt or script",
        }),
      ).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining("verified media") },
      });
    }

    expect(
      validateGenerationFormatInput({
        formatKey: "speaking-hook",
        modeKey: "video",
        operation: "video",
        prompt: "A script",
        media: [videoAsset],
      }),
    ).toMatchObject({ ok: true, value: { requiredMediaType: "video" } });
  });

  it("validates versioned ordered set members and rejects duplicate source IDs", () => {
    const setRef = {
      setId: "30000000-0000-4000-8000-000000000003",
      version: 4,
      members: [imageAsset],
    };
    expect(
      validateGenerationFormatInput({
        formatKey: "slideshow",
        modeKey: "slideshow",
        operation: "video",
        prompt: "Write captions",
        sets: [setRef],
      }),
    ).toMatchObject({
      ok: true,
      value: { modeKey: "slideshow", requiresMedia: true },
    });
    expect(
      validateGenerationFormatInput({
        formatKey: "custom",
        modeKey: "video",
        operation: "video",
        prompt: "Use these files",
        media: [imageAsset, imageAsset],
      }),
    ).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("Duplicate") },
    });
    expect(
      validateGenerationFormatInput({
        formatKey: "slideshow",
        modeKey: "slideshow",
        operation: "video",
        prompt: "Write captions",
        sets: [{ ...setRef, members: [] }],
      }),
    ).toMatchObject({ ok: false });
  });
});
