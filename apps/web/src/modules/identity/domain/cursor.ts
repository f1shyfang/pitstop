import { IdentityError } from "@/lib/api/errors";
export type Cursor = { t: string; id: string };
export function encodeCursor(
  kind: "workspaces" | "members" | "invitations" | "audit",
  date: Date,
  id: string,
): string {
  return Buffer.from(
    JSON.stringify({ v: 1, kind, t: date.toISOString(), id }),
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
    const value = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    if (
      value.v !== 1 ||
      value.kind !== kind ||
      typeof value.t !== "string" ||
      !Number.isFinite(Date.parse(value.t)) ||
      typeof value.id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        value.id,
      )
    )
      throw new Error();
    return { t: new Date(value.t).toISOString(), id: value.id };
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
