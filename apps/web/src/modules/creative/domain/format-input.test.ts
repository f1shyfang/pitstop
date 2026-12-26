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

const slideshowInput = {
  formatKey: "slideshow",
  modeKey: "slideshow",
  operation: "video" as const,
  prompt: "First slide: Café.\nSecond slide:  Take a seat.",
  media: [imageAsset],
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

  it.each(["Classic", "Outline", "Yellow Pop", "Off"])(
    "preserves multiline slideshow copy and the %s caption setting",
    (captionStyle) => {
      expect(
        validateGenerationFormatInput({
          ...slideshowInput,
          prompt: `  ${slideshowInput.prompt}  `,
          options: { captionStyle, language: "fr" },
        }),
      ).toMatchObject({
        ok: true,
        value: {
          prompt: slideshowInput.prompt,
          options: { captionStyle, language: "fr" },
          requiresMedia: true,
        },
      });
    },
  );

  it.each([
    ["durationSeconds", 15],
    ["audio", null],
    ["audio", false],
    ["audio", { assetId: imageAsset.assetId, version: 2 }],
  ])(
    "rejects unsupported slideshow option %s even when explicitly empty",
    (key, value) => {
      expect(
        validateGenerationFormatInput({
          ...slideshowInput,
          options: { [key]: value },
        }),
      ).toEqual({
        ok: false,
        error: {
          code: "VALIDATION_ERROR",
          message: `Option ${key} is not supported for this format mode.`,
        },
      });
    },
  );

  it("rejects the same slideshow source selected both directly and inside a set", () => {
    expect(
      validateGenerationFormatInput({
        ...slideshowInput,
        sets: [
          {
            setId: "30000000-0000-4000-8000-000000000003",
            version: 4,
            members: [{ ...imageAsset, version: imageAsset.version + 1 }],
          },
        ],
      }),
    ).toMatchObject({
      ok: false,
      error: { message: "Duplicate media or set references are not allowed." },
    });
  });

  it.each(["cutting-fruit", "on-a-walk", "netflix-documentary"])(
    "preserves supplied words and caption settings in the %s video input",
    (formatKey) => {
      const options = {
        captionStyle: "Off",
        durationSeconds: 30,
        language: "es",
      };
      expect(
        validateGenerationFormatInput({
          formatKey,
          modeKey: "video",
          operation: "video",
          prompt: "¡Hola!\nA second line.",
          options,
        }),
      ).toMatchObject({
        ok: true,
        value: { formatKey, prompt: "¡Hola!\nA second line.", options },
      });
      expect(
        validateGenerationFormatInput({
          formatKey,
          modeKey: "video",
          operation: "video",
          prompt: "¡Hola!\nA second line.",
          options: { ...options, audio: true },
        }),
      ).toMatchObject({
        ok: false,
        error: {
          message: "Option audio is not supported for this format mode.",
        },
      });
    },
  );
});
