// The same v1 thresholds govern the comparison and its explanation.
export const minimumImpressions = 1000;
export const minimumEngagements = 20;
export type ComparisonIssue =
  | "too_few"
  | "definitions"
  | "partitions"
  | "intervals"
  | "tie"
  | "coverage";
export type CandidateExclusion =
  | "missing_impressions"
  | "missing_engagements"
  | "low_impressions"
  | "low_engagements";
export type LearningQuery = {
  platform?: string;
  dimension?: string;
  from?: string;
  to?: string;
  candidates?: {
    id: string;
    impressions: string | null;
    engagements: string | null;
    exclusions?: CandidateExclusion[];
  }[];
  // Older records did not distinguish missing measurements from zero.
  comparison?: { unmappedRows: number; issues: ComparisonIssue[] };
  winner?: string | null;
  label?: string;
};
