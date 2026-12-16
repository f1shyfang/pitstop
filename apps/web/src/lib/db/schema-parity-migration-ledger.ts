import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Sql } from "postgres";
import postgres from "postgres";
import { registeredMigrationTagPattern } from "./schema-parity-contracts";

export interface RegisteredMigration {
  tag: string;
  when: number;
  hash: string;
}

/** Hash the exact SQL bytes consumed by Drizzle; timestamps alone do not identify history. */
export function readRegisteredMigrations(
  folder: string,
): RegisteredMigration[] {
  const journal = JSON.parse(
    readFileSync(join(folder, "meta/_journal.json"), "utf8"),
  );
  assert.equal(
    journal.dialect,
    "postgresql",
    "expected PostgreSQL migration journal",
  );
  assert(
    Array.isArray(journal.entries) && journal.entries.length > 0,
    "empty migration journal",
  );
  const tags = new Set<string>();
  let previous = -1;
  return journal.entries.map(
    (entry: { idx: number; tag: string; when: number }, index: number) => {
      assert.equal(
        entry.idx,
        index,
        "migration journal indices are not contiguous",
      );
      assert(
        typeof entry.tag === "string" &&
          registeredMigrationTagPattern.test(entry.tag),
        "invalid migration tag",
      );
      assert(!tags.has(entry.tag), "duplicate migration tag");
      tags.add(entry.tag);
      assert(
        Number.isSafeInteger(entry.when) && entry.when > previous,
        "migration timestamps are not strictly increasing",
      );
      previous = entry.when;
      const sql = readFileSync(join(folder, `${entry.tag}.sql`), "utf8");
      return {
        tag: entry.tag,
        when: entry.when,
        hash: createHash("sha256").update(sql).digest("hex"),
      };
    },
  );
}

export interface MigrationLedgerOptions {
  migrationsSchema?: string;
  migrationsTable?: string;
  /** Native rehearsals restrict inspection to their exact owned application schemas. */
  applicationSchemas?: string[];
}

/** Read-only admission check. Unknown history must be investigated, never adopted or rewritten. */
export async function assertMigrationLedgerPrefix(
  client: Sql,
  registered: RegisteredMigration[],
  options: MigrationLedgerOptions = {},
): Promise<{ applied: number; pending: number }> {
  assert(registered.length > 0, "empty registered migrations");
  registered.forEach((entry, index) => {
    assert(
      Number.isSafeInteger(entry.when) &&
        entry.when >= 0 &&
        (!index || entry.when > registered[index - 1].when),
      "registered timestamps are not strictly increasing",
    );
    assert(/^[a-f0-9]{64}$/u.test(entry.hash), "invalid registered SQL hash");
  });
  const schema = options.migrationsSchema ?? "drizzle";
  const table = options.migrationsTable ?? "__drizzle_migrations";
  const relation = await client`
    SELECT c.oid::text AS oid,c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=${schema} AND c.relname=${table}`;
  assert(relation.length <= 1, "ambiguous migration ledger relation");
  let rows: Array<{ id: number; hash: string; created_at: string | null }> = [];
  if (relation.length) {
    assert.equal(
      relation[0].relkind,
      "r",
      "migration ledger is not an ordinary table",
    );
    const columns = await client`
      SELECT attname AS name,atttypid::regtype::text AS type,attnotnull AS required
      FROM pg_attribute WHERE attrelid=${relation[0].oid}::oid AND attnum>0 AND NOT attisdropped ORDER BY attnum`;
    assert.deepEqual(
      columns.map((row) => ({ ...row })),
      [
        { name: "id", type: "integer", required: true },
        { name: "hash", type: "text", required: true },
        { name: "created_at", type: "bigint", required: false },
      ],
      "unexpected migration ledger columns",
    );
    const [primary] = await client`
      SELECT count(*)::int AS count FROM pg_constraint WHERE conrelid=${relation[0].oid}::oid AND contype='p' AND conkey=ARRAY[1]::smallint[]`;
    assert.equal(
      primary.count,
      1,
      "migration ledger requires an unambiguous id primary key",
    );
    rows = await client<
      { id: number; hash: string; created_at: string | null }[]
    >`
      SELECT id,hash,created_at::text AS created_at FROM ${client(schema)}.${client(table)} ORDER BY id`;
  }
  assert(
    rows.length <= registered.length,
    "unknown migration ledger exceeds registered history",
  );
  for (const [index, row] of rows.entries()) {
    assert(
      Number.isSafeInteger(row.id) &&
        row.id > 0 &&
        (!index || row.id > rows[index - 1].id),
      "ambiguous migration ledger ids",
    );
    assert.equal(
      row.created_at,
      String(registered[index].when),
      `migration ledger is not the registered timestamp prefix at ${index}`,
    );
    assert.equal(
      row.hash,
      registered[index].hash,
      `migration ledger SQL hash mismatch at ${index}; unknown history refused`,
    );
  }
  if (!rows.length) {
    const objects = await client`
      WITH objects AS (
        SELECT 'pg_class'::regclass::oid AS catalog,c.oid,n.nspname,c.relname AS name
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p','v','m','f','S','c')
        UNION ALL
        SELECT 'pg_proc'::regclass::oid,p.oid,n.nspname,p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        UNION ALL
        SELECT 'pg_type'::regclass::oid,t.oid,n.nspname,t.typname FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE t.typelem=0 AND t.typrelid=0
      )
      SELECT o.nspname,o.name FROM objects o
      WHERE o.nspname !~ '^pg_' AND o.nspname <> 'information_schema'
        AND (${options.applicationSchemas === undefined} OR o.nspname=ANY(${options.applicationSchemas ?? []}::text[]))
        AND NOT (o.catalog='pg_class'::regclass::oid AND (
          o.oid=${relation[0]?.oid ?? "0"}::oid OR EXISTS (
            SELECT 1 FROM pg_depend d WHERE d.classid=o.catalog AND d.objid=o.oid
              AND d.refclassid='pg_class'::regclass AND d.refobjid=${relation[0]?.oid ?? "0"}::oid AND d.deptype IN ('a','i')
          )
        ))
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid=o.catalog AND d.objid=o.oid AND d.deptype='e')
      LIMIT 1`;
    assert.equal(
      objects.length,
      0,
      "missing or empty migration ledger on a nonempty database; unknown history refused",
    );
  }
  return { applied: rows.length, pending: registered.length - rows.length };
}

/** Serialize cooperating wrappers across source versions; direct administrative SQL is outside this lock. */
export async function runRegisteredMigrations(
  client: Sql,
  registered: RegisteredMigration[],
  options: MigrationLedgerOptions,
  run: (receipt: { applied: number; pending: number }) => Promise<void>,
): Promise<{ applied: number; pending: number }> {
  const session = await client.reserve();
  const ledger = JSON.stringify([
    options.migrationsSchema ?? "drizzle",
    options.migrationsTable ?? "__drizzle_migrations",
  ]);
  let locked = false;
  try {
    const [mode] =
      await session`SELECT current_setting('transaction_read_only') AS enabled`;
    assert.equal(
      mode.enabled,
      "on",
      "migration guard session must be read-only",
    );
    // The key deliberately excludes source hashes: old and new checkouts must contend.
    await session`SELECT pg_advisory_lock(hashtextextended('slowlane:registered-migration-ledger:' || current_database() || ':' || ${ledger}, 0))`;
    locked = true;
    const before = await assertMigrationLedgerPrefix(
      session,
      registered,
      options,
    );
    await run(before);
    const after = await assertMigrationLedgerPrefix(
      session,
      registered,
      options,
    );
    assert.equal(
      after.applied,
      registered.length,
      "migrator returned success with registered migrations still pending",
    );
    return after;
  } finally {
    try {
      if (locked) {
        const [result] =
          await session`SELECT pg_advisory_unlock(hashtextextended('slowlane:registered-migration-ledger:' || current_database() || ':' || ${ledger}, 0)) AS released`;
        assert.equal(
          result.released,
          true,
          "migration guard lost its session lock",
        );
      }
    } finally {
      session.release();
    }
  }
}

async function main() {
  assert.equal(
    process.argv.length,
    2,
    "db:migrate does not accept alternate configuration arguments",
  );
  const web = fileURLToPath(new URL("../../../", import.meta.url));
  assert.equal(
    resolve(process.cwd()),
    resolve(web),
    "run db:migrate from the web workspace",
  );
  const { default: config } = await import(join(web, "drizzle.config.ts"));
  assert.equal(config.dialect, "postgresql");
  assert(
    config.dbCredentials &&
      "url" in config.dbCredentials &&
      typeof config.dbCredentials.url === "string",
    "explicit PostgreSQL URL required",
  );
  const folder = resolve(web, config.out ?? "drizzle");
  const registered = readRegisteredMigrations(folder);
  const client = postgres(config.dbCredentials.url, {
    max: 1,
    prepare: false,
    connect_timeout: 5,
    connection: {
      default_transaction_read_only: true,
      statement_timeout: 15000,
    },
  });
  try {
    await runRegisteredMigrations(
      client,
      registered,
      {
        migrationsSchema: config.migrations?.schema,
        migrationsTable: config.migrations?.table,
      },
      async (receipt) => {
        console.info(
          `Migration ledger accepted: ${receipt.applied} registered, ${receipt.pending} pending.`,
        );
        // Keep Drizzle Kit's actual all-pending-migrations transaction, including rollback.
        const child = spawnSync(
          process.execPath,
          [join(web, "node_modules/drizzle-kit/bin.cjs"), "migrate"],
          { cwd: web, stdio: "inherit", env: process.env },
        );
        if (child.error) throw child.error;
        if (child.status !== 0) {
          process.exitCode = child.status ?? 1;
          throw new Error(
            `Drizzle Kit migration failed (${child.signal ?? child.status ?? "unknown status"})`,
          );
        }
      },
    );
    console.info(
      "Migration ledger postflight verified: complete registered prefix applied.",
    );
  } finally {
    await client.end();
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode ||= 1;
  });
}
