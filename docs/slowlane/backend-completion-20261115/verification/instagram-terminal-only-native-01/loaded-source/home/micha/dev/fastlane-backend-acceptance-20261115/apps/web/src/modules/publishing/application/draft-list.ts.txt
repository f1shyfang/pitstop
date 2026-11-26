import { Temporal } from "@js-temporal/polyfill";
import type { DraftListPage, PublicationState } from "../contracts";
import { PublishingError } from "../domain/errors";

type DraftListCursor = Readonly<{ updatedAt: string; id: string }>;
export type DraftListQuery = Readonly<{
  workspaceId: string;
  limit: number;
  cursor: DraftListCursor | null;
}>;
export type DraftListStoredRow = Readonly<{
  id: string;
  state: string;
  updatedAt: string | null;
}>;

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const instantPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const states = {
  draft: true,
  scheduled: true,
  dispatching: true,
  processing: true,
  awaiting_user_action: true,
  published: true,
  blocked: true,
  failed: true,
  outcome_unknown: true,
  cancelled: true,
} satisfies Record<PublicationState, true>;

function invalidQuery(): never {
  throw new PublishingError("VALIDATION_ERROR", "Draft list query is invalid.");
}

function unavailable(): never {
  throw new PublishingError("CONFLICT", "Draft list is unavailable.");
}

function canonicalWorkspaceId(value: string): string {
  const normalized = value.toLowerCase();
  if (!uuidPattern.test(normalized)) return invalidQuery();
  return normalized;
}

function isCanonicalInstant(value: string): boolean {
  if (
    typeof value !== "string" ||
    !instantPattern.test(value) ||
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

function decodeCursor(token: string, workspaceId: string): DraftListCursor {
  if (token.length < 1 || token.length > 512 || !/^[A-Za-z0-9_-]+$/.test(token))
    return invalidQuery();
  const bytes = Buffer.from(
    token.replace(/-/g, "+").replace(/_/g, "/"),
    "base64",
  );
  const canonical = bytes
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  if (canonical !== token || bytes.length > 384) return invalidQuery();
  let payload: unknown;
  try {
    payload = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
  } catch {
    return invalidQuery();
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return invalidQuery();
  const value = payload as Record<string, unknown>;
  if (
    Object.keys(value).join(",") !== "v,workspaceId,updatedAt,id" ||
    value.v !== 1 ||
    value.workspaceId !== workspaceId ||
    typeof value.updatedAt !== "string" ||
    !isCanonicalInstant(value.updatedAt) ||
    typeof value.id !== "string" ||
    !uuidPattern.test(value.id)
  )
    return invalidQuery();
  if (encodeCursor(workspaceId, value.updatedAt, value.id) !== token)
    return invalidQuery();
  return { updatedAt: value.updatedAt, id: value.id };
}

function encodeCursor(
  workspaceId: string,
  updatedAt: string,
  id: string,
): string {
  const json = JSON.stringify({ v: 1, workspaceId, updatedAt, id });
  return Buffer.from(json, "utf8").toString("base64url");
}

export function parseDraftListQuery(
  parameters: URLSearchParams,
  rawWorkspaceId: string,
): DraftListQuery {
  const workspaceId = canonicalWorkspaceId(rawWorkspaceId);
  const seen = new Set<string>();
  for (const key of parameters.keys()) {
    if ((key !== "limit" && key !== "cursor") || seen.has(key))
      return invalidQuery();
    seen.add(key);
  }
  const limitText = parameters.get("limit");
  const limit = limitText === null ? 50 : Number(limitText);
  if (limitText !== null && !/^(?:[1-9]|[1-9][0-9]|100)$/.test(limitText))
    return invalidQuery();
  const cursorText = parameters.get("cursor");
  const cursor =
    cursorText === null ? null : decodeCursor(cursorText, workspaceId);
  return { workspaceId, limit, cursor };
}

export function makeDraftListPage(
  query: DraftListQuery,
  rows: readonly DraftListStoredRow[],
): DraftListPage {
  if (
    !uuidPattern.test(query.workspaceId) ||
    !Number.isInteger(query.limit) ||
    query.limit < 1 ||
    query.limit > 100 ||
    rows.length > query.limit + 1
  )
    return unavailable();
  for (const row of rows) {
    if (
      typeof row.id !== "string" ||
      !uuidPattern.test(row.id) ||
      typeof row.state !== "string" ||
      !Object.hasOwn(states, row.state) ||
      typeof row.updatedAt !== "string" ||
      !isCanonicalInstant(row.updatedAt)
    )
      return unavailable();
  }
  const hasMore = rows.length > query.limit;
  const items = rows.slice(0, query.limit).map((row) => ({
    id: row.id,
    state: row.state as PublicationState,
    updatedAt: row.updatedAt as string,
  }));
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      hasMore && last
        ? encodeCursor(query.workspaceId, last.updatedAt, last.id)
        : null,
  };
}
