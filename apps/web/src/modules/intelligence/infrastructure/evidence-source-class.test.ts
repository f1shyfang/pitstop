import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";

const workspaceId = "10000000-0000-4000-8000-000000000001";
const id = "10000000-0000-4000-8000-000000000002";
// This unit suite isolates source classification/dedup SQL. Real erasure
// matching and canonical authority are proved by the dedicated adapter/native suites.
const repository = new IntelligenceRepository(
  async () => {
    throw new Error("supplied tx only");
  },
  {
    requireContentAvailable: async () => {},
    suppressedContentIndices: async () => new Set<number>(),
    recordEvidenceErasure: async () => {
      throw Error("Unexpected redaction in classification unit fixture");
    },
  },
);
const dialect = new PgDialect();
function fixture(
  options: {
    sourceClass?: string | null;
    provider?: string;
    type?: string;
    prior?: boolean;
    kind?: string;
    changed?: boolean;
    expired?: boolean;
    previousProvider?: string;
    previousVersion?: string;
    previousOrigin?: string;
    priorOrigin?: string;
    generation?: number;
  } = {},
) {
  const queries: { sql: string; params: unknown[] }[] = [];
  const sourceClass =
    options.sourceClass === undefined
      ? "discovered_source"
      : options.sourceClass;
  const execute = async (query: SQL) => {
    const q = dialect.sqlToQuery(query);
    queries.push(q);
    if (
      q.sql.includes("SELECT") &&
      q.sql.includes("FROM intelligence_research_jobs")
    )
      return [
        {
          id,
          type: options.type ?? "customer_sources",
          provider: options.provider ?? "tavily",
          generation: options.generation ?? 1,
          input_refs: [],
          config_revision: "config",
        },
      ];
    if (
      q.sql.includes("SELECT") &&
      q.sql.includes("FROM intelligence_workspace_state")
    )
      return [{ generation: 1 }];
    // The current evidence read contains a retention subquery over revisions.
    // Only a standalone revision lookup should return a provider revision.
    const readsEvidence = /\bFROM intelligence_evidence\b/.test(q.sql);
    if (
      q.sql.startsWith("SELECT") &&
      !readsEvidence &&
      q.sql.includes("FROM intelligence_evidence_revisions")
    )
      return [
        {
          source_class: sourceClass,
          origin: options.previousOrigin ?? "provider",
          provider: options.previousProvider ?? "tavily",
          provider_version: options.previousVersion ?? "search",
          excerpt: options.changed ? "old" : "source",
          reference_url: "https://example.com/",
          observed_at: null,
          payload: null,
        },
      ];
    if (q.sql.startsWith("SELECT") && readsEvidence)
      return [
        {
          id,
          kind: options.kind ?? "manual_customer",
          origin: q.sql.includes("FOR UPDATE")
            ? "manual"
            : (options.priorOrigin ?? "provider"),
          current_revision: 1,
          version: 1,
          expired: options.expired ?? false,
          redacted_at: null,
          source_class: sourceClass,
          revision_origin: "manual",
          provider: null,
          provider_version: null,
        },
      ];
    if (q.sql.startsWith("INSERT INTO intelligence_evidence("))
      return options.prior ? [] : [{ id, current_revision: 1 }];
    if (q.sql.includes("RETURNING generation")) return [{ generation: 2 }];
    if (q.sql.includes("RETURNING")) return [{ id }];
    return [];
  };
  return { tx: { execute } as AppTxExecutor, queries };
}
function finish(tx: AppTxExecutor, overrides: Record<string, unknown> = {}) {
  return repository.finishResearchJob(tx, {
    workspaceId,
    jobId: id,
    type: "customer_sources",
    fencingToken: id,
    digestSecret: "fixture",
    results: [
      {
        result: {
          provider: "tavily",
          version: "search",
          outcome: "succeeded",
          observations: [
            {
              title: "source",
              excerpt: "source",
              url: "https://example.com/",
              observedAt: null,
              externalId: "source-id",
            },
          ],
        },
      },
    ],
    ...overrides,
  });
}
function revisionWrites(queries: { sql: string; params: unknown[] }[]) {
  return queries.filter((q) =>
    q.sql.startsWith("INSERT INTO intelligence_evidence_revisions"),
  );
}

describe("evidence source classification compatibility", () => {
  it("legacy manual create explicitly writes observation and returns it", async () => {
    const { tx, queries } = fixture();
    const result = await repository.createManualEvidence(tx, workspaceId, {
      excerpt: "observed",
    });
    expect(result).toMatchObject({
      sourceClass: "manual_observation",
      verified: false,
    });
    expect(revisionWrites(queries)[0].sql).toContain("source_class");
  });
  it.each(["manual_review", "manual_observation"])(
    "correction preserves %s",
    async (sourceClass) => {
      const { tx, queries } = fixture({ sourceClass });
      const result = await repository.correctManualEvidence(
        tx,
        workspaceId,
        id,
        1,
        { excerpt: "corrected" },
      );
      expect(result).toMatchObject({
        sourceClass: sourceClass,
        verified: false,
      });
      expect(revisionWrites(queries)[0].params).toContain(sourceClass);
    },
  );
  it.each([null, "discovered_source", "competitor_ad"])(
    "correction rejects unknown/incompatible class %s before writes",
    async (sourceClass) => {
      const { tx, queries } = fixture({ sourceClass });
      await expect(
        repository.correctManualEvidence(tx, workspaceId, id, 1, {
          excerpt: "corrected",
        }),
      ).rejects.toMatchObject({
        code: "conflict",
        reason: "evidence_source_class_unknown",
      });
      expect(revisionWrites(queries)).toHaveLength(0);
    },
  );
  it("refuses a due manual correction before writing a new revision", async () => {
    const { tx, queries } = fixture({
      sourceClass: "manual_observation",
      expired: true,
    });
    await expect(
      repository.correctManualEvidence(tx, workspaceId, id, 1, {
        excerpt: "corrected",
      }),
    ).rejects.toMatchObject({
      code: "conflict",
      reason: "content_retention_due",
    });
    expect(revisionWrites(queries)).toHaveLength(0);
  });
  it("Tavily writes discovered source explicitly", async () => {
    const { tx, queries } = fixture();
    await finish(tx);
    expect(revisionWrites(queries)[0].sql).toContain("source_class");
    expect(revisionWrites(queries)[0].params).toContain("discovered_source");
  });
  it("rejects result provider disagreeing with accepted job before resource writes", async () => {
    const { tx, queries } = fixture({ provider: "meta_ad_library" });
    await expect(finish(tx)).rejects.toMatchObject({ code: "conflict" });
    expect(
      queries.some((q) =>
        q.sql.startsWith("INSERT INTO intelligence_research_batches"),
      ),
    ).toBe(false);
  });
  it("rejects caller type differing from accepted job", async () => {
    const { tx } = fixture({ type: "trend_sources" });
    await expect(finish(tx)).rejects.toMatchObject({ code: "conflict" });
  });
  it.each([null, "manual_review", "competitor_ad"])(
    "dedup never delivers unknown/wrong revision class %s",
    async (sourceClass) => {
      const { tx, queries } = fixture({ prior: true, sourceClass });
      const result = await finish(tx);
      expect(result).toMatchObject({ inserted: 0, observations: 0 });
      expect(revisionWrites(queries)).toHaveLength(0);
      expect(
        queries.some((q) =>
          q.sql.startsWith("INSERT INTO intelligence_batch_observations"),
        ),
      ).toBe(false);
    },
  );
  it("read projections select class from the exact revision", async () => {
    const { tx, queries } = fixture();
    await repository.listEvidence(tx, workspaceId);
    await repository.getEvidence(tx, workspaceId, id);
    expect(
      queries
        .filter((q) => q.sql.startsWith("SELECT"))
        .every((q) => q.sql.includes("r.source_class")),
    ).toBe(true);
  });
  it.each(["manual_customer", "trend_source"])(
    "unchanged exact-class dedup preserves original %s kind across source contexts",
    async (kind) => {
      const { tx, queries } = fixture({
        prior: true,
        kind,
        type: "trend_sources",
      });
      const result = await finish(tx, { type: "trend_sources" });
      expect(result).toMatchObject({ inserted: 0, observations: 1 });
      expect(revisionWrites(queries)).toHaveLength(0);
      expect(
        queries.some((q) =>
          q.sql.startsWith("UPDATE intelligence_evidence SET"),
        ),
      ).toBe(false);
      expect(
        queries.find((q) => q.sql.startsWith("SELECT excerpt"))?.sql,
      ).toContain("revision=");
    },
  );
  it("changed known-class source appends same class before invalidation and delivery", async () => {
    const { tx, queries } = fixture({ prior: true, changed: true });
    expect(await finish(tx)).toMatchObject({ inserted: 0, observations: 1 });
    expect(revisionWrites(queries)).toHaveLength(1);
    expect(revisionWrites(queries)[0].params).toContain("discovered_source");
    const revision = queries.findIndex((q) =>
      q.sql.startsWith("INSERT INTO intelligence_evidence_revisions"),
    );
    const invalidation = queries.findIndex((q) =>
      q.sql.startsWith("INSERT INTO intelligence_invalidation_outbox"),
    );
    const delivery = queries.findIndex((q) =>
      q.sql.startsWith("INSERT INTO intelligence_batch_observations"),
    );
    expect(revision).toBeLessThan(invalidation);
    expect(invalidation).toBeLessThan(delivery);
  });
  it.each([
    { previousProvider: "unknown" },
    { previousVersion: "other" },
    { previousOrigin: "manual" },
    { priorOrigin: "manual" },
    { kind: "competitor_ad" },
  ])("dedup rejects incompatible retained provenance %j", async (options) => {
    const { tx, queries } = fixture({ prior: true, ...options });
    expect(await finish(tx)).toMatchObject({ inserted: 0, observations: 0 });
    expect(revisionWrites(queries)).toHaveLength(0);
  });
  it("accepted Meta job writes competitor_ad", async () => {
    const { tx, queries } = fixture({
      type: "competitor_ads",
      provider: "meta_ad_library",
    });
    await finish(tx, {
      type: "competitor_ads",
      results: [
        {
          result: {
            provider: "meta_ad_library",
            version: "v1",
            outcome: "succeeded",
            observations: [
              {
                title: "ad",
                excerpt: "ad",
                url: "https://example.com/",
                observedAt: null,
                externalId: "ad-id",
              },
            ],
          },
        },
      ],
    });
    expect(revisionWrites(queries)[0].params).toContain("competitor_ad");
  });
  it("unmapped accepted provider cannot be legitimized by matching result", async () => {
    const { tx } = fixture({ provider: "unknown" });
    await expect(
      finish(tx, {
        results: [
          {
            result: {
              provider: "unknown",
              version: "v1",
              outcome: "succeeded",
              observations: [],
            },
          },
        ],
      }),
    ).rejects.toMatchObject({ code: "conflict" });
  });
  it("generation invalidation still cancels before evidence writes", async () => {
    const { tx, queries } = fixture({ generation: 0 });
    expect(await finish(tx)).toMatchObject({
      committed: false,
      cancelled: true,
      inserted: 0,
    });
    expect(revisionWrites(queries)).toHaveLength(0);
  });
  it("Radar projects the captured revision class instead of current head metadata", async () => {
    const queries: string[] = [];
    const captured = {
      id,
      captured_revision: 1,
      current_revision: 2,
      sourceClass: "competitor_ad",
      stale: true,
    };
    const tx = {
      execute: async (query: SQL) => {
        const { sql: text } = dialect.sqlToQuery(query);
        queries.push(text);
        if (text.includes("FROM intelligence_competitors"))
          return [
            {
              id,
              name: "Competitor",
              normalized_website: null,
              description: "",
              version: 1,
              archived_at: null,
            },
          ];
        if (text.includes("FROM intelligence_research_batches"))
          return [
            {
              id,
              outcome: "succeeded",
              returned_count: 1,
              received_at: new Date(),
            },
          ];
        if (text.includes("FROM intelligence_batch_observations"))
          return [captured];
        if (text.includes("SELECT generation")) return [{ generation: 1 }];
        return [];
      },
    } as AppTxExecutor;
    const result = await repository.radarSnapshot(tx, workspaceId, true);
    expect(result.observations).toEqual([captured]);
    const projection = queries.find((query) =>
      query.includes("FROM intelligence_batch_observations"),
    );
    expect(projection).toContain('r.source_class AS "sourceClass"');
    expect(projection).toContain("r.revision=bo.revision");
  });
  it("owner-supplied class cannot reclassify a manual correction", async () => {
    const { tx, queries } = fixture({ sourceClass: "manual_review" });
    const input = { excerpt: "correction", sourceClass: "discovered_source" };
    expect(
      await repository.correctManualEvidence(tx, workspaceId, id, 1, input),
    ).toMatchObject({ sourceClass: "manual_review" });
    expect(revisionWrites(queries)[0].params).not.toContain(
      "discovered_source",
    );
  });
});

it.each(["discovered_source", null])(
  "fact-only persistence associates only known class %s without finalizing the job",
  async (sourceClass) => {
    const { tx, queries } = fixture({ prior: true, sourceClass });
    const result = await repository.persistResearchObservations(tx, {
      workspaceId,
      jobId: id,
      type: "customer_sources",
      provider: "tavily",
      digestSecret: "fixture",
      results: [
        {
          result: {
            provider: "tavily",
            version: "search",
            outcome: "succeeded",
            observations: [
              {
                title: "source",
                excerpt: "source",
                url: "https://example.com/",
                observedAt: null,
                externalId: "source-id",
              },
            ],
          },
        },
      ],
    });
    expect(result).toMatchObject({
      inserted: 0,
      observations: sourceClass ? 1 : 0,
      batchId: id,
    });
    expect(
      queries.some((q) =>
        q.sql.startsWith("UPDATE intelligence_research_jobs"),
      ),
    ).toBe(false);
    expect(
      queries.filter((q) =>
        q.sql.startsWith("INSERT INTO intelligence_batch_observations"),
      ),
    ).toHaveLength(sourceClass ? 1 : 0);
    expect(revisionWrites(queries)).toHaveLength(0);
  },
);
