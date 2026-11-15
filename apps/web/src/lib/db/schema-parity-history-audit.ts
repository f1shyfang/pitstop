/** Replay immutable registered prefixes and independently test their stored metadata. */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import {
  assertNativeDatabaseIdentity,
  nativeAllocationForUrl,
} from "@/test/native-database-allocation";
import {
  compareParityCatalogs,
  isPhysicalColumnOrderDifference,
  readParityCatalog,
  reparseParityExpressions,
} from "./schema-parity-probe";

import {
  copyParityRoutinePrerequisites,
  verifyParityRoutinePrerequisites,
} from "./schema-parity-routine-prerequisites";

const hash = (source: string) =>
  createHash("sha256").update(source).digest("hex");
const project = (source: string, namespace: string) =>
  source
    .replace(/^CREATE EXTENSION IF NOT EXISTS (?:vector|pgcrypto);\s*/gimu, "")
    .replaceAll('"public".', `"${namespace}".`)
    .replaceAll("public.", `"${namespace}".`);

export interface HistoricalPrefixContext {
  client: ReturnType<typeof postgres>;
  namespace: string;
  index: number;
  tag: string;
  sourceSha256: string;
  originalSnapshotText: string;
}

export async function auditRegisteredSnapshotHistory(
  output: string,
  reconstruct?: (
    prefix: HistoricalPrefixContext,
  ) => Promise<string | undefined>,
) {
  const modelUrl = process.env.SCHEMA_PARITY_MODEL_DATABASE_URL;
  const canonicalUrl = process.env.SCHEMA_PARITY_CANONICAL_DATABASE_URL;
  assert(
    modelUrl && canonicalUrl,
    "separate explicitly allocated model/canonical URLs required",
  );
  const allocation = nativeAllocationForUrl(modelUrl);
  const canonicalAllocation = nativeAllocationForUrl(canonicalUrl);
  assert(
    allocation &&
      canonicalAllocation &&
      allocation.database !== canonicalAllocation.database,
    "history replay requires the separately owned writable model database",
  );
  const web = fileURLToPath(new URL("../../../", import.meta.url));
  const journalText = readFileSync(
    join(web, "drizzle/meta/_journal.json"),
    "utf8",
  );
  const journal = JSON.parse(journalText) as {
    entries: Array<{ idx: number; tag: string; when: number }>;
  };
  const frozen = journal.entries.map((entry, index) => {
    assert.equal(entry.idx, index);
    const source = readFileSync(join(web, `drizzle/${entry.tag}.sql`), "utf8");
    const snapshotText = readFileSync(
      join(web, `drizzle/meta/${String(index).padStart(4, "0")}_snapshot.json`),
      "utf8",
    );
    return {
      ...entry,
      source,
      snapshotText,
      sourceSha256: hash(source),
      snapshotSha256: hash(snapshotText),
    };
  });
  assert(
    resolve(output).startsWith("/tmp/"),
    "audit evidence must be scratch output",
  );
  mkdirSync(output, { recursive: false });
  const folder = mkdtempSync(join(tmpdir(), "slowlane-prefix-replay-"));
  mkdirSync(join(folder, "meta"));
  const namespace = `parity_prefix_${randomUUID().replaceAll("-", "")}`;
  const ledger = `parity_audit_ledger_${randomUUID().replaceAll("-", "")}`;
  const canonical = postgres(modelUrl, {
    max: 1,
    prepare: false,
    connect_timeout: 5,
    onnotice: () => {},
    connection: {
      search_path: `${namespace},public`,
      statement_timeout: 15000,
      lock_timeout: 3000,
    },
  });
  const results: Array<Record<string, unknown>> = [];
  let created = false;
  try {
    const [identity] = await canonical`
      SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,
             current_database() AS database,current_user AS role,host(inet_server_addr()) AS address,
             inet_server_port() AS port,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`;
    assertNativeDatabaseIdentity(allocation, identity as typeof allocation);
    const extensions =
      await canonical`SELECT e.extname,n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname IN ('vector','pgcrypto') ORDER BY e.extname`;
    assert.deepEqual(
      extensions.map((row) => ({ extname: row.extname, nspname: row.nspname })),
      [
        { extname: "pgcrypto", nspname: "public" },
        { extname: "vector", nspname: "public" },
      ],
    );
    for (const entry of frozen)
      writeFileSync(
        join(folder, `${entry.tag}.sql`),
        project(entry.source, namespace),
      );
    await canonical.unsafe(`CREATE SCHEMA "${namespace}"`);
    created = true;
    for (const entry of frozen) {
      writeFileSync(
        join(folder, "meta/_journal.json"),
        JSON.stringify({
          ...JSON.parse(journalText),
          entries: journal.entries.slice(0, entry.idx + 1),
        }),
      );
      await migrate(drizzle(canonical), {
        migrationsFolder: folder,
        migrationsSchema: ledger,
      });
      const applied = await canonical.unsafe(
        `SELECT hash,created_at::text AS created_at FROM "${ledger}".__drizzle_migrations ORDER BY id`,
      );
      assert.deepEqual(
        applied.map((row) => ({ hash: row.hash, created_at: row.created_at })),
        frozen.slice(0, entry.idx + 1).map((item) => ({
          hash: hash(project(item.source, namespace)),
          created_at: String(item.when),
        })),
      );
      const prefix = String(entry.idx).padStart(4, "0");
      const snapshotText =
        (await reconstruct?.({
          client: canonical,
          namespace,
          index: entry.idx,
          tag: entry.tag,
          sourceSha256: entry.sourceSha256,
          originalSnapshotText: entry.snapshotText,
        })) ?? entry.snapshotText;
      const snapshot = JSON.parse(snapshotText) as Parameters<
        typeof generateMigration
      >[1];
      const modelNamespace = `parity_model_${randomUUID().replaceAll("-", "")}`;
      const model = postgres(modelUrl, {
        max: 1,
        prepare: false,
        connect_timeout: 5,
        onnotice: () => {},
        connection: {
          search_path: `${modelNamespace},public`,
          statement_timeout: 15000,
          lock_timeout: 3000,
        },
      });
      let modelCreated = false;
      try {
        const statements = await generateMigration(
          generateDrizzleJson({}),
          snapshot,
        );
        assert(
          !statements.some((statement) => /CREATE SCHEMA/iu.test(statement)),
          "unexpected namespace declaration in historical metadata",
        );
        writeFileSync(
          join(output, `${prefix}-stored-snapshot.json`),
          snapshotText,
        );
        writeFileSync(
          join(output, `${prefix}-metadata-model.sql`),
          statements.join("\n--> statement-breakpoint\n"),
        );
        await model.unsafe(`CREATE SCHEMA "${modelNamespace}"`);
        modelCreated = true;
        const prerequisites = await copyParityRoutinePrerequisites(
          canonical,
          namespace,
          model,
          modelNamespace,
        );
        const ordered = [
          ...statements.filter(
            (statement) =>
              !/^(?:ALTER TABLE|CREATE (?:UNIQUE )?INDEX)/u.test(statement),
          ),
          ...statements.filter((statement) =>
            /^CREATE (?:UNIQUE )?INDEX/u.test(statement),
          ),
          ...statements.filter((statement) => /^ALTER TABLE/u.test(statement)),
        ];
        assert.equal(ordered.length, statements.length);
        const failures: Array<{
          statement: string;
          code: unknown;
          message: string;
        }> = [];
        await model.begin(async (transaction) => {
          for (const statement of ordered) {
            try {
              await transaction.savepoint((savepoint) =>
                savepoint.unsafe(project(statement, modelNamespace)),
              );
            } catch (error) {
              failures.push({
                statement,
                code:
                  error && typeof error === "object" && "code" in error
                    ? error.code
                    : null,
                message: error instanceof Error ? error.message : String(error),
              });
            }
          }
        });
        const expected = await readParityCatalog(canonical, namespace);
        const actual = await readParityCatalog(model, modelNamespace);
        const rawDifferences = compareParityCatalogs(
          expected.catalog,
          actual.catalog,
        );
        const foundation = rawDifferences.filter(
          (difference) =>
            !["constraints", "indexes"].includes(difference.category) &&
            !isPhysicalColumnOrderDifference(difference),
        );
        if (!failures.length && !foundation.length)
          await verifyParityRoutinePrerequisites(
            canonical,
            namespace,
            model,
            modelNamespace,
          );
        const reparsed =
          !failures.length && !foundation.length
            ? await reparseParityExpressions(
                model,
                modelNamespace,
                expected.catalog,
                actual.catalog,
              )
            : {
                canonical: expected.catalog,
                model: actual.catalog,
                receipts: [],
              };
        const differences = compareParityCatalogs(
          reparsed.canonical,
          reparsed.model,
        );
        const semantic = differences.filter(
          (difference) => !isPhysicalColumnOrderDifference(difference),
        );
        const result = {
          index: entry.idx,
          tag: entry.tag,
          status: failures.length
            ? "stored-metadata-invalid-DDL"
            : semantic.length
              ? "stored-metadata-drift"
              : "representable-prefix-parity",
          sourceSha256: entry.sourceSha256,
          projectedSqlSha256: hash(project(entry.source, namespace)),
          snapshotSha256: hash(snapshotText),
          originalSnapshotSha256: entry.snapshotSha256,
          applied,
          failures,
          rawDifferences,
          semanticDifferences: semantic,
          nativeParserReceipts: reparsed.receipts,
          prerequisiteRoutines: prerequisites,
          physicalColumnOrder: differences.filter(
            isPhysicalColumnOrderDifference,
          ),
          canonical: expected,
          model: actual,
        };
        writeFileSync(
          join(output, `${prefix}-catalog-report.json`),
          JSON.stringify(result, null, 2),
        );
        const summary = {
          index: entry.idx,
          tag: entry.tag,
          status: result.status,
          nativeTables: expected.catalog.relations.length,
          storedModelTables: actual.catalog.relations.length,
          failedStatements: failures.length,
          semanticDifferences: semantic.length,
          report: `${prefix}-catalog-report.json`,
          sourceSha256: entry.sourceSha256,
          snapshotSha256: hash(snapshotText),
          originalSnapshotSha256: entry.snapshotSha256,
        };
        results.push(summary);
        writeFileSync(
          join(output, "prefix-summary.json"),
          JSON.stringify(
            {
              allocation,
              journalSha256: hash(journalText),
              projection:
                "Required vector/pgcrypto extensions verified in public; immutable SQL replayed by actual migrator under an owned namespace with explicit public-schema projection and separate owned migration ledger. Historical metadata model materialized index-first; raw generated DDL retained. SQL-only semantics remain separately inventoried.",
              prefixes: results,
            },
            null,
            2,
          ),
        );
        console.info(JSON.stringify(summary));
      } finally {
        try {
          if (modelCreated)
            await model.unsafe(`DROP SCHEMA "${modelNamespace}" CASCADE`);
        } finally {
          await model.end();
        }
      }
    }
  } finally {
    try {
      if (created) {
        await canonical.unsafe(`DROP SCHEMA "${namespace}" CASCADE`);
        await canonical.unsafe(`DROP SCHEMA IF EXISTS "${ledger}" CASCADE`);
      }
    } finally {
      await canonical.end();
      rmSync(folder, { recursive: true, force: true });
    }
  }
  return results;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const output = process.env.SCHEMA_PARITY_HISTORY_EVIDENCE_DIRECTORY;
  assert(output, "explicit history evidence directory required");
  await auditRegisteredSnapshotHistory(output);
}
