import { describe, expect, it, vi } from "vitest";
import type { AdvertisingProvider } from "../domain/provider";
import { createAdvertisingServerComposition } from "./server-composition";

describe("advertising server composition", () => {
  it("caps batch candidates and returns only aggregate job outcomes", async () => {
    const observed: number[] = [];
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => [] }),
        }),
      }),
    };
    const provider = {
      availability: () => ({
        status: "unavailable",
        provider: "meta",
        reason: "test",
      }),
    } as unknown as AdvertisingProvider;
    const withMutation = vi.fn();
    const composition = createAdvertisingServerComposition({
      db: db as never,
      provider,
      creativeAssets: { withReadyAssets: vi.fn() } as never,
      credentials: { getCredential: async () => null },
      planning: { check: async () => ({ allowed: false }) },
      billing: { check: async () => ({ allowed: false }) },
      withServiceMutation: withMutation as never,
      listCandidates: async (limit) => {
        observed.push(limit);
        return [];
      },
      now: () => new Date("2026-01-01T00:00:00.000Z"),
    });
    const result = await composition.runBatch(
      { purpose: "advertising.jobs.run" } as never,
      { limit: 500, budgetMs: 90_000 },
    );
    expect(observed).toEqual([25]);
    expect(result).toEqual({
      candidates: 0,
      claimed: 0,
      accepted: 0,
      rejected: 0,
      unresolved: 0,
      manualResolutionRequired: 0,
      quarantined: 0,
      blocked: 0,
      remaining: false,
    });
    expect(withMutation).not.toHaveBeenCalled();
  });
});
