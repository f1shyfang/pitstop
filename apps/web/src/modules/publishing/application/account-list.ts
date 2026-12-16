import { Temporal } from "@js-temporal/polyfill";
import { PublishingError } from "../domain/errors";

export type AccountListCursor = Readonly<{
  provider: string;
  createdAt: string;
  id: string;
}>;
export type AccountListQuery = Readonly<{
  workspaceId: string;
  limit: number;
  cursor: AccountListCursor | null;
}>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const providers = new Set(["instagram", "linkedin", "tiktok", "youtube"]);
function invalid(): never {
  throw new PublishingError(
    "VALIDATION_ERROR",
    "Account list query is invalid.",
  );
}
function validInstant(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value) ||
    value.startsWith("0000")
  )
    return false;
  try {
    return (
      Temporal.Instant.from(value).toString({ fractionalSecondDigits: 6 }) ===
      value
    );
  } catch {
    return false;
  }
}
export function encodeAccountListCursor(
  workspaceId: string,
  cursor: AccountListCursor,
): string {
  return Buffer.from(
    JSON.stringify({
      v: 1,
      workspaceId,
      provider: cursor.provider,
      createdAt: cursor.createdAt,
      id: cursor.id,
    }),
    "utf8",
  ).toString("base64url");
}
export function parseAccountListQuery(
  parameters: URLSearchParams,
  rawWorkspaceId: string,
): AccountListQuery {
  const workspaceId = rawWorkspaceId.toLowerCase();
  if (!uuid.test(workspaceId)) return invalid();
  const values = new Map<string, string>();
  for (const [name, value] of parameters) {
    if (!["limit", "cursor"].includes(name) || values.has(name))
      return invalid();
    values.set(name, value);
  }
  const limitText = values.get("limit") ?? "25";
  if (!/^(?:[1-9]|[1-9][0-9]|100)$/.test(limitText)) return invalid();
  let cursor: AccountListCursor | null = null;
  if (values.has("cursor")) {
    const token = values.get("cursor");
    if (token === undefined) return invalid();
    if (!/^[A-Za-z0-9_-]{1,512}$/.test(token)) return invalid();
    const bytes = Buffer.from(token, "base64url");
    if (bytes.length > 384 || bytes.toString("base64url") !== token)
      return invalid();
    let payload: unknown;
    try {
      payload = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
    } catch {
      return invalid();
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload))
      return invalid();
    const value = payload as Record<string, unknown>;
    if (
      Object.keys(value).join(",") !== "v,workspaceId,provider,createdAt,id" ||
      value.v !== 1 ||
      value.workspaceId !== workspaceId ||
      typeof value.provider !== "string" ||
      !providers.has(value.provider) ||
      !validInstant(value.createdAt) ||
      typeof value.id !== "string" ||
      !uuid.test(value.id)
    )
      return invalid();
    cursor = {
      provider: value.provider,
      createdAt: value.createdAt,
      id: value.id,
    };
    if (encodeAccountListCursor(workspaceId, cursor) !== token)
      return invalid();
  }
  return { workspaceId, limit: Number(limitText), cursor };
}
