import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { type MigrationConfig, readMigrationFiles } from "drizzle-orm/migrator";

/** Embedded-test adapter: stock journal bytes/hashes and transaction boundaries,
 * using PGlite's simple full-script protocol instead of prepared batch queries.
 * This is not the production migration command or native acceptance evidence. */
export async function migratePGliteCanonical(
  client: PGlite,
  config: MigrationConfig,
) {
  const migrations = readMigrationFiles(config);
  const schema = config.migrationsSchema ?? "drizzle";
  const table = config.migrationsTable ?? "__drizzle_migrations";
  const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
  const ledger = `${quote(schema)}.${quote(table)}`;
  for (const [index, migration] of migrations.entries()) {
    assert(Number.isSafeInteger(migration.folderMillis));
    assert(
      index === 0 ||
        migration.folderMillis > migrations[index - 1].folderMillis,
      "registered migration timestamps must increase",
    );
  }
  const { rows: existing } = await client.query<{ ledger: string | null }>(
    "SELECT to_regclass($1)::text AS ledger",
    [ledger],
  );
  if (!existing[0]?.ledger) {
    const { rows } = await client.query(`
      SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
        AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass
          AND d.objid=c.oid AND d.deptype='e')
    `);
    assert.equal(
      rows.length,
      0,
      "nonempty embedded database has no migration ledger",
    );
  }
  await client.exec(`CREATE SCHEMA IF NOT EXISTS ${quote(schema)};
    CREATE TABLE IF NOT EXISTS ${ledger} (
      id serial PRIMARY KEY, hash text NOT NULL, created_at bigint
    );`);
  const { rows: applied } = await client.query<{
    hash: string;
    created_at: string;
  }>(`SELECT hash,created_at::text AS created_at FROM ${ledger} ORDER BY id`);
  assert(
    applied.length <= migrations.length,
    "unknown embedded migration ledger",
  );
  for (const [index, row] of applied.entries()) {
    assert.equal(
      row.hash,
      migrations[index].hash,
      "embedded migration SQL hash mismatch",
    );
    assert.equal(
      row.created_at,
      String(migrations[index].folderMillis),
      "embedded migration timestamp mismatch",
    );
  }
  // All pending DDL and ledger inserts commit together, as in Drizzle's dialect.
  await client.transaction(async (tx) => {
    for (const migration of migrations.slice(applied.length)) {
      for (const script of migration.sql) {
        // A breakpoint chunk can contain several statements and dollar-quoted
        // function bodies. Never split at semicolons or rewrite authority SQL.
        await tx.exec(script);
      }
      await tx.query(`INSERT INTO ${ledger}(hash,created_at) VALUES($1,$2)`, [
        migration.hash,
        migration.folderMillis,
      ]);
    }
  });
}
