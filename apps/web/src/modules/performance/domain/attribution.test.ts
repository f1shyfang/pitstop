import { describe, expect, it } from "vitest";
import { assessCoverage } from "../infrastructure/repository";
import {
  attributeLastClick,
  clickWindowStillRetained,
  learningWinner,
} from "./attribution";
import {
  adjustmentItemSchema,
  analyticsQuerySchema,
  conversionItemSchema,
  conversionsQuerySchema,
  learningRequestSchema,
  parseBigintString,
  syncRequestSchema,
  validate,
} from "./validation";

const occurredAt = new Date("2026-06-10T12:00:00.000Z");
const touchpoint = (
  id: string,
  clickedAt: string,
  namespaceId = "ns",
  tokenHash = "hash",
) => ({ id, namespaceId, tokenHash, clickedAt: new Date(clickedAt) });

describe("performance domain boundaries", () => {
  it("selects the last eligible click and breaks equal-time ties by stable ID", () => {
    const result = attributeLastClick({
      enabled: true,
      occurredAt,
      namespaceId: "ns",
      tokenHash: "hash",
      tokenRetained: true,
      touchpoints: [
        touchpoint("b", "2026-06-10T12:00:00Z"),
        touchpoint("a", "2026-06-10T12:00:00Z"),
        touchpoint("edge", "2026-06-03T12:00:00Z"),
      ],
      window: { complete: true, closedThrough: occurredAt, purgedGap: false },
    });
    expect(result).toEqual({ state: "attributed", touchpointId: "a" });
  });

  it("distinguishes a complete no-match from incomplete, purged, disabled and cross-namespace history", () => {
    const base = {
      enabled: true,
      occurredAt,
      namespaceId: "ns",
      tokenHash: "hash",
      tokenRetained: true,
      touchpoints: [touchpoint("foreign", "2026-06-10T11:00:00Z", "other")],
      window: { complete: true, closedThrough: occurredAt, purgedGap: false },
    };
    expect(attributeLastClick(base)).toEqual({
      state: "unattributed",
      touchpointId: null,
    });
    expect(
      attributeLastClick({
        ...base,
        window: {
          complete: false,
          closedThrough: occurredAt,
          purgedGap: false,
        },
      }),
    ).toEqual({ state: "unknown_history", touchpointId: null });
    expect(
      attributeLastClick({
        ...base,
        window: { complete: true, closedThrough: occurredAt, purgedGap: true },
      }).state,
    ).toBe("unknown_history");
    expect(attributeLastClick({ ...base, enabled: false })).toEqual({
      state: "disabled",
      touchpointId: null,
    });
    expect(attributeLastClick({ ...base, tokenRetained: false }).state).toBe(
      "unknown_history",
    );
  });

  it("does not infer a complete no-match after the earliest click could expire", () => {
    expect(
      clickWindowStillRetained(
        occurredAt,
        new Date(occurredAt.getTime() + 86400000 - 1),
      ),
    ).toBe(true);
    expect(
      clickWindowStillRetained(
        occurredAt,
        new Date(occurredAt.getTime() + 86400000),
      ),
    ).toBe(false);
  });

  it("uses denominator-aware heuristic comparison and hard minimums", () => {
    const result = learningWinner([
      { id: "A", impressions: BigInt("1000"), engagements: BigInt("20") },
      { id: "B", impressions: BigInt("2000"), engagements: BigInt("50") },
      {
        id: "too-small",
        impressions: BigInt("999"),
        engagements: BigInt("999"),
      },
    ]);
    expect(result?.id).toBe("B");
    expect(
      learningWinner([
        { impressions: BigInt("1000"), engagements: BigInt("20") },
      ]),
    ).toBeNull();
  });

  it("does not call a gapped, overlapping, stale or partial range complete", () => {
    const from = new Date("2026-01-01T00:00:00Z"),
      middle = new Date("2026-01-02T00:00:00Z"),
      to = new Date("2026-01-03T00:00:00Z");
    const make = (
      start: Date,
      end: Date,
      extra: Partial<{ complete: boolean; verified_at: Date }> = {},
    ) => ({
      source_id: "s",
      metric: "views",
      interval_start: start,
      interval_end: end,
      verified_at: new Date("2026-01-03T00:00:00Z"),
      complete: true,
      baseline_available: true,
      ...extra,
    });
    const base = {
      from,
      to,
      sources: ["s"],
      metric: "views",
      now: new Date("2026-01-03T00:01:00Z"),
    };
    expect(
      assessCoverage({
        ...base,
        segments: [make(from, middle), make(middle, to)],
      }).state,
    ).toBe("complete");
    expect(
      assessCoverage({ ...base, segments: [make(from, middle)] }).state,
    ).toBe("partial");
    expect(
      assessCoverage({
        ...base,
        segments: [make(from, to, { complete: false })],
      }).state,
    ).toBe("partial");
    expect(
      assessCoverage({
        ...base,
        segments: [
          make(from, to, { verified_at: new Date("2026-01-01T00:00:00Z") }),
        ],
      }).state,
    ).toBe("stale");
    expect(
      assessCoverage({ ...base, segments: [make(from, to), make(from, to)] })
        .state,
    ).toBe("partial");
  });

  it("round trips signed bigint endpoints and rejects malformed/overflow values", () => {
    expect(parseBigintString("-9223372036854775808")).toBe(
      "-9223372036854775808",
    );
    expect(
      parseBigintString("9223372036854775807", { nonNegative: true }),
    ).toBe("9223372036854775807");
    for (const invalid of [
      "+1",
      "01",
      "1.1",
      "1e3",
      "9223372036854775808",
      "-9223372036854775809",
    ]) {
      expect(() => parseBigintString(invalid)).toThrow();
    }
  });

  it("rejects unsupported analytics filters", () => {
    const valid = { from: "2026-01-01T00:00:00Z", to: "2026-01-02T00:00:00Z" };
    expect(validate(analyticsQuerySchema, valid).from).toBeInstanceOf(Date);
    expect(
      analyticsQuerySchema.safeParse({ ...valid, extra: "filter" }).success,
    ).toBe(false);
  });

  describe.each([
    { name: "analytics", schema: analyticsQuerySchema, fields: {} },
    { name: "conversions", schema: conversionsQuerySchema, fields: {} },
    {
      name: "sync",
      schema: syncRequestSchema,
      fields: { sourceId: "a156b085-9015-4e70-9d53-c2b725085030" },
    },
    {
      name: "learning",
      schema: learningRequestSchema,
      fields: { platform: "youtube", dimension: "campaignId" },
    },
  ])("$name date ranges", ({ schema, fields }) => {
    const from = "2026-01-01T00:00:00.000Z";

    it.each([
      ["equal endpoints", from],
      ["a reversed range", "2025-12-31T23:59:59.999Z"],
      ["366 days plus one millisecond", "2027-01-02T00:00:00.001Z"],
      ["a non-UTC timestamp", "2026-01-02T00:00:00+02:00"],
    ])("rejects %s", (_, to) => {
      expect(schema.safeParse({ ...fields, from, to }).success).toBe(false);
    });

    it.each([
      ["one millisecond", "2026-01-01T00:00:00.001Z"],
      ["exactly 366 days", "2027-01-02T00:00:00.000Z"],
    ])("accepts %s", (_, to) => {
      expect(schema.parse({ ...fields, from, to })).toEqual({
        ...fields,
        from: new Date(from),
        to: new Date(to),
      });
    });
  });

  it("pairs conversion amount with currency", () => {
    const event = {
      sourceEventId: "evt",
      revision: 1,
      type: "purchase",
      occurredAt: "2026-01-01T00:00:00Z",
    };
    expect(
      conversionItemSchema.safeParse({ ...event, amountMinor: "10" }).success,
    ).toBe(false);
    expect(
      conversionItemSchema.safeParse({ ...event, currency: "USD" }).success,
    ).toBe(false);
    expect(
      conversionItemSchema.safeParse({
        ...event,
        amountMinor: "10",
        currency: "USD",
      }).success,
    ).toBe(true);
  });

  it("accepts bounded signed revenue adjustments and rejects fractional/exponent inputs", () => {
    expect(
      adjustmentItemSchema.safeParse({
        sourceEventId: "order-17",
        conversionSourceEventId: "purchase-17",
        revision: 1,
        amountMinor: "-1250",
        currency: "USD",
        reason: "refund",
      }).success,
    ).toBe(true);
    for (const amountMinor of ["1.2", "1e3", "+5", "9223372036854775808"]) {
      expect(
        adjustmentItemSchema.safeParse({
          sourceEventId: "order-17",
          conversionSourceEventId: "purchase-17",
          revision: 2,
          amountMinor,
          currency: "USD",
          reason: "correction",
        }).success,
      ).toBe(false);
    }
  });
});
