import { Temporal } from "@js-temporal/polyfill";
import { PublishingError } from "./errors";

export type LocalTimeChoice = Readonly<{
  instant: string;
  offset: string;
}>;

export function possibleLocalInstants(
  local: string,
  timeZone: string,
): readonly LocalTimeChoice[] {
  let dateTime: Temporal.PlainDateTime;
  try {
    dateTime = Temporal.PlainDateTime.from(local);
    const earlier = dateTime.toZonedDateTime(timeZone, {
      disambiguation: "earlier",
    });
    const later = dateTime.toZonedDateTime(timeZone, {
      disambiguation: "later",
    });
    const earlierMatches = earlier.toPlainDateTime().equals(dateTime);
    const laterMatches = later.toPlainDateTime().equals(dateTime);
    if (!earlierMatches && !laterMatches)
      throw new PublishingError(
        "VALIDATION_ERROR",
        "This local time does not exist because clocks move forward.",
      );
    const values = [earlier, later]
      .filter(
        (value, index, all) =>
          (index === 0 ||
            value.epochNanoseconds !== all[0]?.epochNanoseconds) &&
          value.toPlainDateTime().equals(dateTime),
      )
      .map((value) => ({
        instant: value.toInstant().toString(),
        offset: value.offset,
      }));
    return values;
  } catch (error) {
    if (error instanceof PublishingError) throw error;
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Enter a valid local date, time, and IANA timezone.",
    );
  }
}

export function chooseLocalInstant(
  local: string,
  timeZone: string,
  offset?: string,
): LocalTimeChoice {
  const candidates = possibleLocalInstants(local, timeZone);
  if (candidates.length > 1 && !offset)
    throw new PublishingError(
      "VALIDATION_ERROR",
      "This local time occurs twice. Choose the displayed UTC offset.",
    );
  const chosen = candidates.find((item) => !offset || item.offset === offset);
  if (!chosen)
    throw new PublishingError(
      "VALIDATION_ERROR",
      "The selected offset is not valid for this local time.",
    );
  return chosen;
}

export function assertScheduleWindow(
  instant: string,
  now = Temporal.Now.instant(),
): void {
  const value = Temporal.Instant.from(instant);
  if (Temporal.Instant.compare(value, now) <= 0)
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Choose a future publishing time.",
    );
  if (
    Temporal.Duration.from({
      seconds: now.until(value).total("seconds"),
    }).total("days") > 366
  )
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Publishing can be scheduled up to 366 days ahead.",
    );
}

export function executionDeadline(instant: string): string {
  return Temporal.Instant.from(instant).subtract({ minutes: 15 }).toString();
}

export function calendarRange(
  year: number,
  month: number,
  timeZone: string,
): Readonly<{ start: string; end: string }> {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12
  )
    throw new PublishingError("VALIDATION_ERROR", "Calendar month is invalid.");
  const first = Temporal.PlainDate.from({ year, month, day: 1 });
  const next = first.add({ months: 1 });
  return {
    start: first
      .toZonedDateTime({ timeZone, plainTime: "00:00" })
      .toInstant()
      .toString(),
    end: next
      .toZonedDateTime({ timeZone, plainTime: "00:00" })
      .toInstant()
      .toString(),
  };
}

export function parseFeedCursor(cursor: string, workspaceId: string): bigint {
  try {
    const [workspace, sequence, extra] = Buffer.from(cursor, "base64url")
      .toString("utf8")
      .split(":");
    if (
      extra !== undefined ||
      workspace !== workspaceId ||
      !sequence ||
      !/^\d+$/.test(sequence)
    )
      throw new Error();
    return BigInt(sequence);
  } catch {
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Outcome cursor is invalid or belongs to another workspace.",
    );
  }
}

export function makeFeedCursor(workspaceId: string, sequence: bigint): string {
  if (sequence < BigInt(0))
    throw new PublishingError("VALIDATION_ERROR", "Outcome cursor is invalid.");
  return Buffer.from(`${workspaceId}:${sequence}`).toString("base64url");
}
