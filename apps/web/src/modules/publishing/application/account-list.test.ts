import { describe, expect, it } from "vitest";
import { encodeAccountListCursor, parseAccountListQuery } from "./account-list";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const cursor = {
  provider: "youtube",
  createdAt: "2026-12-11T01:02:03.123456Z",
  id: "10000000-0000-4000-8000-000000000001",
};
describe("account page query", () => {
  it("defaults to 25 and preserves exact microseconds across continuation", () => {
    expect(parseAccountListQuery(new URLSearchParams(), workspaceId)).toEqual({
      workspaceId,
      limit: 25,
      cursor: null,
    });
    expect(
      parseAccountListQuery(
        new URLSearchParams({
          cursor: encodeAccountListCursor(workspaceId, cursor),
        }),
        workspaceId,
      ),
    ).toEqual({ workspaceId, limit: 25, cursor });
    expect(
      parseAccountListQuery(new URLSearchParams("limit=100"), workspaceId)
        .limit,
    ).toBe(100);
  });
  it.each([
    "limit=0",
    "limit=101",
    "limit=-1",
    "limit=01",
    "limit=1.5",
    "limit=1&limit=2",
    "limit=",
    "cursor=",
    "cursor=***",
    "cursor=a&cursor=b",
    "provider=youtube",
    "status=connected",
  ])("rejects unsupported or ambiguous query %s", (query) => {
    expect(() =>
      parseAccountListQuery(new URLSearchParams(query), workspaceId),
    ).toThrow("Account list query is invalid.");
  });
  it("rejects cross-workspace, noncanonical and malformed cursors", () => {
    const token = encodeAccountListCursor(workspaceId, cursor);
    expect(() =>
      parseAccountListQuery(
        new URLSearchParams({ cursor: token }),
        "00000000-0000-4000-8000-000000000002",
      ),
    ).toThrow();
    for (const payload of [
      { v: 2, workspaceId, ...cursor },
      { v: 1, workspaceId, ...cursor, createdAt: "2026-12-11T01:02:03.123Z" },
      { v: 1, workspaceId, ...cursor, provider: "unknown" },
      { v: 1, workspaceId, ...cursor, extra: true },
    ])
      expect(() =>
        parseAccountListQuery(
          new URLSearchParams({
            cursor: Buffer.from(JSON.stringify(payload)).toString("base64url"),
          }),
          workspaceId,
        ),
      ).toThrow();
    expect(() =>
      parseAccountListQuery(
        new URLSearchParams({ cursor: `${token}=` }),
        workspaceId,
      ),
    ).toThrow();
  });
});
