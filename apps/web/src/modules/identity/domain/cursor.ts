import { IdentityError } from "@/lib/api/errors";
export type Cursor = { t: string; id: string };
export function encodeCursor(
  kind: "workspaces" | "members" | "invitations" | "audit",
  timestamp: Date | string,
  id: string,
): string {
  return Buffer.from(
    JSON.stringify({
      v: 1,
      kind,
      t: timestamp instanceof Date ? timestamp.toISOString() : timestamp,
      id,
    }),
  ).toString("base64url");
}
export function decodeCursor(
  raw: string | undefined,
  kind: "workspaces" | "members" | "invitations" | "audit",
): Cursor | null {
  if (!raw) return null;
  if (raw.length > 256)
    throw new IdentityError("VALIDATION_ERROR", "Invalid cursor.");
  try {
    const bytes = Buffer.from(raw, "base64url");
    if (bytes.toString("base64url") !== raw) throw new Error();
    const value = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
    if (
      value.v !== 1 ||
      value.kind !== kind ||
      typeof value.t !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(value.t) ||
      // Date.parse rolls invalid days into the next month. PostgreSQL
      // rejects those calendar dates and has no ISO year zero.
      value.t.startsWith("0000-") ||
      new Date(value.t).toISOString().slice(0, 19) !== value.t.slice(0, 19) ||
      typeof value.id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        value.id,
      )
    )
      throw new Error();
    // Keep PostgreSQL's full microsecond precision. Normalizing through Date
    // would silently truncate tuple cursors to milliseconds.
    return { t: value.t, id: value.id };
  } catch {
    throw new IdentityError("VALIDATION_ERROR", "Invalid cursor.");
  }
}
export function parseLimit(raw: string | null, defaultValue = 25): number {
  if (raw === null) return defaultValue;
  if (!/^[0-9]{1,3}$/.test(raw))
    throw new IdentityError("VALIDATION_ERROR", "Invalid page limit.");
  const value = Number(raw);
  if (value < 1 || value > 100)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Page limit must be between 1 and 100.",
    );
  return value;
}
