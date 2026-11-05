import { describe, expect, it, vi } from "vitest";
import { searchSources } from "../infrastructure/providers/tavily-search";
import { validateResearchCommand } from "./research";

const config = {
  metaReady: true,
  tavilyReady: true,
  analysisReady: false,
  workerReady: true,
  privacyReady: true,
  maxCompetitors: 10,
};

describe("source research admission and transport bounds", () => {
  it.each(["", " ", "ab", "  ab  ", "a".repeat(501)])(
    "rejects invalid source query before accepting work: %j",
    async (query) => {
      expect(() =>
        validateResearchCommand({ type: "customer_sources", query }, config),
      ).toThrow("invalid_search_query");
      const transport = vi.fn();
      await expect(
        searchSources(query, { apiKey: "test-only", fetch: transport }),
      ).rejects.toThrow("invalid_search_query");
      expect(transport).not.toHaveBeenCalled();
    },
  );
  it.each(["abc", "  abc  ", "a".repeat(500)])(
    "accepts the same bounded query at admission and transport: %j",
    async (query) => {
      expect(() =>
        validateResearchCommand({ type: "customer_sources", query }, config),
      ).not.toThrow();
      const transport = vi.fn(async (_input: unknown, init?: RequestInit) => {
        expect(JSON.parse(String(init?.body)).query).toBe(query.trim());
        return Response.json({ results: [] });
      });
      await expect(
        searchSources(query, { apiKey: "test-only", fetch: transport }),
      ).resolves.toMatchObject({ observations: [] });
      expect(transport).toHaveBeenCalledTimes(1);
    },
  );
});
