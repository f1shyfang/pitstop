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

  it("rejects malformed and oversized cursors", () => {
    expect(decodeCursor(undefined, "audit")).toBeNull();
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
