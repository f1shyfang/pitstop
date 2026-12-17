import { sql } from "drizzle-orm";
import type {
  hypothesisDetails,
  observationPeriod,
} from "../application/manual-observation";

type Period = ReturnType<typeof observationPeriod>;
type Details = ReturnType<typeof hypothesisDetails>;

// Each projection travels with the corresponding insert and erasure fields.
// Return UTC instants consistently for the native and embedded drivers.
export const observationColumns = {
  evidencePeriod: sql`to_char(r.window_start AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "windowStart",
  to_char(r.window_end AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "windowEnd",r.limitations`,
  insightDetails: sql`to_char(window_start AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "windowStart",
  to_char(window_end AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "windowEnd",
  limitations,method,sample_count AS "sampleCount"`,
  trendSource: sql`r.window_start IS NOT NULL AND r.window_end IS NOT NULL AND r.limitations IS NOT NULL`,
  revisionNames: sql`,window_start,window_end,limitations`,
  revisionValues: (period: Period) =>
    sql`,${period.windowStart},${period.windowEnd},${period.limitations}`,
  insightNames: sql`,window_start,window_end,limitations,method,sample_count`,
  insightValues: (details: Details) =>
    sql`,${details.windowStart},${details.windowEnd},${details.limitations},${details.method},${details.sampleCount}`,
  editInsight: (details: Details) =>
    sql`window_start=${details.windowStart},window_end=${details.windowEnd},limitations=${details.limitations},method=${details.method},sample_count=${details.sampleCount},`,
  clearEvidence: sql`window_start=NULL,window_end=NULL,limitations=NULL,`,
  clearInsight: sql`window_start=NULL,window_end=NULL,limitations=NULL,method=NULL,sample_count=NULL,`,
};
