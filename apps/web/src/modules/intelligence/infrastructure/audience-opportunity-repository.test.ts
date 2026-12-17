import { PgDialect } from "drizzle-orm/pg-core";
import { expect, it } from "vitest";
import { createOpportunityRepository } from "./audience-opportunity-repository";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";

const ws = "10000000-0000-4000-8000-000000000001";
const insightId = "10000000-0000-4000-8000-000000000002";
const audienceId = "10000000-0000-4000-8000-000000000003";
const evidenceId = "10000000-0000-4000-8000-000000000004";
const input = {
  insightId,
  audienceId,
  expectedInsightVersion: 2,
  expectedAudienceVersion: 3,
};
const source = {
  current_revision: 1,
  redacted_at: null,
  excerpt: "retained private citation",
  kind: "manual_customer",
  origin: "manual",
  revision_origin: "manual",
  source_class: "manual_review",
  head_provider: null,
  head_provider_version: null,
  provider: null,
  provider_version: null,
};
function fixture(
  change: Record<string, unknown> = {},
  insightChange: Record<string, unknown> = {},
  audienceChange: Record<string, unknown> = {},
) {
  const queries: { sql: string; params: unknown[] }[] = [];
  const dialect = new PgDialect();
  const tx: AppTxExecutor = {
    async execute(query) {
      const q = dialect.sqlToQuery(query);
      queries.push(q);
      if (
        q.sql.startsWith(
          "SELECT evidence_id,revision FROM intelligence_insight_sources",
        )
      )
        return [{ evidence_id: evidenceId, revision: 1 }] as never;
      if (q.sql.includes("JOIN intelligence_evidence_revisions"))
        return [{ ...source, ...change }] as never;
      if (q.sql.includes("FROM intelligence_insights"))
        return [
          {
            version: 2,
            status: "accepted",
            kind: "customer",
            ...insightChange,
          },
        ] as never;
      if (q.sql.includes("FROM intelligence_audiences"))
        return [{ version: 3, archived_at: null, ...audienceChange }] as never;
      if (q.sql.includes("FROM intelligence_workspace_state"))
        return [{ generation: 7 }] as never;
      return [];
    },
  };
  const repo = createOpportunityRepository(
    new IntelligenceRepository(async (_ws, run) => run(tx)),
  );
  return { tx, repo, queries };
}
it("resolves current exact producer lineage without copied content", async () => {
  const f = fixture();
  expect(await f.repo.resolveProducers(f.tx, ws, input)).toEqual({
    audienceId,
    audienceVersion: 3,
    insightId,
    insightVersion: 2,
    generation: 7,
    sources: [{ evidenceId, revision: 1 }],
  });
  expect(f.queries.every((q) => q.params.includes(ws))).toBe(true);
  const locks = f.queries.filter((q) => q.sql.includes("FOR SHARE"));
  expect(locks[0].sql).toContain("FOR SHARE OF e,r");
  expect(locks[1].sql).toContain("FROM intelligence_insights");
  expect(locks[2].sql).toContain("FROM intelligence_audiences");
});
for (const [name, change] of Object.entries({
  expired: { expired: true },
  redacted: { redacted_at: new Date() },
  old: { current_revision: 2 },
  erased: { excerpt: null },
  unknown: { source_class: null },
  forgedManual: { provider: "tavily" },
  originMismatch: { revision_origin: "provider" },
}))
  it(`rejects ${name} citation`, async () => {
    const f = fixture(change);
    await expect(
      f.repo.resolveProducers(f.tx, ws, input),
    ).rejects.toBeDefined();
    expect(
      f.queries.some((q) => q.sql.includes("FROM intelligence_insights")),
    ).toBe(false);
  });
for (const [name, change] of Object.entries({
  expired: { expired: true },
  draft: { status: "draft" },
  stale: { status: "stale" },
  trend: { kind: "trend" },
  oldVersion: { version: 1 },
}))
  it(`rejects ${name} insight`, async () => {
    const f = fixture({}, change);
    await expect(
      f.repo.resolveProducers(f.tx, ws, input),
    ).rejects.toMatchObject({ reason: "insight_not_current_customer" });
  });
for (const change of [{ version: 2 }, { archived_at: new Date() }])
  it("rejects changed audience", async () => {
    const f = fixture({}, {}, change);
    await expect(
      f.repo.resolveProducers(f.tx, ws, input),
    ).rejects.toMatchObject({ reason: "audience_not_current" });
  });
it("accepts known actual Tavily revision provenance", async () => {
  const f = fixture({
    origin: "provider",
    revision_origin: "provider",
    provider: "tavily",
    provider_version: "search",
    head_provider: "tavily",
    head_provider_version: "search",
    source_class: "discovered_source",
  });
  await expect(f.repo.resolveProducers(f.tx, ws, input)).resolves.toMatchObject(
    { insightVersion: 2 },
  );
});
it("queries actual pending persisted Planning events", async () => {
  const f = fixture();
  await f.repo.requireDestinationDrained(f.tx, ws);
  expect(f.queries[0].sql).toContain(
    "destination='planning' AND acknowledged_at IS NULL",
  );
});
