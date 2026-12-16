"use client";

export type ObservationDraft = {
  windowStart: string;
  windowEnd: string;
  limitations: string;
  method: string;
  sampleCount: string;
};
export function observationDraft(
  value?: {
    windowStart?: string | null;
    windowEnd?: string | null;
    limitations?: string | null;
    method?: string | null;
    sampleCount?: number | null;
  } | null,
): ObservationDraft {
  return {
    windowStart:
      typeof value?.windowStart === "string" ? value.windowStart : "",
    windowEnd: typeof value?.windowEnd === "string" ? value.windowEnd : "",
    limitations:
      typeof value?.limitations === "string" ? value.limitations : "",
    method: typeof value?.method === "string" ? value.method : "",
    sampleCount: value?.sampleCount == null ? "" : String(value.sampleCount),
  };
}
export function hasObservationDetails(value: ObservationDraft) {
  return [
    value.windowStart,
    value.windowEnd,
    value.limitations,
    value.method,
    value.sampleCount,
  ].some((text) => text.trim());
}
/** New manual input permits ordinary multiline text, not nonprinting C0/C1. */
export function assertManualText(value: unknown): void {
  if (typeof value === "string") {
    for (const character of value) {
      const code = character.charCodeAt(0);
      if (
        (code < 32 && ![9, 10, 13].includes(code)) ||
        (code >= 127 && code <= 159)
      )
        throw Error(
          "Remove nonprinting control characters. Tabs and ordinary line breaks are allowed.",
        );
    }
  } else if (Array.isArray(value)) value.forEach(assertManualText);
  else if (value && typeof value === "object")
    Object.values(value).forEach(assertManualText);
}

export function utcObservationTime(value: string): string | null {
  assertManualText(value);
  const text = value.trim();
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(text))
    throw Error(
      "Use a UTC date and time ending in Z, with seconds and up to three fractional digits.",
    );
  if (text.startsWith("0000-"))
    throw Error("Use a UTC date with a year of 0001 or later.");
  const date = new Date(text);
  const expanded = text.includes(".")
    ? text.replace(
        /\.(\d{1,3})Z$/,
        (_match, digits: string) => `.${digits.padEnd(3, "0")}Z`,
      )
    : text.replace("Z", ".000Z");
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString() !== expanded ||
    date.getTime() > Date.now() + 5 * 60_000
  )
    throw Error(
      "Use a valid observation time no more than five minutes ahead.",
    );
  return text;
}
export function observationInput(
  value: ObservationDraft,
  required: boolean,
  insight = false,
) {
  assertManualText([
    value.windowStart,
    value.windowEnd,
    value.limitations,
    value.method,
    value.sampleCount,
  ]);
  const windowStart = utcObservationTime(value.windowStart),
    windowEnd = utcObservationTime(value.windowEnd);
  const limitations = value.limitations.trim() || null;
  if ((windowStart === null) !== (windowEnd === null))
    throw Error("Enter both observation window bounds.");
  if (
    windowStart &&
    windowEnd &&
    Date.parse(windowStart) > Date.parse(windowEnd)
  )
    throw Error("The observation window must start before it ends.");
  if (required && (!windowStart || !windowEnd || !limitations))
    throw Error(
      "Trend observations and hypotheses require a window and stated limitations.",
    );
  if ((limitations?.length ?? 0) > 2000)
    throw Error("Limitations must be at most 2,000 characters.");
  const method = value.method.trim() || null;
  if ((method?.length ?? 0) > 2000)
    throw Error("Method must be at most 2,000 characters.");
  const sample = value.sampleCount.trim();
  if (
    sample &&
    (!/^\d+$/.test(sample) ||
      !Number.isSafeInteger(Number(sample)) ||
      Number(sample) < 1 ||
      Number(sample) > 1_000_000)
  )
    throw Error("Sample count must be an integer from 1 to 1,000,000.");
  if (insight && !required && sample && !method)
    throw Error(
      "Supply a method for the customer sample count, or clear that count.",
    );
  return {
    windowStart,
    windowEnd,
    limitations,
    ...(insight ? { method, sampleCount: sample ? Number(sample) : null } : {}),
  };
}
export function encodeManualCommand(value: unknown): string {
  assertManualText(value);
  const body = JSON.stringify(value);
  if (new TextEncoder().encode(body).byteLength > 16_384)
    throw Error(
      "This command exceeds 16,384 UTF-8 bytes. Shorten the text or citations and try again.",
    );
  return body;
}
export function ObservationFields({
  value,
  onChange,
  disabled,
  insight = false,
  required = true,
}: {
  value: ObservationDraft;
  onChange: (value: ObservationDraft) => void;
  disabled: boolean;
  insight?: boolean;
  required?: boolean;
}) {
  return (
    <>
      <label>
        Window start (UTC)
        <input
          value={value.windowStart}
          required={required}
          placeholder="2026-01-01T00:00:00Z"
          disabled={disabled}
          onChange={(event) =>
            onChange({ ...value, windowStart: event.target.value })
          }
        />
      </label>
      <label>
        Window end (UTC)
        <input
          value={value.windowEnd}
          required={required}
          placeholder="2026-01-07T00:00:00Z"
          disabled={disabled}
          onChange={(event) =>
            onChange({ ...value, windowEnd: event.target.value })
          }
        />
      </label>
      <label>
        Limitations
        <textarea
          value={value.limitations}
          required={required}
          maxLength={2000}
          disabled={disabled}
          onChange={(event) =>
            onChange({ ...value, limitations: event.target.value })
          }
        />
      </label>
      {insight && (
        <>
          <label>
            Method (optional)
            <textarea
              value={value.method}
              maxLength={2000}
              disabled={disabled}
              onChange={(event) =>
                onChange({ ...value, method: event.target.value })
              }
            />
          </label>
          <label>
            Sample count (optional)
            <input
              inputMode="numeric"
              value={value.sampleCount}
              disabled={disabled}
              onChange={(event) =>
                onChange({ ...value, sampleCount: event.target.value })
              }
            />
          </label>
        </>
      )}
      <p className="muted">
        Manual hypothesis or observation, unverified. The window and sample
        describe your notes; acceptance is editorial judgement. Sharing is
        disabled.
      </p>
    </>
  );
}
