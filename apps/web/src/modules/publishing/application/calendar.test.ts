import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";
import { PublishingError } from "../domain/errors";
import { calendarRange } from "../domain/time";
import {
  encodePublishingCalendarCursor,
  parsePublishingCalendarCursor,
  parsePublishingCalendarQuery,
  projectPublishingCalendarItem,
} from "./calendar";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const placementId = "10000000-0000-4000-8000-000000000001";

function query(input: Record<string, string> = {}) {
  const values = new URLSearchParams({
    from: "2026-10-01T00:00:00Z",
    to: "2026-10-02T00:00:00Z",
    timezone: "UTC",
    ...input,
  });
  return parsePublishingCalendarQuery(values, workspaceId);
}

function expectValidation(callback: () => unknown) {
  try {
    callback();
    throw new Error("Expected a validation error.");
  } catch (error) {
    expect(error).toBeInstanceOf(PublishingError);
    expect(error).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Calendar query is invalid.",
    });
  }
}

function storedRow(
  scheduledAt: string,
  overrides: Partial<Parameters<typeof projectPublishingCalendarItem>[0]> = {},
) {
  return {
    placementId,
    revision: 4,
    state: "awaiting_user_action",
    reason: "action required",
    scheduledAt,
    sourceTimeZone: "Australia/Sydney",
    chosenOffset: "+11:00",
    ...overrides,
  };
}

describe("Publishing calendar query and cursor helpers", () => {
  it("normalizes exact microsecond UTC instants, defaults the page size, and accepts history", () => {
    const parsed = query({
      from: "2020-01-02T03:04:05.123456+02:30",
      to: "2020-01-02T04:04:05.123456+02:30",
      timezone: "Etc/UTC",
    });
    expect(parsed).toMatchObject({
      from: "2020-01-02T00:34:05.123456Z",
      to: "2020-01-02T01:34:05.123456Z",
      timeZone: "UTC",
      limit: 50,
      cursor: null,
    });
  });

  it("accepts exact microseconds and rejects submicrosecond bounds instead of rounding", () => {
    expect(query({ from: "2026-10-01T00:00:00.123456Z" }).from).toBe(
      "2026-10-01T00:00:00.123456Z",
    );
    expectValidation(() => query({ from: "2026-10-01T00:00:00.123456001Z" }));
    expectValidation(() => query({ to: "2026-10-02T00:00:00.000000001Z" }));
  });

  it("accepts UTC years 0001 through 9999 and validates the instant year after offsets", () => {
    const lower = query({
      from: "0001-01-01T00:00:00.000000Z",
      to: "0001-01-01T00:00:00.000001Z",
    });
    expect(lower.from).toBe("0001-01-01T00:00:00.000000Z");
    const lowerOffsetCrossing = query({
      from: "0000-12-31T23:00:00-01:00",
      to: "0001-01-01T00:00:00.000001Z",
    });
    expect(lowerOffsetCrossing.from).toBe("0001-01-01T00:00:00.000000Z");
    const upper = query({
      from: "9999-12-31T23:59:59.999998Z",
      to: "9999-12-31T23:59:59.999999Z",
    });
    expect(upper.to).toBe("9999-12-31T23:59:59.999999Z");
    expectValidation(() =>
      query({
        from: "0001-01-01T00:00:00+00:01",
        to: "0001-01-01T00:00:00.000001Z",
      }),
    );
    expectValidation(() =>
      query({
        from: "9999-12-31T23:59:59.999998Z",
        to: "9999-12-31T23:59:59.999999-00:01",
      }),
    );
    expectValidation(() => query({ from: "0000-12-31T23:59:59Z" }));
    expectValidation(() => query({ from: "+010000-01-01T00:00:00Z" }));
  });

  it("validates a positive half-open range and its elapsed-day bound", () => {
    expectValidation(() =>
      query({ from: "2026-10-01T00:00:00Z", to: "2026-10-01T00:00:00Z" }),
    );
    expectValidation(() =>
      query({ from: "2026-10-02T00:00:00Z", to: "2026-10-01T00:00:00Z" }),
    );
    const ninetyThreeDays = Temporal.Instant.from("2026-10-01T00:00:00Z")
      .add({ hours: 93 * 24 })
      .toString();
    expect(
      query({ from: "2026-10-01T00:00:00Z", to: ninetyThreeDays }).to,
    ).toBe(ninetyThreeDays.replace("Z", ".000000Z"));
    const overLimit = Temporal.Instant.from("2026-10-01T00:00:00Z")
      .add({ hours: 93 * 24, microseconds: 1 })
      .toString({ fractionalSecondDigits: 6 });
    expectValidation(() =>
      query({ from: "2026-10-01T00:00:00Z", to: overLimit }),
    );
  });

  it("keeps local calendar days at Sydney's 23/25-hour transitions and month rollover", () => {
    const dayRange = (date: string, timeZone: string) => {
      const startDate = Temporal.PlainDate.from(date);
      const start = startDate
        .toZonedDateTime({ timeZone, plainTime: "00:00" })
        .toInstant();
      const end = startDate
        .add({ days: 1 })
        .toZonedDateTime({ timeZone, plainTime: "00:00" })
        .toInstant();
      return { start, end };
    };
    const spring = dayRange("2026-10-04", "Australia/Sydney");
    const fall = dayRange("2026-04-05", "Australia/Sydney");
    const december = calendarRange(2026, 12, "UTC");
    expect(spring.end.epochNanoseconds - spring.start.epochNanoseconds).toBe(
      BigInt(23) * BigInt(3_600_000_000_000),
    );
    expect(fall.end.epochNanoseconds - fall.start.epochNanoseconds).toBe(
      BigInt(25) * BigInt(3_600_000_000_000),
    );
    expect(december).toEqual({
      start: "2026-12-01T00:00:00Z",
      end: "2027-01-01T00:00:00Z",
    });
  });

  it("rejects duplicate and unknown parameters, invalid page sizes, and fixed-offset zones", () => {
    const repeated = new URLSearchParams(
      "from=2026-10-01T00%3A00%3A00Z&from=2026-10-01T00%3A00%3A00Z&to=2026-10-02T00%3A00%3A00Z&timezone=UTC",
    );
    expectValidation(() => parsePublishingCalendarQuery(repeated, workspaceId));
    expectValidation(() => query({ extra: "1" }));
    for (const limit of ["0", "01", "101", "1.0", "abc"]) {
      expectValidation(() => query({ limit }));
    }
    expect(query({ limit: "1" }).limit).toBe(1);
    expect(query({ limit: "100" }).limit).toBe(100);
    expectValidation(() => query({ timezone: "+05:30" }));
    expectValidation(() => query({ timezone: "-0400" }));
    expectValidation(() => query({ timezone: "Z" }));
    expectValidation(() => query({ timezone: "Not/AZone" }));
  });

  it("binds opaque cursors to workspace, normalized range, and canonical display zone", () => {
    const parsed = query({
      from: "2026-10-01T00:00:00.123456Z",
      to: "2026-10-02T00:00:00.123456Z",
      timezone: "America/New_York",
    });
    const cursor = encodePublishingCalendarCursor(parsed, {
      scheduledAt: "2026-10-01T12:34:56.123456Z",
      placementId,
    });
    const withCursor = parsePublishingCalendarQuery(
      new URLSearchParams({
        from: parsed.from,
        to: parsed.to,
        timezone: parsed.timeZone,
        cursor,
      }),
      workspaceId,
    );
    expect(withCursor.cursor).toEqual({
      scheduledAt: "2026-10-01T12:34:56.123456Z",
      placementId,
    });
    expectValidation(() =>
      parsePublishingCalendarQuery(
        new URLSearchParams({
          from: parsed.from,
          to: parsed.to,
          timezone: parsed.timeZone,
          cursor,
        }),
        "00000000-0000-4000-8000-000000000099",
      ),
    );
    expectValidation(() =>
      parsePublishingCalendarQuery(
        new URLSearchParams({
          from: parsed.from,
          to: parsed.to,
          timezone: "UTC",
          cursor,
        }),
        workspaceId,
      ),
    );
    expectValidation(() =>
      parsePublishingCalendarQuery(
        new URLSearchParams({
          from: parsed.from,
          to: "2026-10-02T00:00:00.123457Z",
          timezone: parsed.timeZone,
          cursor,
        }),
        workspaceId,
      ),
    );
    expectValidation(() => parsePublishingCalendarCursor(`${cursor}=`, parsed));
    expectValidation(() =>
      parsePublishingCalendarQuery(
        new URLSearchParams({
          from: parsed.from,
          to: parsed.to,
          timezone: parsed.timeZone,
          cursor: "x".repeat(2049),
        }),
        workspaceId,
      ),
    );
  });

  it("binds preferred calendar cursors to the saved preference version", () => {
    const preferred = query({ preferenceVersion: "7" });
    const item = { scheduledAt: preferred.from, placementId };
    const cursor = encodePublishingCalendarCursor(preferred, item);
    expect(parsePublishingCalendarCursor(cursor, preferred)).toEqual(item);
    expectValidation(() => parsePublishingCalendarCursor(cursor, query({})));
    expectValidation(() =>
      parsePublishingCalendarCursor(cursor, query({ preferenceVersion: "8" })),
    );
    for (const invalid of ["0", "01", "-2", "2147483648"]) {
      expectValidation(() => query({ preferenceVersion: invalid }));
    }
  });

  it("rejects noncanonical, malformed, wrong-version, and out-of-range cursor payloads", () => {
    const scope = query({
      from: "2026-10-01T00:00:00.000000Z",
      to: "2026-10-02T00:00:00.000000Z",
      timezone: "UTC",
    });
    const token = (payload: unknown) =>
      Buffer.from(JSON.stringify(payload)).toString("base64url");
    const valid = {
      v: 1,
      workspaceId,
      from: scope.from,
      to: scope.to,
      timeZone: scope.timeZone,
      scheduledAt: "2026-10-01T00:00:00.123456Z",
      placementId,
    };
    for (const payload of [
      { ...valid, v: 2 },
      { ...valid, unexpected: true },
      { ...valid, scheduledAt: "2026-10-01T00:00:00.123456001Z" },
      { ...valid, scheduledAt: "2026-10-02T00:00:00.000000Z" },
      { ...valid, placementId: "not-a-uuid" },
      { ...valid, placementId: "10000000-0000-4000-8000-00000000000A" },
    ]) {
      expectValidation(() =>
        parsePublishingCalendarCursor(token(payload), scope),
      );
    }
    expectValidation(() =>
      parsePublishingCalendarCursor("not-base64-json", scope),
    );
    expectValidation(() => parsePublishingCalendarCursor("", scope));
  });
});

describe("Publishing calendar timezone projection", () => {
  it("derives local display values while preserving the scheduled UTC instant", () => {
    const row = storedRow("2026-10-03T16:45:00.123456Z");
    const sydney = projectPublishingCalendarItem(row, "Australia/Sydney");
    const newYork = projectPublishingCalendarItem(row, "America/New_York");
    expect(sydney).toMatchObject({
      scheduledAt: row.scheduledAt,
      displayDate: "2026-10-04",
      displayTime: "03:45:00.123456",
      displayOffset: "+11:00",
    });
    expect(newYork.scheduledAt).toBe(row.scheduledAt);
    expect(newYork.displayDate).toBe("2026-10-03");
    expect(newYork.displayOffset).toBe("-04:00");
  });

  it("keeps the two Sydney fall-fold instants distinct despite matching local times", () => {
    const earlier = projectPublishingCalendarItem(
      storedRow("2026-04-04T15:30:00.000001Z"),
      "Australia/Sydney",
    );
    const later = projectPublishingCalendarItem(
      storedRow("2026-04-04T16:30:00.000001Z"),
      "Australia/Sydney",
    );
    expect(earlier.displayDate).toBe("2026-04-05");
    expect(later.displayDate).toBe("2026-04-05");
    expect(earlier.displayTime).toBe(later.displayTime);
    expect([earlier.displayOffset, later.displayOffset]).toEqual([
      "+11:00",
      "+10:00",
    ]);
    expect(earlier.scheduledAt).not.toBe(later.scheduledAt);
  });

  it("displays half-hour transitions and local years outside the stored UTC year range", () => {
    const lordHowe = projectPublishingCalendarItem(
      storedRow("2026-10-03T15:45:00.000000Z"),
      "Australia/Lord_Howe",
    );
    expect(lordHowe).toMatchObject({
      displayDate: "2026-10-04",
      displayTime: "02:45:00",
      displayOffset: "+11:00",
    });
    const yearCrossing = projectPublishingCalendarItem(
      storedRow("9999-12-31T12:00:00.000000Z"),
      "Pacific/Kiritimati",
    );
    expect(yearCrossing.displayDate).toBe("+010000-01-01");
    expect(yearCrossing.scheduledAt).toBe("9999-12-31T12:00:00.000000Z");
  });

  it("rejects unrepresentable stored timestamps with a controlled error", () => {
    expect(() =>
      projectPublishingCalendarItem(storedRow("infinity"), "UTC"),
    ).toThrow(
      new PublishingError(
        "CONFLICT",
        "A calendar timestamp cannot be represented safely.",
      ),
    );
    expect(() =>
      projectPublishingCalendarItem(
        storedRow("2026-10-01T00:00:00.123456001Z"),
        "UTC",
      ),
    ).toThrow(
      new PublishingError(
        "CONFLICT",
        "A calendar timestamp cannot be represented safely.",
      ),
    );
  });
});

it("accepts one exact publication state without changing unfiltered query shape", () => {
  expect(query({ state: "failed" })).toMatchObject({ state: "failed" });
  expect(query()).not.toHaveProperty("state");
});
it.each([
  "draft",
  "scheduled",
  "dispatching",
  "processing",
  "awaiting_user_action",
  "published",
  "blocked",
  "failed",
  "outcome_unknown",
  "cancelled",
])("accepts exact existing publication state %s", (state) => {
  expect(query({ state })).toHaveProperty("state", state);
});
it.each([
  "",
  "all",
  "ready",
  "Failed",
  "failed ",
  " failed",
  "scheduled,failed",
  "published\u0000",
  "unavailable",
])("rejects unsupported publication filter %j", (state) =>
  expectValidation(() => query({ state })),
);
it("rejects duplicate state parameters even when equal", () => {
  const params = new URLSearchParams({
    from: "2026-10-01T00:00:00Z",
    to: "2026-10-02T00:00:00Z",
    timezone: "UTC",
  });
  params.append("state", "failed");
  params.append("state", "failed");
  expectValidation(() => parsePublishingCalendarQuery(params, workspaceId));
});
it("binds a filtered continuation to its exact publication state and preserves unfiltered wire bytes", () => {
  const scope = query({ state: "failed", preferenceVersion: "7" });
  const selected = { placementId, scheduledAt: "2026-10-01T01:00:00.000001Z" };
  const cursor = encodePublishingCalendarCursor(scope, selected);
  expect(parsePublishingCalendarCursor(cursor, scope)).toEqual(selected);
  expectValidation(() =>
    parsePublishingCalendarCursor(
      cursor,
      query({ state: "scheduled", preferenceVersion: "7" }),
    ),
  );
  expectValidation(() =>
    parsePublishingCalendarCursor(cursor, query({ preferenceVersion: "7" })),
  );
  expectValidation(() =>
    parsePublishingCalendarCursor(
      cursor,
      query({ state: "failed", preferenceVersion: "8" }),
    ),
  );
  expectValidation(() =>
    parsePublishingCalendarCursor(cursor, { ...scope, workspaceId: "foreign" }),
  );
  expectValidation(() =>
    parsePublishingCalendarCursor(cursor, {
      ...scope,
      timeZone: "Australia/Sydney",
    }),
  );
  const legacy = query();
  const old = Buffer.from(
    JSON.stringify({
      v: 1,
      workspaceId,
      from: legacy.from,
      to: legacy.to,
      timeZone: legacy.timeZone,
      scheduledAt: selected.scheduledAt,
      placementId,
    }),
  ).toString("base64url");
  expect(encodePublishingCalendarCursor(legacy, selected)).toBe(old);
  expect(parsePublishingCalendarCursor(old, legacy)).toEqual(selected);
  expectValidation(() =>
    parsePublishingCalendarCursor(old, query({ state: "failed" })),
  );
});
