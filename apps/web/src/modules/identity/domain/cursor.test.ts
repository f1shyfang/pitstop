import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor, parseLimit } from "./cursor";

const id = "20000000-0000-4000-8000-000000000001";
const date = new Date("2026-10-24T12:00:00.000Z");

describe("identity tuple cursors and page limits", () => {
  it("round trips the endpoint kind, timestamp and UUID tie breaker", () => {
    const cursor = encodeCursor("workspaces", date, id);
    expect(decodeCursor(cursor, "workspaces")).toEqual({
      t: date.toISOString(),
      id,
    });
    expect(() => decodeCursor(cursor, "members")).toThrow();
  });

  it("preserves PostgreSQL microseconds in tuple timestamps", () => {
    const timestamp = "2026-10-24T12:00:00.123456Z";
    const cursor = encodeCursor("members", timestamp, id);
    expect(decodeCursor(cursor, "members")).toEqual({ t: timestamp, id });
  });

  it.each(["workspaces", "members", "invitations", "audit"] as const)(
    "checks the actual calendar date in %s cursors",
    (kind) => {
      const valid = "2024-02-29T23:59:59.999999Z";
      expect(decodeCursor(encodeCursor(kind, valid, id), kind)?.t).toBe(valid);
      for (const time of [
        "2026-02-29T00:00:00Z",
        "2026-04-31T00:00:00.1Z",
        "0000-01-01T00:00:00.000001Z",
      ]) {
        expect(() => decodeCursor(encodeCursor(kind, time, id), kind)).toThrow(
          "Invalid cursor",
        );
      }
    },
  );

  it("rejects malformed and oversized cursors", () => {
    expect(decodeCursor(undefined, "audit")).toBeNull();
    const token = encodeCursor("audit", date, id);
    expect(() => decodeCursor(`${token}!`, "audit")).toThrow("Invalid cursor");
    for (const cursor of ["not-base64-json", "eyJ2IjoyfQ", "x".repeat(257)])
      expect(() => decodeCursor(cursor, "audit")).toThrow();
  });

  it("accepts only page sizes from 1 through 100", () => {
    expect(parseLimit(null)).toBe(25);
    expect(parseLimit("1")).toBe(1);
    expect(parseLimit("100")).toBe(100);
    for (const raw of ["0", "101", "-1", "1.5", "1000", "abc"])
      expect(() => parseLimit(raw)).toThrow();
  });
});
