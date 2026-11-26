import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import {
  applyPublishingConnectionComponentColumns,
  publishingConnectionComponentColumnSql,
} from "./component-connection-columns.test-fixture";

it("uses actual canonical column declarations without pretending a historical component fixture has pilot guards", async () => {
  const db = new PGlite();
  try {
    await db.exec(
      "CREATE TABLE publishing_accounts(id uuid);CREATE TABLE publishing_connections_oauth(id uuid);",
    );
    await applyPublishingConnectionComponentColumns(db);
    const rows = await db.query<{ table_name: string; column_name: string }>(
      "SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=current_schema()",
    );
    expect(rows.rows).toEqual(
      expect.arrayContaining([
        { table_name: "publishing_accounts", column_name: "revision" },
        { table_name: "publishing_connections_oauth", column_name: "revision" },
        {
          table_name: "publishing_connections_oauth",
          column_name: "pilot_terminal_result_id",
        },
      ]),
    );
    const tables = await db.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema=current_schema()",
    );
    expect(tables.rows[0].count).toBe(2);
    const guards = await db.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM pg_trigger WHERE tgname LIKE 'publishing_pilot_%'",
    );
    expect(guards.rows[0].count).toBe(0);
  } finally {
    await db.close();
  }
});
it("fails closed if the canonical column/constraint boundary changes", async () => {
  const source = await readFile(
    new URL(
      "../../../../drizzle/0026_pilot_publishing_connections.sql",
      import.meta.url,
    ),
    "utf8",
  );
  expect(() =>
    publishingConnectionComponentColumnSql(
      source.replace(
        "ADD COLUMN pilot_terminal_result_id uuid,",
        "ADD COLUMN unreviewed_shape text,",
      ),
    ),
  ).toThrow("prefix_changed");
  expect(() =>
    publishingConnectionComponentColumnSql(
      source.replace("publishing_pilot_flow_scope_fk", "changed_scope_fk"),
    ),
  ).toThrow("markers_changed");
});
