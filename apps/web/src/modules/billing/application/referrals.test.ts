import { describe, expect, it } from "vitest";
import {
  commissionMinor,
  cumulativeReversal,
  eligibleNetMinor,
  referralAnniversary,
} from "./referrals";

describe("referral accounting arithmetic", () => {
  it("uses a half-open first-year window and clamps leap day to February 28", () => {
    const anchor = new Date("2024-02-29T10:15:00.000Z");
    const end = referralAnniversary(anchor);
    expect(end.toISOString()).toBe("2025-02-28T10:15:00.000Z");
    expect(
      eligibleNetMinor({
        netMinor: BigInt(1000),
        lineStart: new Date("2025-02-28T10:15:00.000Z"),
        lineEnd: new Date("2025-03-01T10:15:00.000Z"),
        eligibleStart: anchor,
        eligibleEnd: end,
      }),
    ).toBe(BigInt(0));
  });

  it("allocates eligible service revenue with integer minor-unit rounding", () => {
    const allocated = eligibleNetMinor({
      netMinor: BigInt(101),
      lineStart: new Date("2026-01-01T00:00:00.000Z"),
      lineEnd: new Date("2026-01-03T00:00:00.000Z"),
      eligibleStart: new Date("2026-01-02T00:00:00.000Z"),
      eligibleEnd: new Date("2026-02-01T00:00:00.000Z"),
    });
    expect(allocated).toBe(BigInt(50));
    expect(commissionMinor(allocated, 1000)).toBe(BigInt(5));
    expect(
      eligibleNetMinor({
        netMinor: BigInt(50),
        lineStart: new Date("2025-01-01T00:00:00.000Z"),
        lineEnd: new Date("2025-02-01T00:00:00.000Z"),
        eligibleStart: new Date("2026-01-01T00:00:00.000Z"),
        eligibleEnd: new Date("2027-01-01T00:00:00.000Z"),
      }),
    ).toBe(BigInt(0));
  });

  it("reverses refunds cumulatively without double reversing", () => {
    const first = cumulativeReversal({
      commissionMinor: BigInt(100),
      refundedNetMinor: BigInt(499),
      originalNetMinor: BigInt(1000),
      previouslyReversedMinor: BigInt(0),
    });
    expect(first).toBe(BigInt(49));
    const second = cumulativeReversal({
      commissionMinor: BigInt(100),
      refundedNetMinor: BigInt(501),
      originalNetMinor: BigInt(1000),
      previouslyReversedMinor: first,
    });
    expect(second).toBe(BigInt(1));
    expect(
      cumulativeReversal({
        commissionMinor: BigInt(100),
        refundedNetMinor: BigInt(2000),
        originalNetMinor: BigInt(1000),
        previouslyReversedMinor: BigInt(100),
      }),
    ).toBe(BigInt(0));
  });
});
