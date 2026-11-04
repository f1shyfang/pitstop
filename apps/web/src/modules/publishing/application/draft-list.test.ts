import { describe, expect, it } from "vitest";
import {
  type DraftListQuery,
  type DraftListStoredRow,
  makeDraftListPage,
  parseDraftListQuery,
} from "./draft-list";

const workspaceId = "aaaaaaaa-bbbb-cccc-dddd-000000000001";
const firstId = "10000000-0000-0000-0000-000000000001";
const secondId = "20000000-0000-0000-0000-000000000001";
const instant = "2026-11-04T01:02:03.123456Z";

function row(
  id: string,
  updatedAt = instant,
  state = "draft",
): DraftListStoredRow {
  return { id, state, updatedAt };
}

function query(limit = 2): DraftListQuery {
  return { workspaceId, limit, cursor: null };
}

function invalidParameters(parameters: string) {
  expect(() =>
    parseDraftListQuery(new URLSearchParams(parameters), workspaceId),
  ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));
}

describe("parseDraftListQuery", () => {
  it("defaults to fifty and normalizes UUID casing", () => {
    expect(
      parseDraftListQuery(new URLSearchParams(), workspaceId.toUpperCase()),
    ).toEqual({
      workspaceId,
      limit: 50,
      cursor: null,
    });
  });

  it("accepts only canonical singleton parameters and bounded decimal limits", () => {
    expect(
      parseDraftListQuery(new URLSearchParams("limit=100"), workspaceId).limit,
    ).toBe(100);
    for (const text of ["", "0", "101", "01", "+1", " 1", "1.0", "1e2", "-1"])
      invalidParameters(`limit=${encodeURIComponent(text)}`);
    for (const text of ["x=1", "limit=1&limit=1", "cursor=x&cursor=x"])
      invalidParameters(text);
  });

  it("binds a canonical cursor to the normalized workspace", () => {
    const token = Buffer.from(
      JSON.stringify({ v: 1, workspaceId, updatedAt: instant, id: firstId }),
    ).toString("base64url");
    expect(
      parseDraftListQuery(new URLSearchParams(`cursor=${token}`), workspaceId)
        .cursor,
    ).toEqual({
      updatedAt: instant,
      id: firstId,
    });
    const other = "00000000-0000-0000-0000-000000000002";
    expect(() =>
      parseDraftListQuery(new URLSearchParams(`cursor=${token}`), other),
    ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));
    for (const bad of [
      "",
      "abc=",
      "e30",
      Buffer.from(
        JSON.stringify({
          v: 1,
          workspaceId,
          updatedAt: instant,
          id: firstId,
          extra: 1,
        }),
      ).toString("base64url"),
    ])
      invalidParameters(`cursor=${encodeURIComponent(bad)}`);
  });
});

describe("makeDraftListPage", () => {
  it("projects exactly three public fields and cursors from the last returned row", () => {
    const page = makeDraftListPage(query(1), [row(firstId), row(secondId)]);
    expect(page.items).toEqual([
      { id: firstId, state: "draft", updatedAt: instant },
    ]);
    expect(Object.keys(page.items[0] ?? {}).sort()).toEqual([
      "id",
      "state",
      "updatedAt",
    ]);
    expect(page.nextCursor).toBe(
      Buffer.from(
        JSON.stringify({ v: 1, workspaceId, updatedAt: instant, id: firstId }),
      ).toString("base64url"),
    );
  });

  it("returns a null cursor for empty and terminal pages", () => {
    expect(makeDraftListPage(query(), []).nextCursor).toBeNull();
    expect(
      makeDraftListPage(query(2), [row(firstId), row(secondId)]).nextCursor,
    ).toBeNull();
  });

  it("fails closed for invalid stored state or timestamp, including lookahead", () => {
    for (const bad of [
      row(firstId, instant, "toString"),
      row(firstId, "infinity"),
      { ...row(firstId), updatedAt: {} as unknown as string },
    ]) {
      expect(() => makeDraftListPage(query(1), [row(secondId), bad])).toThrow(
        expect.objectContaining({ code: "CONFLICT" }),
      );
    }
  });
});
