import { expect, it } from "vitest";
import {
  decodeCreativeListCursor,
  encodeCreativeListCursor,
  InvalidCreativeListCursor,
} from "./creative-list-cursor";

const workspace = "10000000-0000-4000-8000-000000000001",
  id = "10000000-0000-4000-8000-000000000002";
const filters = {
  search: "private search",
  kind: "image" as const,
  formatKey: "ai",
};
const b64 = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const token = () =>
  encodeCreativeListCursor(
    { createdAt: "2000-02-29T23:59:59.999999Z", id },
    workspace,
    filters,
  ) as string;
it("preserves exact UTC and scopes normalized filters without embedding search or pagination limits", () => {
  const value = token();
  expect(
    decodeCreativeListCursor(value, workspace.toUpperCase(), {
      ...filters,
      search: "  private search  ",
    }),
  ).toEqual({ createdAt: "2000-02-29T23:59:59.999999Z", id });
  expect(Buffer.from(value, "base64url").toString()).not.toContain(
    filters.search,
  );
  expect(
    decodeCreativeListCursor(undefined, workspace, filters),
  ).toBeUndefined();
  expect(encodeCreativeListCursor(null, workspace, filters)).toBeNull();
});
it.each([
  "timestamp normalized",
  "invalid leap day",
  "year zero",
  "wrong precision",
  "invalid UUID",
  "extra field",
  "wrong version",
  "bad hash",
  "noncanonical encoding",
  "invalid UTF8",
  "empty",
  "too long",
] as const)("rejects malformed v2 boundary: %s", (mode) => {
  const row = JSON.parse(Buffer.from(token(), "base64url").toString());
  if (mode === "timestamp normalized") row[2] = "2026-12-17T24:00:00.000001Z";
  if (mode === "invalid leap day") row[2] = "2026-02-29T00:00:00.000001Z";
  if (mode === "year zero") row[2] = "0000-01-01T00:00:00.000001Z";
  if (mode === "wrong precision") row[2] = "2026-12-17T00:00:00.000Z";
  if (mode === "invalid UUID") row[3] = "-".repeat(36);
  if (mode === "extra field") row.push("extra");
  if (mode === "wrong version") row[0] = 3;
  if (mode === "bad hash") row[1] = "0".repeat(64);
  const value =
    mode === "noncanonical encoding"
      ? `${token()}=`
      : mode === "invalid UTF8"
        ? Buffer.from([0xff]).toString("base64url")
        : mode === "empty"
          ? ""
          : mode === "too long"
            ? "a".repeat(1025)
            : b64(row);
  expect(() => decodeCreativeListCursor(value, workspace, filters)).toThrow(
    InvalidCreativeListCursor,
  );
});
