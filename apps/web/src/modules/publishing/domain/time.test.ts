import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";
import {
  assertScheduleWindow,
  calendarRange,
  chooseLocalInstant,
  executionDeadline,
  makeFeedCursor,
  parseFeedCursor,
  possibleLocalInstants,
} from "./time";

describe("publishing timezone and outcome cursor rules", () => {
  it("accepts a future schedule when the database clock has fractional seconds", () => {
    const now = Temporal.Instant.from("2026-10-30T10:00:00.123456Z");
    expect(() =>
      assertScheduleWindow("2026-10-30T11:00:00Z", now),
    ).not.toThrow();
    expect(() => assertScheduleWindow("2027-10-31T11:00:00Z", now)).toThrow(
      /366 days/,
    );
  });
  it("rejects Sydney spring gaps and requires a fold offset", () => {
    expect(() =>
      possibleLocalInstants("2026-10-04T02:15", "Australia/Sydney"),
    ).toThrow(/does not exist/);
    const fold = possibleLocalInstants("2026-04-05T02:15", "Australia/Sydney");
    expect(fold).toHaveLength(2);
    expect(() =>
      chooseLocalInstant("2026-04-05T02:15", "Australia/Sydney"),
    ).toThrow(/occurs twice/);
    expect(
      chooseLocalInstant(
        "2026-04-05T02:15",
        "Australia/Sydney",
        fold[0]?.offset,
      ),
    ).toEqual(fold[0]);
  });

  it("handles Lord Howe's half-hour DST fold", () => {
    expect(
      possibleLocalInstants("2026-04-05T01:45", "Australia/Lord_Howe"),
    ).toHaveLength(2);
  });

  it("uses half-open local month boundaries across offset changes", () => {
    const range = calendarRange(2026, 10, "Australia/Sydney");
    expect(range.start).toBe("2026-09-30T14:00:00Z");
    expect(range.end).toBe("2026-10-31T13:00:00Z");
  });

  it("binds a monotonic cursor to the workspace", () => {
    const cursor = makeFeedCursor("workspace-1", BigInt(12));
    expect(parseFeedCursor(cursor, "workspace-1")).toBe(BigInt(12));
    expect(() => parseFeedCursor(cursor, "workspace-2")).toThrow();
  });

  it("sets the execution deadline fifteen elapsed minutes after the scheduled instant", () => {
    const scheduled = "2026-12-31T23:55:00Z";
    expect(executionDeadline(scheduled)).toBe("2027-01-01T00:10:00Z");
    expect(scheduled).toBe("2026-12-31T23:55:00Z");
    expect(() => executionDeadline("not-an-instant")).toThrow();
  });

  it("adds fifteen elapsed minutes independently for both Sydney fold choices", () => {
    const choices = possibleLocalInstants(
      "2026-04-05T02:15",
      "Australia/Sydney",
    );
    expect(choices).toHaveLength(2);
    for (const choice of choices) {
      const scheduled = Temporal.Instant.from(choice.instant);
      const deadline = Temporal.Instant.from(executionDeadline(choice.instant));
      expect(deadline.epochNanoseconds - scheduled.epochNanoseconds).toBe(
        BigInt("900000000000"),
      );
      expect(Temporal.Instant.compare(deadline, scheduled)).toBe(1);
    }
  });

  it("keeps the elapsed fifteen-minute deadline across Sydney spring-forward", () => {
    const scheduled = Temporal.Instant.from("2026-10-03T15:55:00Z");
    const deadline = Temporal.Instant.from(
      executionDeadline(scheduled.toString()),
    );
    expect(deadline.toString()).toBe("2026-10-03T16:10:00Z");
    expect(deadline.epochNanoseconds - scheduled.epochNanoseconds).toBe(
      BigInt("900000000000"),
    );
    expect(scheduled.toZonedDateTimeISO("Australia/Sydney").hour).toBe(1);
    expect(deadline.toZonedDateTimeISO("Australia/Sydney").hour).toBe(3);
  });
});
