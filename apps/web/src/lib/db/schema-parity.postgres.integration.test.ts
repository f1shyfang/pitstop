import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import {
  assertNativeDatabaseIdentity,
  nativeAllocationForUrl,
} from "@/test/native-database-allocation";
import {
  assertSchemaInputsUnchanged,
  captureSchemaInputManifest,
} from "./schema-parity-inputs";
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

const canonicalUrl = process.env.SCHEMA_PARITY_CANONICAL_DATABASE_URL;
function sourceGit(command: string[], cwd: string) {
  try {
    return execFileSync("git", command, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}
const modelUrl = process.env.SCHEMA_PARITY_MODEL_DATABASE_URL;
if (
  process.env.SCHEMA_PARITY_NATIVE_REQUIRED === "true" &&
  (!canonicalUrl || !modelUrl)
)
  throw new Error("explicit canonical and model parity database URLs required");

describe.skipIf(!canonicalUrl || !modelUrl)(
  "whole canonical/Drizzle native catalog parity",
  () => {
    it("generates the actual schema union in scratch space and reports every representable catalog difference", async () => {
      assert(canonicalUrl && modelUrl && canonicalUrl !== modelUrl);
      const canonicalAllocation = nativeAllocationForUrl(canonicalUrl);
      const modelAllocation = nativeAllocationForUrl(modelUrl);
      assert(
        canonicalAllocation && modelAllocation,
        "explicit allocation manifest required",
      );
      for (const field of [
        "directory",
        "version",
        "role",
        "address",
        "port",
      ] as const)
        assert.equal(
          canonicalAllocation[field],
          modelAllocation[field],
          "expression comparison requires the same verified server and role",
        );
      const namespace = `parity_model_${randomUUID().replaceAll("-", "")}`;
      const temp = mkdtempSync(join(tmpdir(), "slowlane-schema-parity-"));
      const web = fileURLToPath(new URL("../../../", import.meta.url));
      const inputManifest = captureSchemaInputManifest(web);
      const canonical = postgres(canonicalUrl, {
        max: 1,
        prepare: false,
        connect_timeout: 5,
        connection: {
          default_transaction_read_only: true,
          search_path: "public",
          statement_timeout: 15000,
        },
      });
      const model = postgres(modelUrl, {
        max: 1,
        prepare: false,
        connect_timeout: 5,
        connection: {
          search_path: `${namespace},public`,
          statement_timeout: 15000,
          lock_timeout: 3000,
        },
      });
      let created = false;
      try {
        for (const [client, allocation] of [
          [canonical, canonicalAllocation],
          [model, modelAllocation],
        ] as const) {
          const [identity] = await client`
          SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,
                 current_database() AS database,current_user AS role,host(inet_server_addr()) AS address,
                 inet_server_port() AS port,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`;
          assertNativeDatabaseIdentity(
            allocation,
            identity as typeof allocation,
          );
        }
        const [readOnly] =
          await canonical`SELECT current_setting('transaction_read_only') AS enabled`;
        assert.equal(readOnly.enabled, "on");
        const config = join(temp, "parity.config.ts");
        writeFileSync(
          config,
          [
            'import { resolve } from "node:path";',
            `import config from ${JSON.stringify(join(web, "drizzle.config.ts"))};`,
            `export default {...config, schema: (Array.isArray(config.schema) ? config.schema : [config.schema]).map(p => resolve(${JSON.stringify(web)},p)), out: ${JSON.stringify(join(temp, "generated"))}};`,
          ].join("\n"),
        );
        const generation = execFileSync(
          process.execPath,
          [
            "--require",
            join(web, "scripts/drizzle-bigint-json.cjs"),
            join(web, "node_modules/drizzle-kit/bin.cjs"),
            "generate",
            "--config",
            config,
          ],
          { cwd: web, env: process.env, encoding: "utf8", timeout: 60000 },
        );
        assertSchemaInputsUnchanged(inputManifest, web);
        const generated = join(temp, "generated");
        const generatedJournal = JSON.parse(
          readFileSync(join(generated, "meta/_journal.json"), "utf8"),
        );
        assert.equal(generatedJournal.entries.length, 1);
        const ddl = readFileSync(
          join(generated, `${generatedJournal.entries[0].tag}.sql`),
          "utf8",
        );
        assert(
          !/CREATE SCHEMA/iu.test(ddl),
          "model must not create another namespace",
        );
        const evidence = process.env.SCHEMA_PARITY_EVIDENCE_DIRECTORY;
        if (evidence) {
          mkdirSync(evidence, { recursive: true });
          writeFileSync(join(evidence, "parity-generated.sql"), ddl);
          writeFileSync(
            join(evidence, "parity-generated-snapshot.json"),
            readFileSync(join(generated, "meta/0000_snapshot.json")),
          );
        }
        await model.unsafe(`CREATE SCHEMA "${namespace}"`);
        created = true;
        const prerequisites = await copyParityRoutinePrerequisites(
          canonical,
          "public",
          model,
          namespace,
        );
        const statements = ddl
          .split(/-->\s*statement-breakpoint/gu)
          .map((part) => part.trim())
          .filter(Boolean);
        // Diagnostic materialization only: Kit emits FKs before the UNIQUE INDEX
        // objects they can reference. Preserve raw DDL and the adjustment in the
        // report; the final modeled catalog is unchanged by creating indexes first.
        const reorder = process.env.SCHEMA_PARITY_RAW_GENERATION !== "true";
        const ordered = reorder
          ? [
              ...statements.filter(
                (statement) =>
                  !/^(?:ALTER TABLE|CREATE (?:UNIQUE )?INDEX)/u.test(statement),
              ),
              ...statements.filter((statement) =>
                /^CREATE (?:UNIQUE )?INDEX/u.test(statement),
              ),
              ...statements.filter((statement) =>
                /^ALTER TABLE/u.test(statement),
              ),
            ]
          : statements;
        assert.equal(ordered.length, statements.length);
        // Migration 0035 creates requests first. PostgreSQL 18 assigns colliding
        // truncated NOT NULL constraint names on created_transaction_id in
        // creation order. Reproduce that order without renaming either object
        // or filtering any catalog differences.
        const requests = ordered.findIndex((sql) =>
          sql.startsWith(
            'CREATE TABLE "advertising_campaign_capacity_requests" (',
          ),
        );
        const receipts = ordered.findIndex((sql) =>
          sql.startsWith(
            'CREATE TABLE "advertising_campaign_capacity_receipts" (',
          ),
        );
        const restoreCapacityOrder =
          reorder && receipts >= 0 && requests > receipts;
        if (restoreCapacityOrder) {
          [ordered[requests], ordered[receipts]] = [
            ordered[receipts],
            ordered[requests],
          ];
        }
        assert.deepEqual([...ordered].sort(), [...statements].sort());
        const failedStatements: Array<{
          statement: string;
          code: unknown;
          message: string;
        }> = [];
        await model.begin(async (tx) => {
          for (const statement of ordered) {
            try {
              await tx.savepoint(async (savepoint) => {
                await savepoint.unsafe(
                  statement
                    .replaceAll('"public".', `"${namespace}".`)
                    .replaceAll("public.", `"${namespace}".`),
                );
              });
            } catch (error) {
              if (evidence)
                writeFileSync(
                  join(evidence, "parity-failed-model-statement.sql"),
                  statement,
                );
              failedStatements.push({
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
        const expected = await readParityCatalog(canonical, "public");
        const actual = await readParityCatalog(model, namespace);
        const rawDifferences = compareParityCatalogs(
          expected.catalog,
          actual.catalog,
        );
        const foundationDifferences = rawDifferences.filter(
          (difference) =>
            !["constraints", "indexes"].includes(difference.category) &&
            !isPhysicalColumnOrderDifference(difference),
        );
        const canReparse =
          !failedStatements.length && !foundationDifferences.length;
        if (canReparse)
          await verifyParityRoutinePrerequisites(
            canonical,
            "public",
            model,
            namespace,
          );
        const reparsed = canReparse
          ? await reparseParityExpressions(
              model,
              namespace,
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
        const physicalColumnOrder = differences.filter(
          isPhysicalColumnOrderDifference,
        );
        const semanticDifferences = differences.filter(
          (difference) => !isPhysicalColumnOrderDifference(difference),
        );
        const journal = JSON.parse(
          readFileSync(join(web, "drizzle/meta/_journal.json"), "utf8"),
        );
        const canonicalSql = journal.entries.map(
          (entry: { tag: string; when: number }) => ({
            tag: entry.tag,
            when: entry.when,
            sha256: createHash("sha256")
              .update(readFileSync(join(web, `drizzle/${entry.tag}.sql`)))
              .digest("hex"),
          }),
        );
        const applied = await canonical`
          SELECT hash,created_at::text AS created_at FROM drizzle.__drizzle_migrations ORDER BY id`;
        assert.deepEqual(
          applied.map((row) => ({
            hash: row.hash,
            created_at: row.created_at,
          })),
          canonicalSql.map((entry: { sha256: string; when: number }) => ({
            hash: entry.sha256,
            created_at: String(entry.when),
          })),
          "canonical database ledger differs from the current source journal/SQL",
        );
        const report = {
          status: failedStatements.length
            ? "incomplete-model-catalog"
            : semanticDifferences.length
              ? "drift"
              : "representable-catalog-parity",
          scope:
            "Native PostgreSQL deparser comparison; SQL-only semantics inventoried separately, not accepted by generation.",
          allocations: {
            canonical: canonicalAllocation,
            model: modelAllocation,
          },
          canonicalReadOnly: true,
          source: {
            inputManifest,
            inputManifestVerifiedAfterProof: false,
            head: sourceGit(["rev-parse", "HEAD"], web)?.trim() ?? null,
            trackedDiffSha256:
              sourceGit(["diff", "--binary"], web) === null
                ? null
                : createHash("sha256")
                    .update(sourceGit(["diff", "--binary"], web) ?? "")
                    .digest("hex"),
            lockSha256: createHash("sha256")
              .update(readFileSync(join(web, "../../pnpm-lock.yaml")))
              .digest("hex"),
            node: process.version,
            drizzleKit: JSON.parse(
              readFileSync(
                join(web, "node_modules/drizzle-kit/package.json"),
                "utf8",
              ),
            ).version,
          },
          prerequisiteRoutines: prerequisites,
          generation,
          executionAdjustment: reorder
            ? "Diagnostic only: CREATE INDEX statements precede ALTER TABLE FK statements; raw generator order is retained in parity-generated.sql and is not certified executable."
            : null,
          capacityTableOrderRestored: restoreCapacityOrder,
          canonicalSql,
          applied,
          differences,
          rawDifferences,
          nativeParserReceipts: reparsed.receipts,
          nativeParserPreconditions: {
            identicalVerifiedServerAndRole: true,
            identicalColumnsTypesDefaultsCollationsEnums:
              foundationDifferences.length === 0,
            planningRoutineDefinitionAndVolatilityVerified: canReparse,
          },
          physicalColumnOrder,
          semanticDifferences,
          comparisonPolicy:
            "Physical column ordinal is reported separately. Columns/types/defaults/collations/enums must match before SQL expression comparison. Differing same-name CHECK/index expressions are reparsed by the same native PostgreSQL parser against the same verified empty model tables and exact prerequisite routine. Raw definitions and every parser receipt are retained. Names/kinds/FK actions and missing/extra objects are never normalized away.",
          negativeControls: [] as Array<{
            kind: string;
            table: string;
            object: string;
            detected: boolean;
          }>,
          failedStatements,
          canonical: expected,
          model: actual,
        };
        if (evidence) {
          assertSchemaInputsUnchanged(inputManifest, web);
          writeFileSync(
            join(evidence, "parity-catalog-report.json"),
            JSON.stringify(report, null, 2),
          );
        }
        console.info(
          JSON.stringify({
            failedStatements: failedStatements.length,
            differences: differences.length,
            byCategory: Object.fromEntries(
              Object.keys(expected.catalog).map((category) => [
                category,
                differences.filter((item) => item.category === category).length,
              ]),
            ),
          }),
        );
        expect(expected.catalog.relations.length).toBeGreaterThan(0);
        expect(actual.catalog.relations).toHaveLength(
          expected.catalog.relations.length,
        );
        expect(
          failedStatements.length,
          "model materialization incomplete; inspect failedStatements in the catalog report",
        ).toBe(0);
        expect(
          semanticDifferences.length,
          "inspect the raw catalog report; generator no-op does not establish parity",
        ).toBe(0);
        await model.unsafe(
          `ALTER TABLE "${namespace}".identity_workspaces DROP CONSTRAINT identity_workspaces_version_positive`,
        );
        await model.unsafe(
          `ALTER TABLE "${namespace}".identity_workspaces ADD CONSTRAINT identity_workspaces_version_positive CHECK (version >= 2)`,
        );
        const changedCheck = await readParityCatalog(model, namespace);
        const checkProof = await reparseParityExpressions(
          model,
          namespace,
          expected.catalog,
          changedCheck.catalog,
        );
        const checkDetected = compareParityCatalogs(
          checkProof.canonical,
          checkProof.model,
        ).some(
          (difference) =>
            difference.category === "constraints" &&
            difference.key ===
              '["identity_workspaces","identity_workspaces_version_positive"]',
        );
        expect(
          checkDetected,
          "native parser must retain a changed CHECK bound",
        ).toBe(true);
        report.negativeControls.push({
          kind: "check-bound",
          table: "identity_workspaces",
          object: "identity_workspaces_version_positive",
          detected: checkDetected,
        });
        const index = actual.catalog.indexes.find(
          (row) => row.name === "brand_refresh_jobs_workspace_created_idx",
        );
        assert(
          index &&
            index.constraint_name === null &&
            !String(index.definition).includes(" WHERE "),
        );
        await model.unsafe(
          `DROP INDEX "${namespace}".brand_refresh_jobs_workspace_created_idx`,
        );
        await model.unsafe(
          `${String(index.definition).replaceAll("public.", `"${namespace}".`)} WHERE workspace_id IS NULL`,
        );
        const changedIndex = await readParityCatalog(model, namespace);
        const indexProof = await reparseParityExpressions(
          model,
          namespace,
          expected.catalog,
          changedIndex.catalog,
        );
        const indexDetected = compareParityCatalogs(
          indexProof.canonical,
          indexProof.model,
        ).some(
          (difference) =>
            difference.category === "indexes" &&
            difference.key ===
              '["brand_refresh_jobs","brand_refresh_jobs_workspace_created_idx"]',
        );
        expect(
          indexDetected,
          "native parser must retain a changed index predicate",
        ).toBe(true);
        report.negativeControls.push({
          kind: "index-predicate",
          table: "brand_refresh_jobs",
          object: "brand_refresh_jobs_workspace_created_idx",
          detected: indexDetected,
        });
        assertSchemaInputsUnchanged(inputManifest, web);
        report.source.inputManifestVerifiedAfterProof = true;
        if (evidence)
          writeFileSync(
            join(evidence, "parity-catalog-report.json"),
            JSON.stringify(report, null, 2),
          );
      } finally {
        if (created) await model.unsafe(`DROP SCHEMA "${namespace}" CASCADE`);
        await Promise.all([canonical.end(), model.end()]);
        rmSync(temp, { recursive: true, force: true });
      }
    }, 120000);
  },
);
