import { describe, expect, it } from "vitest";
import { anchoredMonth, annualGrantStarts } from "./subscriptions";

describe("anchor-based subscription grant dates", () => {
  it("clamps each month from the original month-end anchor", () => {
    const anchor = new Date("2024-01-31T09:30:00.000Z");
    expect(anchoredMonth(anchor, 1).toISOString()).toBe(
      "2024-02-29T09:30:00.000Z",
    );
    expect(anchoredMonth(anchor, 2).toISOString()).toBe(
      "2024-03-31T09:30:00.000Z",
    );
    expect(anchoredMonth(anchor, 12).toISOString()).toBe(
      "2025-01-31T09:30:00.000Z",
    );
  });

  it("issues only grant starts inside the verified annual paid interval", () => {
    const anchor = new Date("2025-01-31T00:00:00.000Z");
    const paidEnd = new Date("2026-01-31T00:00:00.000Z");
    const starts = annualGrantStarts(anchor, paidEnd);
    expect(starts).toHaveLength(12);
    expect(starts[1].toISOString()).toBe("2025-02-28T00:00:00.000Z");
    expect(starts[2].toISOString()).toBe("2025-03-31T00:00:00.000Z");
    expect(starts.at(-1)?.toISOString()).toBe("2025-12-31T00:00:00.000Z");
  });
});
