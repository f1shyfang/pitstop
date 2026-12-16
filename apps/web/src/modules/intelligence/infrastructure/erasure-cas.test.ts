import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { expect, it } from "vitest";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";

it("rejects a stale redaction version before any scrub or erasure side effect", async () => {
  const queries: string[] = [];
  const dialect = new PgDialect();
  const tx: AppTxExecutor = {
    async execute<T>(statement: SQL) {
      const query = dialect.sqlToQuery(statement).sql;
      queries.push(query);
      if (
        query.startsWith("SELECT") &&
        query.includes("FROM intelligence_evidence")
      )
        return [
          {
            id: "10000000-0000-4000-8000-000000000002",
            version: 2,
            redacted_at: null,
          },
        ] as T[];
      if (query.includes("RETURNING generation"))
        return [{ generation: 2 }] as T[];
      return [];
    },
  };
  const repo = new IntelligenceRepository(async () => {
    throw Error("No owner impersonation");
  });
  await expect(
    repo.scrubEvidence(
      tx,
      "10000000-0000-4000-8000-000000000001",
      "10000000-0000-4000-8000-000000000002",
      1,
    ),
  ).rejects.toMatchObject({ code: "conflict" });
  expect(
    queries.some((q) =>
      /^UPDATE|INSERT INTO intelligence_evidence_erasures|INSERT INTO intelligence_erasure_tombstones/u.test(
        q,
      ),
    ),
  ).toBe(false);
});
