import { IntelligenceError } from "../domain/errors";

export type ManualPeriod = {
  windowStart?: string | null;
  windowEnd?: string | null;
  limitations?: string | null;
};
export type ManualEvidenceContent = ManualPeriod & {
  excerpt: string;
  referenceUrl?: string | null;
  observedAt?: string | null;
};
export type ManualEvidenceCreate = ManualEvidenceContent & {
  kind?: "manual_customer" | "trend_source";
  sourceClass?: "manual_review" | "manual_observation";
};
export type ManualInsightContent = ManualPeriod & {
  title: string;
  body: string;
  sources: Array<{ evidenceId: string; revision: number }>;
  method?: string | null;
  sampleCount?: number | null;
};

// Defaults apply only after the original command digest has been looked up.
export function classification(input: ManualEvidenceCreate) {
  if (
    (input.kind === undefined) !== (input.sourceClass === undefined) ||
    (input.kind === "trend_source" &&
      input.sourceClass !== "manual_observation")
  )
    throw new IntelligenceError("validation", "invalid_manual_classification");
  return {
    kind: input.kind ?? "manual_customer",
    sourceClass: input.sourceClass ?? "manual_observation",
  };
}

function detail(value: string | null | undefined) {
  if (value == null) return null;
  const text = value.trim();
  if (!text || text.length > 2000)
    throw new IntelligenceError("validation", "invalid_observation_detail");
  return text;
}

// A legacy customer editor does not send these keys. Omission preserves the
// current details, whereas explicit nulls clear them. Trends always resubmit
// the full period and limitations for review.
export function observationPeriod(
  input: ManualPeriod,
  required: boolean,
  prior?: ManualPeriod,
) {
  const retainBounds =
    !required &&
    input.windowStart === undefined &&
    input.windowEnd === undefined;
  const from = retainBounds ? prior?.windowStart : input.windowStart;
  const to = retainBounds ? prior?.windowEnd : input.windowEnd;
  const start = from == null ? null : Date.parse(from);
  const end = to == null ? null : Date.parse(to);
  const limitations = detail(
    !required && input.limitations === undefined
      ? prior?.limitations
      : input.limitations,
  );
  if (
    (start === null) !== (end === null) ||
    (required && (start === null || limitations === null)) ||
    (start !== null &&
      end !== null &&
      (!Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start > end ||
        end > Date.now() + 5 * 60_000))
  )
    throw new IntelligenceError("validation", "invalid_observation_period");
  return {
    windowStart: start === null ? null : new Date(start).toISOString(),
    windowEnd: end === null ? null : new Date(end).toISOString(),
    limitations,
  };
}

export type StoredObservation = ManualPeriod &
  Pick<ManualInsightContent, "method" | "sampleCount">;
export function hypothesisDetails(
  input: ManualInsightContent,
  kind: string,
  prior?: StoredObservation,
) {
  const method = detail(
    kind === "customer" && input.method === undefined
      ? prior?.method
      : input.method,
  );
  const count =
    (kind === "customer" && input.sampleCount === undefined
      ? prior?.sampleCount
      : input.sampleCount) ?? null;
  if (
    count !== null &&
    (!Number.isInteger(count) ||
      count < 1 ||
      count > 1_000_000 ||
      (kind === "customer" && !method))
  )
    throw new IntelligenceError("validation", "invalid_observation_sample");
  return {
    ...observationPeriod(input, kind === "trend", prior),
    method,
    sampleCount: count,
  };
}
