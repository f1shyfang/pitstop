import { describe, expect, it } from "vitest";
import { createVariantSchema } from "./contracts";
import { studioGenerationCapabilities } from "./generation-catalog";
import {
  staticTextDraftCapability,
  staticTextStyles,
} from "./static-text-draft";

const composition = { version: 1, text: "  Keep\r\n\t日本語✨  " };
const input = {
  formatKey: "wall-of-text",
  modeKey: "image",
  staticTextComposition: composition,
};
const source = { assetId: "00000000-0000-4000-8000-000000000001", version: 1 };
describe("static Wall of Text draft inputs", () => {
  it("preserves incomplete, multiline and exact limit text without choosing a style or rewriting whitespace", () => {
    for (const text of [
      "",
      "   \n",
      composition.text,
      "漢".repeat(10_000),
      "😀".repeat(5000),
    ]) {
      const value = {
        input: { ...input, staticTextComposition: { version: 1, text } },
        language: "en",
      };
      expect(createVariantSchema.parse(value)).toEqual(value);
    }
  });
  it.each(staticTextStyles)(
    "retains explicit %s as a draft choice",
    (textStyle) => {
      const value = {
        input: {
          ...input,
          media: [],
          sets: [],
          options: {},
          staticTextComposition: { ...composition, textStyle },
        },
        languagePreference: { language: "en", version: 1 },
      };
      expect(createVariantSchema.parse(value)).toEqual(value);
    },
  );
  it.each([
    null,
    [],
    {},
    { text: "unversioned" },
    { ...composition, version: 2 },
    { ...composition, textStyle: "custom" },
    { ...composition, font: "custom" },
    { ...composition, textStyle: null },
    ...[
      "x".repeat(10001),
      "\u0000",
      "\u0080",
      "\u007f",
      "\u000b",
      "\ud800",
      "\udfed",
    ].map((text) => ({ ...composition, text })),
  ])(
    "rejects unknown and non-text composition values %#",
    (staticTextComposition) => {
      expect(
        createVariantSchema.safeParse({
          input: { ...input, staticTextComposition },
        }).success,
      ).toBe(false);
    },
  );
  it.each([
    { modeKey: "video" },
    { formatKey: "ai" },
    { modeKey: "ai:image" },
    { options: { language: "en" } },
    { options: { durationSeconds: 1 } },
    { options: [] },
    { prompt: "" },
    { script: "text" },
    { duration: 5 },
    { captionStyle: "clean" },
    { other: true },
    { media: [source] },
    { sets: [{ setId: source.assetId, version: 1, members: [source] }] },
    { slideComposition: { version: 1, slides: [] } },
  ])("rejects mixed formats, unsupported controls and media %#", (extra) => {
    expect(
      createVariantSchema.safeParse({ input: { ...input, ...extra } }).success,
    ).toBe(false);
  });
  it("excludes even an empty top-level script but leaves legacy image drafts untouched", () => {
    expect(createVariantSchema.safeParse({ input, script: "" }).success).toBe(
      false,
    );
    const legacy = {
      input: {
        formatKey: "wall-of-text",
        modeKey: "image",
        prompt: "original",
      },
      script: "legacy",
    };
    expect(createVariantSchema.parse(legacy)).toEqual(legacy);
  });
  it("advertises exact image draft support without admitting the format to a configured AI image model", () => {
    const rows = studioGenerationCapabilities(
      [{ id: "configured", label: "Example", operation: "image" }],
      true,
    );
    const wall = rows.find((row) => row.formatKey === "wall-of-text");
    expect(wall).toMatchObject({
      modeKey: "image",
      available: false,
      models: [],
      options: [],
      draftInput: {
        staticTextComposition: {
          version: 1,
          maxTextLength: 10000,
          textStyles: staticTextStyles,
        },
      },
    });
    expect(
      rows.flatMap((row) =>
        row.draftInput && "staticTextComposition" in row.draftInput
          ? [row.formatKey]
          : [],
      ),
    ).toEqual(["wall-of-text"]);
    expect(staticTextDraftCapability("wall-of-text", "video")).toBeNull();
    expect(staticTextDraftCapability("ai", "image")).toBeNull();
  });
});
