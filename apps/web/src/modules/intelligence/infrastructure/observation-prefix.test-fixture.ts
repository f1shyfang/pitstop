import { strict as assert } from "node:assert";
import { sql } from "drizzle-orm";
import type { Sql } from "postgres";
import { observationColumns } from "./manual-observation-columns";

// Historical upgrade fixtures create real customer records before installing
// 0059. Only the unavailable fields are omitted. This cannot represent any
// enhanced command, prove readiness or authorize an incomplete trend.
function absent(values: Record<string, unknown>) {
  assert(
    Object.values(values).every((value) => value === null),
    "a historical prefix cannot store observation details",
  );
  return sql``;
}
const before0059: typeof observationColumns = {
  evidencePeriod: sql`NULL::text AS "windowStart",NULL::text AS "windowEnd",NULL::text AS limitations`,
  insightDetails: sql`NULL::text AS "windowStart",NULL::text AS "windowEnd",NULL::text AS limitations,NULL::text AS method,NULL::int AS "sampleCount"`,
  trendSource: sql`FALSE`,
  revisionNames: sql``,
  revisionValues: absent,
  insightNames: sql``,
  insightValues: absent,
  editInsight: absent,
  clearEvidence: sql``,
  clearInsight: sql``,
};

export async function columnsForRegisteredPrefix(
  client: Sql,
  namespace: string,
  expected: number,
) {
  const [row] = await client`SELECT
    (SELECT count(*)::int FROM ${client(namespace)}.__drizzle_migrations) AS applied,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema=${namespace}
      AND ((table_name='intelligence_evidence_revisions' AND column_name IN ('window_start','window_end','limitations'))
        OR (table_name='intelligence_insights' AND column_name IN ('window_start','window_end','limitations','method','sample_count')))) AS fields`;
  assert.equal(row.applied, expected, "unexpected native observation prefix");
  assert.equal(
    row.fields,
    expected < 46 ? 0 : 8,
    "incomplete manual observation schema",
  );
  return expected < 46 ? before0059 : observationColumns;
}
