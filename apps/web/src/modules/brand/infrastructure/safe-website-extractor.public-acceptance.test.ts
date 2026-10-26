import { describe, expect, it } from "vitest";
import { createSafeWebsiteExtractor } from "./safe-website-extractor";

const acceptanceEnabled =
  process.env.BRAND_PUBLIC_EXTRACTOR_ACCEPTANCE === "true";

describe.skipIf(!acceptanceEnabled)(
  "opt-in public website extractor acceptance",
  () => {
    it("retrieves bounded, sourced metadata from the fixed public example page", async () => {
      const startedAt = Date.now();
      const result = await createSafeWebsiteExtractor().extract(
        "https://example.com",
      );

      expect(result.adapterVersion).toBe("public-metadata-v1");
      expect(result.sourceUrl).toBe("https://example.com/");
      const source = new URL(result.sourceUrl);
      expect(source.protocol).toBe("https:");
      expect(source.hostname).toBe("example.com");
      expect(source.port).toBe("");
      const retrievedAtMs = Date.parse(result.retrievedAt);
      expect(new Date(retrievedAtMs).toISOString()).toBe(result.retrievedAt);
      expect(retrievedAtMs).toBeGreaterThanOrEqual(startedAt);
      expect(retrievedAtMs).toBeLessThanOrEqual(Date.now());
      expect(result.suggestions.length).toBeGreaterThan(0);
      expect(result.suggestions.length).toBeLessThanOrEqual(2);

      const name = result.suggestions.find(
        (suggestion) => suggestion.field === "name",
      );
      expect(name).toBeDefined();

      for (const suggestion of result.suggestions) {
        expect(["name", "whatYouDo"]).toContain(suggestion.field);
        expect(suggestion.value.trim().length).toBeGreaterThan(0);
        expect(suggestion.value).toBe(suggestion.value.trim());
        expect(suggestion.value.length).toBeLessThanOrEqual(
          suggestion.field === "name" ? 200 : 4000,
        );
        expect(suggestion.sourceUrl).toBe(result.sourceUrl);
        expect(suggestion.retrievedAt).toBe(result.retrievedAt);
      }
    }, 20_000);
  },
);
