import "server-only";
import { sql } from "drizzle-orm";

// Keep the accepted plan immutable. Only the finality trigger can attest
// corrections produced by this job's own deliveries. The job alias is j.
export const competitorGeneration = sql`COALESCE((
  SELECT max(f.result_generation)
  FROM intelligence_research_finalities f
  WHERE f.workspace_id=j.workspace_id AND f.job_id=j.id
),j.generation)`;
