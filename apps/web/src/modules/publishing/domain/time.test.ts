import { describe, expect, it } from "vitest";
import {
  calendarRange,
  chooseLocalInstant,
  makeFeedCursor,
  parseFeedCursor,
  possibleLocalInstants,
} from "./time";

describe("publishing timezone and outcome cursor rules", () => {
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
});
