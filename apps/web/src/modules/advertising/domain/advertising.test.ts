import { describe, expect, it } from "vitest";
import {
  AdvertisingValidationError,
  canonicalSnapshot,
  formatMinorUnits,
  parseMoneyToMinorUnits,
  validateDestinationUrl,
  validateSchedule,
} from "./advertising";

describe("advertising money and schedule rules", () => {
  it("parses exact minor units without floating point", () => {
    expect(parseMoneyToMinorUnits("12.34", 2)).toBe("1234");
    expect(parseMoneyToMinorUnits("12", 0)).toBe("12");
    expect(formatMinorUnits("1234", 2)).toBe("12.34");
  });

  it.each(["1e3", "+1", "-1", "1.001", "0", "01.00", "NaN"])(
    "rejects non-canonical or unsafe money %s",
    (value) => {
      expect(() => parseMoneyToMinorUnits(value, 2)).toThrow(
        AdvertisingValidationError,
      );
    },
  );

  it("enforces max amount and known currency precision", () => {
    expect(() => parseMoneyToMinorUnits("10000000000", 2)).toThrow(
      AdvertisingValidationError,
    );
    expect(() => parseMoneyToMinorUnits("1", 5)).toThrow(
      AdvertisingValidationError,
    );
  });

  it("requires future bounded dates and an IANA timezone", () => {
    const now = new Date("2026-10-24T00:00:00.000Z");
    expect(
      validateSchedule(
        {
          startsAt: "2026-10-25T00:00:00.000Z",
          endsAt: "2026-10-26T00:00:00.000Z",
          timezone: "Australia/Sydney",
        },
        now,
      ),
    ).toEqual([]);
    expect(
      validateSchedule(
        {
          startsAt: "2026-10-23T00:00:00.000Z",
          endsAt: "2027-12-01T00:00:00.000Z",
          timezone: "Mars/Olympus",
        },
        now,
      ).map((issue) => issue.code),
    ).toEqual(
      expect.arrayContaining([
        "invalid_timezone",
        "start_not_future",
        "schedule_too_long",
      ]),
    );
  });

  it("rejects wall-clock dates that have no explicit UTC offset", () => {
    const issues = validateSchedule(
      {
        startsAt: "2030-11-03T01:30:00",
        endsAt: "2030-11-04T01:30:00",
        timezone: "America/New_York",
      },
      new Date("2026-10-24T00:00:00Z"),
    );
    expect(
      issues.filter((issue) => issue.code === "timezone_offset_required"),
    ).toHaveLength(2);
  });

  it("accepts only HTTPS destinations without credentials", () => {
    expect(validateDestinationUrl("https://example.com/path")).toEqual([]);
    expect(validateDestinationUrl("http://example.com")).not.toEqual([]);
    expect(
      validateDestinationUrl("https://user:secret@example.com"),
    ).not.toEqual([]);
  });
});

describe("canonical campaign snapshot", () => {
  it("does not depend on object key or child input order", () => {
    const first = {
      schemaVersion: 1 as const,
      campaign: {
        id: "c",
        workspaceId: "w",
        accountId: "a",
        name: "N",
        objective: null,
        lifecycle: "draft" as const,
        revision: 1,
        budgetMode: null,
        amountMinor: null,
        currency: null,
        startsAt: null,
        endsAt: null,
        timezone: null,
      },
      account: {
        id: "a",
        provider: "meta" as const,
        externalAccountId: "act_1",
        name: "A",
        currency: "USD",
        timezone: "UTC",
        revision: 1,
      },
      adSets: [
        {
          id: "b",
          name: "B",
          targeting: {},
          placements: {},
          startsAt: null,
          endsAt: null,
          ads: [
            {
              id: "z",
              name: "Z",
              creativeReference: null,
              creativeVersion: null,
              providerImageHash: null,
              pageId: null,
              message: null,
              destinationUrl: null,
            },
          ],
        },
        {
          id: "a",
          name: "A",
          targeting: {},
          placements: {},
          startsAt: null,
          endsAt: null,
          ads: [],
        },
      ],
    };
    const second = { ...first, adSets: [...first.adSets].reverse() };
    expect(canonicalSnapshot(first)).toBe(canonicalSnapshot(second));
  });
});
