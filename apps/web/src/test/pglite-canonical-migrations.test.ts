import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { migratePGliteCanonical } from "./pglite-canonical-migrations";

function history(scripts: string[]) {
  const folder = mkdtempSync(join(tmpdir(), "embedded-journal-test-"));
  mkdirSync(join(folder, "meta"));
  const write = (values: string[]) => {
    for (const [index, value] of values.entries()) {
      writeFileSync(join(folder, `000${index}_test.sql`), value);
    }
    writeFileSync(
      join(folder, "meta/_journal.json"),
      JSON.stringify({
        version: "7",
        dialect: "postgresql",
        entries: values.map((_, index) => ({
          idx: index,
          version: "7",
          when: 1000 * (index + 1),
          tag: `000${index}_test`,
          breakpoints: true,
        })),
      }),
    );
  };
  write(scripts);
  return { folder, write, close: () => rmSync(folder, { recursive: true }) };
}
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

it("executes full scripts with dollar-quoted semicolons and records exact hashes once", async () => {
  const script = `CREATE TABLE example(value integer NOT NULL);
    CREATE FUNCTION increment(v integer) RETURNS integer LANGUAGE plpgsql AS $$
      BEGIN v := v + 1; RETURN v; END $$;
    INSERT INTO example VALUES(increment(3));`;
  const fixture = history([script]);
  const client = new PGlite();
  try {
    await migratePGliteCanonical(client, { migrationsFolder: fixture.folder });
    await migratePGliteCanonical(client, { migrationsFolder: fixture.folder });
    expect((await client.query("SELECT value FROM example")).rows).toEqual([
      { value: 4 },
    ]);
    expect(
      (
        await client.query(
          "SELECT hash,created_at::text AS created_at FROM drizzle.__drizzle_migrations",
        )
      ).rows,
    ).toEqual([{ hash: hash(script), created_at: "1000" }]);
  } finally {
    await client.close();
    fixture.close();
  }
});

it("rolls pending DDL and ledger back, retries corrected unapplied SQL and rejects applied tampering", async () => {
  const initial =
    "CREATE TABLE preserved(value text); INSERT INTO preserved VALUES('legacy');";
  const fixture = history([initial]);
  const client = new PGlite();
  try {
    await migratePGliteCanonical(client, { migrationsFolder: fixture.folder });
    fixture.write([
      initial,
      "CREATE TABLE pending(value integer); INSERT INTO absent_table VALUES(1);",
    ]);
    await expect(
      migratePGliteCanonical(client, { migrationsFolder: fixture.folder }),
    ).rejects.toThrow(/absent_table/u);
    expect(
      (await client.query("SELECT to_regclass('public.pending') AS name")).rows,
    ).toEqual([{ name: null }]);
    expect((await client.query("SELECT value FROM preserved")).rows).toEqual([
      { value: "legacy" },
    ]);
    expect(
      (await client.query("SELECT hash FROM drizzle.__drizzle_migrations"))
        .rows,
    ).toEqual([{ hash: hash(initial) }]);
    const corrected =
      "CREATE TABLE pending(value integer); INSERT INTO pending VALUES(7);";
    fixture.write([initial, corrected]);
    await migratePGliteCanonical(client, { migrationsFolder: fixture.folder });
    await migratePGliteCanonical(client, { migrationsFolder: fixture.folder });
    expect((await client.query("SELECT value FROM pending")).rows).toEqual([
      { value: 7 },
    ]);
    expect(
      (
        await client.query(
          "SELECT hash,created_at::text AS created_at FROM drizzle.__drizzle_migrations ORDER BY id",
        )
      ).rows,
    ).toEqual([
      { hash: hash(initial), created_at: "1000" },
      { hash: hash(corrected), created_at: "2000" },
    ]);
    await client.query(
      "UPDATE drizzle.__drizzle_migrations SET created_at=2001 WHERE hash=$1",
      [hash(corrected)],
    );
    await expect(
      migratePGliteCanonical(client, { migrationsFolder: fixture.folder }),
    ).rejects.toThrow(/timestamp mismatch/u);
    await client.query(
      "UPDATE drizzle.__drizzle_migrations SET created_at=2000 WHERE hash=$1",
      [hash(corrected)],
    );
    fixture.write([`${initial}\n-- tampered applied source`, corrected]);
    await expect(
      migratePGliteCanonical(client, { migrationsFolder: fixture.folder }),
    ).rejects.toThrow(/SQL hash mismatch/u);
    expect((await client.query("SELECT value FROM preserved")).rows).toEqual([
      { value: "legacy" },
    ]);
  } finally {
    await client.close();
    fixture.close();
  }
});
