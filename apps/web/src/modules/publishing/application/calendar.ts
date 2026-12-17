import { Temporal } from "@js-temporal/polyfill";
import {
  type PublicationState,
  type PublishingCalendarItem,
  publicationStates,
} from "../contracts";
import { PublishingError } from "../domain/errors";

const DAY_NS = BigInt(86_400_000_000_000);
const MAX_RANGE_NS = BigInt(93) * DAY_NS;
const MIN_INSTANT = Temporal.Instant.from("0001-01-01T00:00:00Z");
const MAX_INSTANT = Temporal.Instant.from("+010000-01-01T00:00:00Z");
// PostgreSQL uuid accepts every 128-bit value; do not impose RFC version or
// variant bits on identifiers emitted by a real placement row.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PARAMETER_NAMES = new Set([
  "from",
  "to",
  "timezone",
  "limit",
  "cursor",
  "preferenceVersion",
  "state",
]);

export type CalendarCursor = Readonly<{
  scheduledAt: string;
  placementId: string;
}>;

export type PublishingCalendarQuery = Readonly<{
  workspaceId: string;
  from: string;
  to: string;
  timeZone: string;
  preferenceVersion?: number;
  state?: PublicationState;
  limit: number;
  cursor: CalendarCursor | null;
}>;

export type PublishingCalendarStoredRow = Readonly<{
  placementId: string;
  revision: number;
  state: string;
  reason: string | null;
  scheduledAt: string | null;
  sourceTimeZone: string;
  chosenOffset: string;
}>;

function validationError(): PublishingError {
  return new PublishingError("VALIDATION_ERROR", "Calendar query is invalid.");
}

function parseSupportedInstant(value: string): Temporal.Instant {
  let instant: Temporal.Instant;
  try {
    instant = Temporal.Instant.from(value);
  } catch {
    throw validationError();
  }
  if (instant.epochNanoseconds % BigInt(1000) !== BigInt(0)) {
    throw validationError();
  }
  if (
    Temporal.Instant.compare(instant, MIN_INSTANT) < 0 ||
    Temporal.Instant.compare(instant, MAX_INSTANT) >= 0
  ) {
    throw validationError();
  }
  return instant;
}

function normalizeInstant(value: string): string {
  return parseSupportedInstant(value).toString({ fractionalSecondDigits: 6 });
}

export function normalizePublishingCalendarTimeZone(value: string): string {
  if (
    value.length < 1 ||
    value.length > 64 ||
    /^[+-]\d{2}(?::?\d{2})?$/.test(value) ||
    value === "Z"
  ) {
    throw validationError();
  }
  try {
    const canonical = new Intl.DateTimeFormat("en", {
      timeZone: value,
    }).resolvedOptions().timeZone;
    if (!canonical) throw validationError();
    return canonical;
  } catch {
    throw validationError();
  }
}

export function parsePublishingCalendarQuery(
  parameters: URLSearchParams,
  workspaceId: string,
): PublishingCalendarQuery {
  if (!workspaceId || workspaceId.length > 128) throw validationError();
  const values = new Map<string, string>();
  for (const [name, value] of parameters) {
    if (!PARAMETER_NAMES.has(name) || values.has(name)) throw validationError();
    values.set(name, value);
  }
  const fromValue = values.get("from");
  const toValue = values.get("to");
  const timeZoneValue = values.get("timezone");
  if (
    fromValue === undefined ||
    fromValue.length < 1 ||
    fromValue.length > 64 ||
    toValue === undefined ||
    toValue.length < 1 ||
    toValue.length > 64 ||
    timeZoneValue === undefined
  ) {
    throw validationError();
  }
  const from = normalizeInstant(fromValue);
  const to = normalizeInstant(toValue);
  const fromInstant = Temporal.Instant.from(from);
  const toInstant = Temporal.Instant.from(to);
  const rangeNanoseconds =
    toInstant.epochNanoseconds - fromInstant.epochNanoseconds;
  if (rangeNanoseconds <= BigInt(0) || rangeNanoseconds > MAX_RANGE_NS) {
    throw validationError();
  }

  const limitValue = values.get("limit") ?? "50";
  if (!/^(?:[1-9]|[1-9][0-9]|100)$/.test(limitValue)) throw validationError();
  const timeZone = normalizePublishingCalendarTimeZone(timeZoneValue);
  const preferenceVersionValue = values.get("preferenceVersion");
  let preferenceVersion: number | undefined;
  if (preferenceVersionValue !== undefined) {
    if (!/^[1-9][0-9]{0,9}$/.test(preferenceVersionValue))
      throw validationError();
    preferenceVersion = Number(preferenceVersionValue);
    if (preferenceVersion > 2_147_483_647) throw validationError();
  }
  const stateValue = values.get("state");
  if (
    stateValue !== undefined &&
    !publicationStates.includes(stateValue as PublicationState)
  )
    throw validationError();
  const queryWithoutCursor = {
    workspaceId,
    from,
    to,
    timeZone,
    ...(preferenceVersion === undefined ? {} : { preferenceVersion }),
    ...(stateValue === undefined
      ? {}
      : { state: stateValue as PublicationState }),
    limit: Number(limitValue),
  };
  const cursorValue = values.get("cursor");
  if (cursorValue === undefined) return { ...queryWithoutCursor, cursor: null };
  if (cursorValue.length < 1 || cursorValue.length > 2048)
    throw validationError();
  return {
    ...queryWithoutCursor,
    cursor: parsePublishingCalendarCursor(cursorValue, queryWithoutCursor),
  };
}

type CursorScope = Pick<
  PublishingCalendarQuery,
  "workspaceId" | "from" | "to" | "timeZone" | "preferenceVersion" | "state"
>;
type CursorPayload = CursorScope & {
  v: 1;
  scheduledAt: string;
  placementId: string;
};

export function encodePublishingCalendarCursor(
  scope: CursorScope,
  item: Pick<PublishingCalendarItem, "scheduledAt" | "placementId">,
): string {
  const payload: CursorPayload = {
    v: 1,
    workspaceId: scope.workspaceId,
    from: scope.from,
    to: scope.to,
    timeZone: scope.timeZone,
    ...(scope.preferenceVersion === undefined
      ? {}
      : { preferenceVersion: scope.preferenceVersion }),
    ...(scope.state === undefined ? {} : { state: scope.state }),
    scheduledAt: normalizeInstant(item.scheduledAt),
    placementId: item.placementId,
  };
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

export function parsePublishingCalendarCursor(
  value: string,
  scope: CursorScope,
): CalendarCursor {
  try {
    const bytes = Buffer.from(value, "base64url");
    const text = bytes.toString("utf8");
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const keys = [
      "v",
      "workspaceId",
      "from",
      "to",
      "timeZone",
      ...(scope.preferenceVersion === undefined ? [] : ["preferenceVersion"]),
      ...(scope.state === undefined ? [] : ["state"]),
      "scheduledAt",
      "placementId",
    ];
    if (
      Object.keys(parsed).length !== keys.length ||
      Object.keys(parsed).some((key, index) => key !== keys[index]) ||
      parsed.v !== 1 ||
      parsed.workspaceId !== scope.workspaceId ||
      parsed.from !== scope.from ||
      parsed.to !== scope.to ||
      parsed.timeZone !== scope.timeZone ||
      parsed.preferenceVersion !== scope.preferenceVersion ||
      parsed.state !== scope.state ||
      typeof parsed.scheduledAt !== "string" ||
      typeof parsed.placementId !== "string" ||
      !UUID.test(parsed.placementId)
    ) {
      throw validationError();
    }
    const scheduledAt = normalizeInstant(parsed.scheduledAt);
    if (
      scheduledAt !== parsed.scheduledAt ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(scheduledAt) ||
      Temporal.Instant.compare(scheduledAt, Temporal.Instant.from(scope.from)) <
        0 ||
      Temporal.Instant.compare(scheduledAt, Temporal.Instant.from(scope.to)) >=
        0
    ) {
      throw validationError();
    }
    const cursor = { scheduledAt, placementId: parsed.placementId };
    const canonicalPayload: CursorPayload = {
      v: 1,
      workspaceId: scope.workspaceId,
      from: scope.from,
      to: scope.to,
      timeZone: scope.timeZone,
      ...(scope.preferenceVersion === undefined
        ? {}
        : { preferenceVersion: scope.preferenceVersion }),
      ...(scope.state === undefined ? {} : { state: scope.state }),
      ...cursor,
    };
    if (
      Buffer.from(JSON.stringify(canonicalPayload)).toString("base64url") !==
      value
    ) {
      throw validationError();
    }
    return cursor;
  } catch {
    throw validationError();
  }
}

export function projectPublishingCalendarItem(
  row: PublishingCalendarStoredRow,
  displayTimeZone: string,
): PublishingCalendarItem {
  if (row.scheduledAt === null) {
    throw new PublishingError(
      "CONFLICT",
      "A calendar timestamp cannot be represented safely.",
    );
  }
  let instant: Temporal.Instant;
  try {
    instant = parseSupportedInstant(row.scheduledAt);
  } catch {
    throw new PublishingError(
      "CONFLICT",
      "A calendar timestamp cannot be represented safely.",
    );
  }
  if (instant.toString({ fractionalSecondDigits: 6 }) !== row.scheduledAt) {
    throw new PublishingError(
      "CONFLICT",
      "A calendar timestamp cannot be represented safely.",
    );
  }
  const local = instant.toZonedDateTimeISO(displayTimeZone);
  return {
    placementId: row.placementId,
    revision: row.revision,
    state: row.state,
    reason: row.reason,
    scheduledAt: row.scheduledAt,
    sourceTimeZone: row.sourceTimeZone,
    chosenOffset: row.chosenOffset,
    displayDate: local.toPlainDate().toString(),
    displayTime: local
      .toPlainTime()
      .toString({ fractionalSecondDigits: "auto" }),
    displayOffset: local.offset,
  };
}
