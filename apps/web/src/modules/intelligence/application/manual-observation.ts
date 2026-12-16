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

export function observationPeriod(input: ManualPeriod, required: boolean) {
  const start =
    input.windowStart == null ? null : Date.parse(input.windowStart);
  const end = input.windowEnd == null ? null : Date.parse(input.windowEnd);
  const limitations = detail(input.limitations);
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

export function hypothesisDetails(input: ManualInsightContent, kind: string) {
  const method = detail(input.method);
  const count = input.sampleCount ?? null;
  if (
    count !== null &&
    (!Number.isInteger(count) ||
      count < 1 ||
      count > 1_000_000 ||
      (kind === "customer" && !method))
  )
    throw new IntelligenceError("validation", "invalid_observation_sample");
  return {
    ...observationPeriod(input, kind === "trend"),
    method,
    sampleCount: count,
  };
}
