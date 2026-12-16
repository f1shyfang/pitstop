/**
 * Propose typed metadata from an explicitly allocated canonical native catalog.
 * Never changes the checkout or SQL history. Output is a new disposable source
 * tree plus a per-object ledger, for native round-trip verification and review.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import postgres from "postgres";
import ts from "typescript";
import {
  assertNativeDatabaseIdentity,
  nativeAllocationForUrl,
} from "@/test/native-database-allocation";

export interface Constraint {
  table_name: string;
  name: string;
  kind: "p" | "u" | "c" | "f";
  columns: string[];
  foreign_table: string | null;
  foreign_schema: string | null;
  foreign_columns: string[];
  delete_action: string;
  update_action: string;
  match_type: string;
  expression: string | null;
  definition: string;
  validated: boolean;
  no_inherit: boolean;
  deferred: boolean;
  initially_deferred: boolean;
  nulls_not_distinct: boolean;
}
export interface NativeIndex {
  table_name: string;
  name: string;
  method: string;
  unique: boolean;
  key_expressions: string[];
  key_options: number[];
  predicate: string | null;
  definition: string;
  key_count: number;
  total_count: number;
  valid: boolean;
  ready: boolean;
  nulls_not_distinct: boolean;
  options: string[] | null;
}
export interface CallbackTable {
  tableName: string;
  variable: string;
  file: string;
  columns: Record<string, string>;
}
interface TableSource extends CallbackTable {
  call: ts.CallExpression;
}
interface Edit {
  start: number;
  end: number;
  replacement: string;
}
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const quote = JSON.stringify;
const action: Record<string, string> = {
  a: "no action",
  r: "restrict",
  c: "cascade",
  n: "set null",
  d: "set default",
};

function schemaModule(file: string, web: string) {
  const local = relative(join(web, "src"), file);
  if (!local.startsWith("..")) return `@/${local.slice(0, -3)}`;
  assert.equal(
    relative(web, file),
    "../../packages/datasets-infrastructure/src/schema.ts",
  );
  return "@repo/datasets-infrastructure/schema";
}

export function applyParitySourceEdits(source: string, edits: Edit[]) {
  const ordered = [...edits].sort((a, b) => b.start - a.start);
  let previousStart = source.length + 1;
  for (const edit of ordered) {
    assert(
      edit.start >= 0 && edit.end <= source.length && edit.start <= edit.end,
    );
    assert(edit.end <= previousStart, "overlapping schema source edits");
    source =
      source.slice(0, edit.start) + edit.replacement + source.slice(edit.end);
    previousStart = edit.start;
  }
  return source;
}

export function nativeParityCallback(
  table: CallbackTable,
  constraints: Constraint[],
  indexes: NativeIndex[],
  tables: ReadonlyMap<string, CallbackTable>,
  requiredImports: Map<string, string>,
  web: string,
) {
  const local = (column: string) => {
    const property = table.columns[column];
    assert(property, `missing typed column ${table.tableName}.${column}`);
    return `t.${property}`;
  };
  const entries = constraints.map((constraint) => {
    assert(constraint.validated, `unvalidated constraint ${constraint.name}`);
    const columns = constraint.columns.map(local).join(", ");
    switch (constraint.kind) {
      case "p":
        return `parityPrimaryKey({name: ${quote(constraint.name)}, columns: [${columns}]})`;
      case "u":
        return `parityUnique(${quote(constraint.name)}).on(${columns})${constraint.nulls_not_distinct ? ".nullsNotDistinct()" : ""}`;
      case "c":
        assert(
          !constraint.no_inherit,
          `unsupported NO INHERIT check ${constraint.name}`,
        );
        assert(constraint.expression);
        return `parityCheck(${quote(constraint.name)}, paritySql.raw(${quote(constraint.expression)}))`;
      case "f": {
        assert.equal(constraint.match_type, "s", "unsupported FK match mode");
        assert.equal(constraint.foreign_schema, "public");
        const target = tables.get(String(constraint.foreign_table));
        assert(target, `missing typed target ${constraint.foreign_table}`);
        if (target.file !== table.file)
          requiredImports.set(target.variable, schemaModule(target.file, web));
        const foreign = constraint.foreign_columns.map((column) => {
          const property = target.columns[column];
          assert(
            property,
            `missing foreign column ${target.tableName}.${column}`,
          );
          return `${target.variable}.${property}`;
        });
        assert(
          action[constraint.delete_action] && action[constraint.update_action],
        );
        return `parityForeignKey({name: ${quote(constraint.name)}, columns: [${columns}], foreignColumns: [${foreign.join(", ")}]}).onDelete(${quote(action[constraint.delete_action])}).onUpdate(${quote(action[constraint.update_action])})`;
      }
      default:
        throw new Error(`unhandled constraint ${constraint.kind}`);
    }
  });
  for (const index of indexes) {
    assert(index.valid && index.ready, `invalid index ${index.name}`);
    assert.equal(
      index.key_count,
      index.total_count,
      `unsupported INCLUDE index ${index.name}`,
    );
    assert(
      !index.nulls_not_distinct,
      `unsupported NULLS NOT DISTINCT standalone index ${index.name}`,
    );
    assert(!index.options?.length, `unsupported storage options ${index.name}`);
    const keys = index.key_expressions.map((expression, position) => {
      const flags = index.key_options[position];
      assert(
        flags !== undefined && (flags & ~3) === 0,
        "unhandled index flags",
      );
      const descending = Boolean(flags & 1);
      const nullsFirst = Boolean(flags & 2);
      const suffix = `${descending ? " DESC" : ""}${nullsFirst !== descending ? ` NULLS ${nullsFirst ? "FIRST" : "LAST"}` : ""}`;
      return `paritySql.raw(${quote(expression + suffix)})`;
    });
    entries.push(
      `${index.unique ? "parityUniqueIndex" : "parityIndex"}(${quote(index.name)}).using(${quote(index.method)}, ${keys.join(", ")})${index.predicate ? `.where(paritySql.raw(${quote(index.predicate)}))` : ""}`,
    );
  }
  return `(t): ParityExtraConfig[] => [\n${entries.map((entry) => `    ${entry},`).join("\n")}\n  ]`;
}

export async function readNativeCallbackMetadata(
  client: ReturnType<typeof postgres>,
  namespace = "public",
) {
  const constraints = await client<Constraint[]>`
      SELECT c.relname AS table_name,k.conname AS name,k.contype AS kind,
        ARRAY(SELECT a.attname FROM unnest(k.conkey) WITH ORDINALITY AS x(attnum,n)
          JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=x.attnum ORDER BY x.n) AS columns,
        f.relname AS foreign_table,CASE WHEN n.nspname=${namespace} THEN 'public' ELSE n.nspname END AS foreign_schema,
        ARRAY(SELECT a.attname FROM unnest(k.confkey) WITH ORDINALITY AS x(attnum,n)
          JOIN pg_attribute a ON a.attrelid=k.confrelid AND a.attnum=x.attnum ORDER BY x.n) AS foreign_columns,
        k.confdeltype AS delete_action,k.confupdtype AS update_action,k.confmatchtype AS match_type,
        pg_get_expr(k.conbin,k.conrelid,true) AS expression,pg_get_constraintdef(k.oid,true) AS definition,
        k.convalidated AS validated,k.connoinherit AS no_inherit,k.condeferrable AS deferred,
        k.condeferred AS initially_deferred,COALESCE(i.indnullsnotdistinct,false) AS nulls_not_distinct
      FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
      LEFT JOIN pg_class f ON f.oid=k.confrelid LEFT JOIN pg_namespace n ON n.oid=f.relnamespace
      LEFT JOIN pg_index i ON i.indexrelid=k.conindid
      WHERE k.connamespace=${namespace}::regnamespace AND k.contype IN ('p','u','c','f')
      ORDER BY c.relname,k.conname`;
  const indexes = await client<NativeIndex[]>`
      SELECT t.relname AS table_name,c.relname AS name,am.amname AS method,i.indisunique AS unique,
        ARRAY(SELECT pg_get_indexdef(i.indexrelid,n,true) FROM generate_series(1,i.indnkeyatts) n ORDER BY n) AS key_expressions,
        ARRAY(SELECT flag::int FROM unnest(i.indoption) flag) AS key_options,pg_get_expr(i.indpred,i.indrelid,true) AS predicate,
        pg_get_indexdef(i.indexrelid) AS definition,i.indnkeyatts AS key_count,i.indnatts AS total_count,
        i.indisvalid AS valid,i.indisready AS ready,i.indnullsnotdistinct AS nulls_not_distinct,c.reloptions AS options
      FROM pg_index i JOIN pg_class t ON t.oid=i.indrelid JOIN pg_class c ON c.oid=i.indexrelid
      JOIN pg_am am ON am.oid=c.relam WHERE t.relnamespace=${namespace}::regnamespace
        AND NOT EXISTS(SELECT 1 FROM pg_constraint k WHERE k.conindid=i.indexrelid AND k.contype IN ('p','u','x'))
      ORDER BY t.relname,c.relname`;
  return { constraints, indexes };
}

export async function proposeNativeParitySchemas(
  output: string,
  reportPath: string,
) {
  const web = fileURLToPath(new URL("../../../", import.meta.url));
  const root = resolve(web, "../..");
  assert.equal(
    dirname(resolve(output)),
    "/tmp",
    "proposal output must be a new direct child of disposable /tmp",
  );
  assert(
    !existsSync(output),
    "proposal output must be new; never overwrite a checkout",
  );
  const url = process.env.SCHEMA_PARITY_CANONICAL_DATABASE_URL;
  assert(url, "explicit canonical database URL required");
  const allocation = nativeAllocationForUrl(url);
  assert(allocation, "explicit allocation manifest required");
  const client = postgres(url, {
    max: 1,
    prepare: false,
    connect_timeout: 5,
    connection: {
      default_transaction_read_only: true,
      search_path: "public",
      statement_timeout: 15000,
    },
  });
  try {
    const [identity] = await client`
      SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,
             current_database() AS database,current_user AS role,host(inet_server_addr()) AS address,
             inet_server_port() AS port,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`;
    assertNativeDatabaseIdentity(allocation, identity as typeof allocation);
    const { constraints, indexes } = await readNativeCallbackMetadata(client);
    const typed = new Map<string, Record<string, string>>();
    const { default: config } = await import("../../../drizzle.config");
    assert(Array.isArray(config.schema));
    for (const path of config.schema) {
      for (const value of Object.values(
        await import(pathToFileURL(resolve(web, path)).href),
      )) {
        if (!is(value, PgTable)) continue;
        const columns = Object.fromEntries(
          Object.entries(getTableColumns(value)).map(([property, column]) => [
            column.name,
            property,
          ]),
        );
        assert.equal(
          Object.keys(columns).length,
          Object.keys(getTableColumns(value)).length,
          "duplicate typed SQL column name",
        );
        typed.set(getTableName(value), columns);
      }
    }
    const sources = new Map<string, { text: string; parsed: ts.SourceFile }>();
    const tables = new Map<string, TableSource>();
    const candidates = [
      ...globSync(["src/**/schema.ts", "src/**/*-schema.ts"], { cwd: web }).map(
        (path) => resolve(web, path),
      ),
      resolve(root, "packages/datasets-infrastructure/src/schema.ts"),
    ];
    for (const file of candidates) {
      const text = readFileSync(file, "utf8");
      const parsed = ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS,
      );
      sources.set(file, { text, parsed });
      const visit = (node: ts.Node) => {
        if (
          ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          node.initializer &&
          ts.isCallExpression(node.initializer)
        ) {
          const call = node.initializer;
          if (
            ts.isIdentifier(call.expression) &&
            call.expression.text === "pgTable" &&
            call.arguments[0] &&
            ts.isStringLiteral(call.arguments[0])
          ) {
            const tableName = call.arguments[0].text;
            const columns = typed.get(tableName);
            assert(
              columns,
              `pgTable declaration not in configured union: ${tableName}`,
            );
            assert(
              !tables.has(tableName),
              `duplicate source table ${tableName}`,
            );
            tables.set(tableName, {
              tableName,
              variable: node.name.text,
              file,
              call,
              columns,
            });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(parsed);
    }
    assert.equal(tables.size, typed.size, "unmapped typed tables");
    const inputReport = JSON.parse(readFileSync(reportPath, "utf8"));
    const changed = new Set<string>(
      inputReport.differences
        .filter((difference: { category: string }) =>
          ["constraints", "indexes"].includes(difference.category),
        )
        .map(
          (difference: {
            canonical: { table_name: string } | null;
            model: { table_name: string } | null;
          }) => (difference.canonical ?? difference.model)?.table_name,
        ),
    );
    const changedFiles = new Set(
      [...changed].map((table) => {
        const source = tables.get(table);
        assert(source, `unknown changed table ${table}`);
        return source.file;
      }),
    );
    mkdirSync(output);
    for (const path of [
      "apps/web/src",
      "apps/web/drizzle",
      "apps/web/scripts",
      "packages",
    ])
      cpSync(join(root, path), join(output, path), {
        recursive: true,
        filter: (source) => !source.split("/").includes("node_modules"),
      });
    for (const path of [
      "apps/web/drizzle.config.ts",
      "apps/web/tsconfig.json",
      "apps/web/vitest.config.ts",
      "apps/web/package.json",
      "pnpm-lock.yaml",
      "package.json",
      "pnpm-workspace.yaml",
      "biome.json",
    ])
      cpSync(join(root, path), join(output, path));
    symlinkSync(
      join(root, "node_modules"),
      join(output, "node_modules"),
      "dir",
    );
    symlinkSync(
      join(web, "node_modules"),
      join(output, "apps/web/node_modules"),
      "dir",
    );
    for (const packageFile of globSync("packages/*/package.json", {
      cwd: root,
    })) {
      const packageDirectory = dirname(packageFile);
      if (existsSync(join(root, packageDirectory, "node_modules")))
        symlinkSync(
          join(root, packageDirectory, "node_modules"),
          join(output, packageDirectory, "node_modules"),
          "dir",
        );
    }
    const ledger: unknown[] = [];
    for (const file of changedFiles) {
      const source = sources.get(file);
      assert(source);
      const entries = [...tables.values()].filter(
        (table) => table.file === file,
      );
      const edits: Edit[] = [];
      const callbackRanges: Array<{ start: number; end: number }> = [];
      const imports = new Map<string, string>();
      const tableLedger: unknown[] = [];
      for (const table of entries) {
        const columnCorrections: unknown[] = [];
        // Root audited this historical model-only field: revisions never had
        // this SQL column or a runtime caller. The adjustments column is a
        // different, legitimate column and is deliberately preserved.
        if (table.tableName === "performance_conversion_revisions") {
          const columnObject = table.call.arguments[1];
          assert(ts.isObjectLiteralExpression(columnObject));
          const phantom = columnObject.properties.find(
            (property) =>
              ts.isPropertyAssignment(property) &&
              ts.isIdentifier(property.name) &&
              property.name.text === "conversionSourceEventId",
          );
          if (phantom) {
            const start = phantom.getFullStart();
            const end =
              phantom.end + (source.text[phantom.end] === "," ? 1 : 0);
            edits.push({ start, end, replacement: "" });
            columnCorrections.push({
              column: "conversion_source_event_id",
              property: "conversionSourceEventId",
              original: source.text.slice(start, end),
              disposition:
                "Remove historical typed-only revisions field; canonical SQL and root caller audit confirm it is absent and unused. Preserve the separate adjustments field.",
            });
          }
        }
        const nativeConstraints = constraints.filter(
          (entry) => entry.table_name === table.tableName,
        );
        const nativeIndexes = indexes.filter(
          (entry) => entry.table_name === table.tableName,
        );
        const replacement = nativeParityCallback(
          table,
          nativeConstraints,
          nativeIndexes,
          tables,
          imports,
          web,
        );
        const old = table.call.arguments[2];
        if (old) {
          callbackRanges.push({
            start: old.getStart(source.parsed),
            end: old.end,
          });
          edits.push({
            start: old.getStart(source.parsed),
            end: old.end,
            replacement,
          });
        } else {
          assert.equal(table.call.arguments.length, 2);
          const last = table.call.arguments[1];
          edits.push({
            start: last.end,
            end: last.end,
            replacement: `,\n  ${replacement}`,
          });
        }
        tableLedger.push({
          table: table.tableName,
          variable: table.variable,
          columns: table.columns,
          columnCorrections,
          constraints: nativeConstraints,
          indexes: nativeIndexes,
          previousCallback: old?.getText(source.parsed) ?? null,
          proposedCallback: replacement,
        });
      }
      const removedInline: unknown[] = [];
      const retiredCyclicHolders: unknown[] = [];
      // Earlier callbacks used mutable arrays to break inference cycles. The
      // explicit callback return type makes them unnecessary. Retire only empty
      // AnyPgColumn holders whose remaining uses are top-level .push statements.
      for (const statement of source.parsed.statements) {
        if (
          !ts.isVariableStatement(statement) ||
          statement.declarationList.declarations.length !== 1
        )
          continue;
        const declaration = statement.declarationList.declarations[0];
        if (
          !ts.isIdentifier(declaration.name) ||
          !declaration.initializer ||
          !ts.isArrayLiteralExpression(declaration.initializer) ||
          declaration.initializer.elements.length ||
          declaration.type?.getText(source.parsed) !== "AnyPgColumn[]"
        )
          continue;
        const name = declaration.name.text;
        const pushes: ts.ExpressionStatement[] = [];
        let otherUse = false;
        const inspect = (node: ts.Node) => {
          if (
            callbackRanges.some(
              (range) =>
                node.getStart(source.parsed) >= range.start &&
                node.end <= range.end,
            )
          )
            return;
          if (
            ts.isIdentifier(node) &&
            node.text === name &&
            node !== declaration.name
          ) {
            const access = node.parent;
            const call = access.parent;
            const expression = call.parent;
            if (
              ts.isPropertyAccessExpression(access) &&
              access.expression === node &&
              access.name.text === "push" &&
              ts.isCallExpression(call) &&
              ts.isExpressionStatement(expression) &&
              expression.parent === source.parsed
            )
              pushes.push(expression);
            else otherUse = true;
          }
          ts.forEachChild(node, inspect);
        };
        inspect(source.parsed);
        if (!otherUse) {
          for (const node of [statement, ...pushes])
            edits.push({
              start: node.getStart(source.parsed),
              end: node.end,
              replacement: "",
            });
          retiredCyclicHolders.push({
            name,
            declaration: statement.getText(source.parsed),
            pushes: pushes.map((push) => push.getText(source.parsed)),
          });
        }
      }
      const visit = (node: ts.Node) => {
        if (
          callbackRanges.some(
            (range) =>
              node.getStart(source.parsed) >= range.start &&
              node.end <= range.end,
          )
        )
          return;
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression)
        ) {
          const method = node.expression.name.text;
          if (["primaryKey", "references", "unique"].includes(method)) {
            const start = node.expression.expression.end;
            const replacement = method === "primaryKey" ? ".notNull()" : "";
            edits.push({ start, end: node.end, replacement });
            removedInline.push({
              method,
              original: source.text.slice(start, node.end),
              replacement,
            });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source.parsed);
      const identifiers = new Set<string>();
      const findIdentifiers = (node: ts.Node) => {
        if (ts.isIdentifier(node)) identifiers.add(node.text);
        ts.forEachChild(node, findIdentifiers);
      };
      findIdentifiers(source.parsed);
      let additional =
        'import { sql as paritySql } from "drizzle-orm";\nimport { check as parityCheck, foreignKey as parityForeignKey, index as parityIndex, primaryKey as parityPrimaryKey, unique as parityUnique, uniqueIndex as parityUniqueIndex, type PgTableExtraConfigValue as ParityExtraConfig } from "drizzle-orm/pg-core";\n';
      for (const [variable, module] of imports)
        if (!identifiers.has(variable))
          additional += `import { ${variable} } from ${quote(module)};\n`;
      const proposal = additional + applyParitySourceEdits(source.text, edits);
      const destination = join(output, relative(root, file));
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, proposal);
      ledger.push({
        file: relative(root, file),
        beforeSha256: hash(source.text),
        proposalSha256: hash(proposal),
        removedInline,
        retiredCyclicHolders,
        requiredImports: Object.fromEntries(imports),
        tables: tableLedger,
      });
    }
    const formatting = changedFiles.size
      ? execFileSync(
          join(root, "node_modules/.bin/biome"),
          [
            "check",
            "--write",
            "--unsafe",
            ...[...changedFiles].map((file) =>
              join(output, relative(root, file)),
            ),
          ],
          { cwd: output, encoding: "utf8" },
        )
      : "No metadata callback changes required.";
    for (const item of ledger as Array<{
      file: string;
      formattedProposalSha256?: string;
    }>)
      item.formattedProposalSha256 = hash(
        readFileSync(join(output, item.file), "utf8"),
      );
    writeFileSync(
      join(output, "parity-proposal-ledger.json"),
      JSON.stringify(
        {
          allocation,
          inputReport: reportPath,
          inputReportSha256: hash(readFileSync(reportPath, "utf8")),
          formatting,
          files: ledger,
          unsupported: inputReport.canonical.unsupported,
        },
        null,
        2,
      ),
    );
    console.info(
      JSON.stringify({
        output,
        files: changedFiles.size,
        tables: [...tables.values()].filter((table) =>
          changedFiles.has(table.file),
        ).length,
        canonicalConstraints: constraints.length,
        canonicalIndexes: indexes.length,
      }),
    );
  } finally {
    await client.end();
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const output = process.env.SCHEMA_PARITY_PROPOSAL_DIRECTORY;
  const report = process.env.SCHEMA_PARITY_INPUT_REPORT;
  assert(
    output && report,
    "explicit scratch output and native comparison report required",
  );
  await proposeNativeParitySchemas(output, report);
}
