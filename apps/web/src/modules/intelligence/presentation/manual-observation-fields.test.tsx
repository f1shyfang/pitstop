import { afterEach, expect, it, vi } from "vitest";
import {
  encodeManualCommand,
  hasObservationDetails,
  observationDraft,
  observationInput,
  utcObservationTime,
} from "./manual-observation-fields";

afterEach(() => vi.useRealTimers());
const complete = {
  ...observationDraft(),
  windowStart: "2026-01-01T00:00:00Z",
  windowEnd: "2026-01-07T00:00:00.12Z",
  limitations: "Explicit limitations",
};
it("keeps exact supported UTC inputs while checking real dates and the five-minute future bound", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
  for (const value of [
    "2026-01-01T00:00:00Z",
    "2026-01-01T00:00:00.1Z",
    "2026-01-01T00:00:00.12Z",
    "2026-01-01T00:00:00.123Z",
    "2026-12-15T12:05:00Z",
  ])
    expect(utcObservationTime(value)).toBe(value);
  for (const value of [
    "2026-01-01T00:00Z",
    "2026-01-01T00:00:00+00:00",
    "2026-01-01T00:00:00.1234Z",
    "2025-02-29T00:00:00Z",
    "2026-01-01T00:00:60Z",
    "2026-12-15T12:05:01Z",
  ])
    expect(() => utcObservationTime(value)).toThrow();
});
it("validates complete hypotheses and nullable owner-supplied method/count without inventing metadata", () => {
  expect(
    observationInput(
      { ...complete, method: " Reviewed notes ", sampleCount: "5" },
      true,
      true,
    ),
  ).toEqual({
    windowStart: complete.windowStart,
    windowEnd: complete.windowEnd,
    limitations: complete.limitations,
    method: "Reviewed notes",
    sampleCount: 5,
  });
  expect(observationInput(observationDraft(), false, true)).toEqual({
    windowStart: null,
    windowEnd: null,
    limitations: null,
    method: null,
    sampleCount: null,
  });
  for (const update of [
    { windowStart: "" },
    { windowEnd: "" },
    { limitations: " " },
    { limitations: "x".repeat(2001) },
    { windowStart: complete.windowEnd, windowEnd: complete.windowStart },
    { method: "x".repeat(2001) },
    { sampleCount: "0" },
    { sampleCount: "1.5" },
    { sampleCount: "1000001" },
    { sampleCount: "1e3" },
  ])
    expect(() =>
      observationInput({ ...complete, ...update }, true, true),
    ).toThrow();
  expect(
    hasObservationDetails({
      ...observationDraft(),
      title: "Unrelated dirty text",
    } as ReturnType<typeof observationDraft>),
  ).toBe(false);
});
it("bounds the actual complete UTF8 command including JSON framing before a write", () => {
  const value = { body: "a".repeat(16373) };
  expect(new TextEncoder().encode(encodeManualCommand(value)).byteLength).toBe(
    16384,
  );
  expect(() => encodeManualCommand({ body: "a".repeat(16374) })).toThrow(
    /16,384/,
  );
  expect(() => encodeManualCommand({ body: "月".repeat(6000) })).toThrow(
    /16,384/,
  );
});
it("rejects nonprinting C0/C1 input before trimming and year-zero UTC dates while allowing ordinary multiline text", () => {
  for (const code of [0, 1, 8, 11, 12, 31, 127, 128, 159]) {
    const control = String.fromCharCode(code);
    expect(() =>
      encodeManualCommand({ body: `Private${control}text` }),
    ).toThrow();
  }
  expect(() =>
    observationInput(
      { ...complete, limitations: "\u000bExplicit limitations" },
      true,
    ),
  ).toThrow();
  expect(() => utcObservationTime("0000-01-01T00:00:00Z")).toThrow();
  expect(
    JSON.parse(encodeManualCommand({ body: "Line one\r\n\tLine two" })).body,
  ).toBe("Line one\r\n\tLine two");
});
it("requires an owner method when a customer interpretation supplies a sample count", () => {
  expect(() =>
    observationInput(
      { ...complete, method: "", sampleCount: "5" },
      false,
      true,
    ),
  ).toThrow(/method/i);
});
