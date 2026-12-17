import { PgDialect } from "drizzle-orm/pg-core";
import { expect, it } from "vitest";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";

it("filters manual records before the bound and orders immutable positions with exact microseconds", async () => {
  const dialect = new PgDialect();
  let query: { sql: string; params: unknown[] } | undefined;
  const tx: AppTxExecutor = {
    async execute(value) {
      query = dialect.sqlToQuery(value);
      return [] as never;
    },
  };
  const repo = new IntelligenceRepository(async (_workspace, run) => run(tx));
  const workspaceId = "10000000-0000-4000-8000-000000000001";
  const cursor = {
    t: "2026-12-16T01:02:03.123456Z",
    id: "10000000-0000-4000-8000-000000000002",
  };
  await repo.listManualEvidenceHistory(tx, workspaceId, { limit: 25, cursor });
  expect(query?.sql).toContain(
    "e.kind='manual_customer' AND e.origin='manual' AND e.redacted_at IS NULL",
  );
  expect(query?.sql).toContain("r.revision=e.current_revision");
  expect(query?.sql).toContain("(e.created_at,e.id) <");
  expect(query?.sql).toContain("ORDER BY e.created_at DESC,e.id DESC LIMIT");
  expect(query?.sql).toContain("HH24:MI:SS.US");
  expect(query?.params).toEqual([workspaceId, cursor.t, cursor.id, 26]);
  await repo.listEvidence(tx, workspaceId);
  expect(query?.sql).toContain("ORDER BY r.captured_at DESC,e.id LIMIT 100");
});
