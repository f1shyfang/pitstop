import { describe, expect, it } from "vitest";
import { createVariantSchema } from "./contracts";
import { workspaceWritingLanguage } from "./writing-language";

describe("Creative draft writing language", () => {
  it("keeps omission distinct from an explicit language and a reviewed default", () => {
    const saved = createVariantSchema.parse({ script: "Keep my text" });
    expect(saved).not.toHaveProperty("language");
    expect(createVariantSchema.parse({ language: "en" })).toMatchObject({
      language: "en",
    });
    const languagePreference = { version: 3, language: "es" };
    expect(
      createVariantSchema.parse({
        input: { options: { language: "es" } },
        languagePreference,
      }),
    ).toMatchObject({ languagePreference });
  });
  it("supports only exact, existing Creative languages", () => {
    expect(
      ["English", "Spanish", "French", "German"].map(workspaceWritingLanguage),
    ).toEqual(["en", "es", "fr", "de"]);
    for (const other of [
      "Arabic",
      "Chinese",
      "Dutch",
      "Hindi",
      "Indonesian",
      "Italian",
      "Japanese",
      "Korean",
      "Portuguese",
      "Thai",
      "Turkish",
      "Vietnamese",
      "ar",
      "ES",
      "english",
      "",
    ]) {
      expect(workspaceWritingLanguage(other)).toBeNull();
    }
  });
  it.each([
    { language: "en", languagePreference: { language: "en", version: 1 } },
    { language: "fr", input: { options: { language: "de" } } },
    {
      languagePreference: { version: 1, language: "de" },
      input: { options: { language: "es" } },
    },
    { languagePreference: { version: 1, language: "fr", source: "workspace" } },
    { languagePreference: { version: 0, language: "es" } },
    { languagePreference: { version: 2147483648, language: "es" } },
    { languagePreference: { version: 1.5, language: "es" } },
    { languagePreference: { version: 1, language: "pt" } },
    {
      input: {
        writingLanguage: { source: "workspace", version: 4, language: "fr" },
      },
    },
    { input: { options: { language: "pt" } } },
    { input: { options: { language: null } } },
  ])(
    "refuses conflicting, unsupported or caller-minted provenance %#",
    (command) => {
      expect(createVariantSchema.safeParse(command).success).toBe(false);
    },
  );
});
