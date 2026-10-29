import { describe, expect, it } from "vitest";
import { cumulativeBoundaryDelta } from "./cumulative";

const from = new Date("2026-01-01T00:00:00.000Z");
const to = new Date("2026-01-02T00:00:00.000Z");

describe("cumulative boundary deltas", () => {
  it("subtracts exact same-epoch boundaries without converting bigint precision", () => {
    expect(
      cumulativeBoundaryDelta({
        metric: "views",
        from,
        to,
        baseline: {
          intervalEnd: from,
          counterEpoch: "period-4",
          value: "9007199254740993000",
          amountMinor: null,
          currency: null,
        },
        endpoint: {
          intervalEnd: to,
          counterEpoch: "period-4",
          value: "9007199254740993050",
          amountMinor: null,
          currency: null,
        },
      }),
    ).toEqual({ value: "50", amountMinor: null, currency: null });
  });

  it("keeps missing, mismatched, reset and currency-incompatible boundaries unknown", () => {
    const baseline = {
      intervalEnd: from,
      counterEpoch: "period-4",
      value: "100",
      amountMinor: "1000",
      currency: "USD",
    };
    const endpoint = {
      intervalEnd: to,
      counterEpoch: "period-4",
      value: "150",
      amountMinor: "1200",
      currency: "USD",
    };
    const unknown = { value: null, amountMinor: null, currency: null };
    expect(
      cumulativeBoundaryDelta({
        metric: "views",
        from,
        to,
        baseline: undefined,
        endpoint,
      }),
    ).toEqual(unknown);
    expect(
      cumulativeBoundaryDelta({
        metric: "views",
        from,
        to,
        baseline,
        endpoint: { ...endpoint, counterEpoch: "period-5" },
      }),
    ).toEqual(unknown);
    expect(
      cumulativeBoundaryDelta({
        metric: "views",
        from,
        to,
        baseline,
        endpoint: { ...endpoint, value: "99" },
      }),
    ).toEqual(unknown);
    expect(
      cumulativeBoundaryDelta({
        metric: "spend",
        from,
        to,
        baseline,
        endpoint: { ...endpoint, currency: "CAD" },
      }),
    ).toEqual(unknown);
  });
});
