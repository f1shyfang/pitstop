import { createHash } from "node:crypto";
import type { CreativeListQuery } from "../domain/contracts";

type Boundary = { createdAt: string; id: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export class InvalidCreativeListCursor extends Error {}
function validTimestamp(value: unknown, digits: 3 | 6): value is string {
  if (
    typeof value !== "string" ||
    !new RegExp(
      `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{${digits}}Z$`,
    ).test(value) ||
    value.startsWith("0000-")
  )
    return false;
  const time = new Date(value);
  return (
    Number.isFinite(time.getTime()) &&
    time.toISOString().slice(0, 19) === value.slice(0, 19)
  );
}
function scope(
  workspaceId: string,
  query: Pick<CreativeListQuery, "search" | "kind" | "formatKey">,
) {
  // A scope digest avoids embedding the private search text. It is not an authentication token.
  return createHash("sha256")
    .update(
      JSON.stringify([
        workspaceId.toLowerCase(),
        query.search?.trim() || null,
        query.kind ?? null,
        query.formatKey ?? null,
      ]),
    )
    .digest("hex");
}
export function decodeCreativeListCursor(
  value: string | undefined,
  workspaceId: string,
  query: Pick<CreativeListQuery, "search" | "kind" | "formatKey">,
): Boundary | undefined {
  if (value === undefined) return undefined;
  try {
    if (!value || value.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(value))
      throw Error();
    const bytes = Buffer.from(value, "base64url");
    if (bytes.toString("base64url") !== value) throw Error();
    const parsed: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
    if (Array.isArray(parsed)) {
      if (
        parsed.length !== 4 ||
        parsed[0] !== 2 ||
        parsed[1] !== scope(workspaceId, query) ||
        !validTimestamp(parsed[2], 6) ||
        typeof parsed[3] !== "string" ||
        !uuid.test(parsed[3])
      )
        throw Error();
      return { createdAt: parsed[2], id: parsed[3] };
    }
    // Original server cursors were exact two-field objects containing a display ISO date.
    // Consume their legitimate millisecond boundary, never pretend the lost digits are recoverable.
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Object.keys(parsed).length !== 2 ||
      !("createdAt" in parsed) ||
      !("id" in parsed) ||
      !validTimestamp(parsed.createdAt, 3) ||
      typeof parsed.id !== "string" ||
      !uuid.test(parsed.id)
    )
      throw Error();
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch {
    throw new InvalidCreativeListCursor("Invalid list cursor.");
  }
}
export function encodeCreativeListCursor(
  cursor: Boundary | null,
  workspaceId: string,
  query: Pick<CreativeListQuery, "search" | "kind" | "formatKey">,
) {
  if (!cursor) return null;
  if (!validTimestamp(cursor.createdAt, 6) || !uuid.test(cursor.id))
    throw Error("The Creative list boundary could not be verified.");
  return Buffer.from(
    JSON.stringify([2, scope(workspaceId, query), cursor.createdAt, cursor.id]),
  ).toString("base64url");
}
