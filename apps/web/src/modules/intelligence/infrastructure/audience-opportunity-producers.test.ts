import { PgDialect } from "drizzle-orm/pg-core";
import { expect, it, vi } from "vitest";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";

it("archiving an insight emits an exact persisted downstream invalidation in its transaction", async () => {
  const statements: string[] = [];
  const dialect = new PgDialect();
  const tx: AppTxExecutor = {
    async execute(query) {
      const text = dialect.sqlToQuery(query).sql;
      statements.push(text);
      if (text.includes("RETURNING version")) return [{ version: 2 }] as never;
      if (text.includes("RETURNING generation"))
        return [{ generation: 2 }] as never;
      return [];
    },
  };
  const repository = new IntelligenceRepository(async (_workspace, run) =>
    run(tx),
  );
  await repository.archiveInsight(
    tx,
    "00000000-0000-4000-8000-000000000001",
    "00000000-0000-4000-8000-000000000002",
    1,
  );
  expect(
    statements.some(
      (text) =>
        text.includes("INSERT INTO intelligence_invalidation_outbox") &&
        text.includes("insight_id"),
    ),
  ).toBe(true);
});

it("rejects ambiguous or malformed audience identities before any database writes", async () => {
  const execute = vi.fn(async () => []);
  const tx: AppTxExecutor = { execute };
  const repo = new IntelligenceRepository(async (_ws, run) => run(tx));
  const id = "cafe0000-0000-4000-8000-000000000002";
  for (const rows of [
    [
      { id, name: "First" },
      { id: id.toUpperCase(), name: "Second" },
    ],
    [
      { clientRowKey: "draft", name: "First" },
      { clientRowKey: "draft", name: "Second" },
    ],
    [{ id: "broken", name: "Invalid" }],
  ]) {
    await expect(
      repo.replaceAudiences(
        tx,
        "00000000-0000-4000-8000-000000000001",
        1,
        rows,
      ),
    ).rejects.toMatchObject({ code: "validation" });
  }
  expect(execute).not.toHaveBeenCalled();
});

it("audience removal stales opportunities and emits one target at one new generation", async () => {
  const dialect = new PgDialect();
  const queries: { sql: string; params: unknown[] }[] = [];
  const tx: AppTxExecutor = {
    async execute(query) {
      const q = dialect.sqlToQuery(query);
      queries.push(q);
      if (q.sql.startsWith("SELECT audience_set_version"))
        return [{ audience_set_version: 1 }] as never;
      if (q.sql.startsWith("SELECT id,name,normalized_name"))
        return [
          {
            id: "00000000-0000-4000-8000-000000000002",
            name: "Audience",
            normalized_name: "audience",
            description: "",
            position: 0,
            version: 1,
          },
        ] as never;
      if (q.sql.includes("RETURNING audience_set_version"))
        return [{ audience_set_version: 2 }] as never;
      if (q.sql.includes("RETURNING generation"))
        return [{ generation: 9 }] as never;
      return [];
    },
  };
  const repo = new IntelligenceRepository(async (_ws, run) => run(tx));
  await repo.replaceAudiences(
    tx,
    "00000000-0000-4000-8000-000000000001",
    1,
    [],
  );
  const events = queries.filter((q) =>
    q.sql.startsWith("INSERT INTO intelligence_invalidation_outbox"),
  );
  expect(events).toHaveLength(1);
  expect(events[0].sql).toContain("audience_id");
  expect(events[0].sql).toContain("'research_use_v1','invalidated'");
  expect(events[0].params).toContain(9);
  expect(
    queries.filter((q) => q.sql.includes("SET generation=generation+1")),
  ).toHaveLength(1);
  expect(
    queries.some(
      (q) =>
        q.sql.startsWith("UPDATE intelligence_audience_opportunities") &&
        q.sql.includes("status='stale'"),
    ),
  ).toBe(true);
});
