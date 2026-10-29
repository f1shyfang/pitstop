import { describe, expect, it } from "vitest";
import {
  AdvertisingValidationError,
  canonicalSnapshot,
  formatMinorUnits,
  parseMoneyToMinorUnits,
  projectCampaignBudgetLimits,
  validateCampaignBudget,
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

describe("account budget capability projection", () => {
  it("keeps exact positive decimal strings and omits malformed facts", () => {
    expect(
      projectCampaignBudgetLimits({
        minimumDailyMinor: "0001",
        minimumLifetimeMinor: "200",
        maximumBudgetMinor: "999999999999999999999999",
        ignored: "not a budget limit",
      }),
    ).toEqual({
      minimumDailyMinor: "0001",
      minimumLifetimeMinor: "200",
      maximumBudgetMinor: "999999999999999999999999",
    });
    for (const malformed of [
      "",
      "0",
      "+1",
      "-1",
      " 1",
      "1 ",
      "1.0",
      "1e3",
      1,
      null,
      {},
      [],
    ]) {
      expect(
        projectCampaignBudgetLimits({ minimumDailyMinor: malformed }),
      ).toEqual({});
    }
    expect(projectCampaignBudgetLimits(null)).toEqual({});
  });

  it.each([
    [
      "daily",
      "100",
      { minimumDailyMinor: "100", maximumBudgetMinor: "200" },
      [],
    ],
    [
      "daily",
      "200",
      { minimumDailyMinor: "100", maximumBudgetMinor: "200" },
      [],
    ],
    [
      "lifetime",
      "101",
      { minimumLifetimeMinor: "100", maximumBudgetMinor: "200" },
      [],
    ],
    [
      "daily",
      "99",
      { minimumDailyMinor: "100", maximumBudgetMinor: "200" },
      ["provider_budget_limit"],
    ],
    [
      "lifetime",
      "201",
      { minimumLifetimeMinor: "100", maximumBudgetMinor: "200" },
      ["provider_budget_limit"],
    ],
    [
      "daily",
      "100",
      { minimumDailyMinor: "100", maximumBudgetMinor: "99" },
      ["limits_unverified"],
    ],
    ["daily", "100", { minimumDailyMinor: "100" }, ["limits_unverified"]],
    [
      "lifetime",
      "100",
      { minimumLifetimeMinor: "100", maximumBudgetMinor: "200" },
      [],
    ],
    [
      "daily",
      "999999999999",
      { minimumDailyMinor: "1", maximumBudgetMinor: "999999999999999999999" },
      [],
    ],
  ] as const)(
    "validates %s amount %s against selected provider bounds",
    (budgetMode, amountMinor, limits, expectedCodes) => {
      expect(
        validateCampaignBudget({ budgetMode, amountMinor, limits }).map(
          (item) => item.code,
        ),
      ).toEqual(expectedCodes);
    },
  );

  it.each(["", "NaN", "1.0", "1e3", "+1", "-1", "0", 1, null, {}, []])(
    "returns a bounded amount issue for malformed amount %s without throwing",
    (amountMinor) => {
      expect(() =>
        validateCampaignBudget({
          budgetMode: "daily",
          amountMinor,
          limits: {
            minimumDailyMinor: "1",
            maximumBudgetMinor: "999999999999",
          },
        }),
      ).not.toThrow();
      expect(
        validateCampaignBudget({
          budgetMode: "daily",
          amountMinor,
          limits: {
            minimumDailyMinor: "1",
            maximumBudgetMinor: "999999999999",
          },
        }).map((item) => item.path),
      ).toEqual(["amountMinor"]);
    },
  );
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
