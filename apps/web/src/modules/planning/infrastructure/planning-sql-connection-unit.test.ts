import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { createPlanningSqlConnection } from "./planning-sql-connection";

describe("Planning SQL placeholder binding", () => {
  it("keeps arrays as one parameter and normalizes dates without altering JSON text", async () => {
    let statement: SQL | null = null;
    const connection = createPlanningSqlConnection(async (received) => {
      statement = received;
      return [];
    });
    const timestamp = new Date("2026-01-02T03:04:05.678Z");
    const encodedJson = '{"state":"running"}';
    await connection.query(
      "SELECT $1::uuid[] AS ids,$2::timestamptz AS at,$3::jsonb AS evidence",
      [
        [
          "10000000-0000-4000-8000-000000000001",
          "10000000-0000-4000-8000-000000000002",
        ],
        timestamp,
        encodedJson,
      ],
    );

    if (!statement) throw new Error("SQL adapter did not execute.");
    const query = new PgDialect().sqlToQuery(statement);
    expect(query.params).toEqual([
      [
        "10000000-0000-4000-8000-000000000001",
        "10000000-0000-4000-8000-000000000002",
      ],
      timestamp.toISOString(),
      encodedJson,
    ]);
    expect(query.sql).toContain("$1::uuid[]");
    expect(query.sql).toContain("$2::timestamptz");
    expect(query.sql).toContain("$3::jsonb");
  });
});
