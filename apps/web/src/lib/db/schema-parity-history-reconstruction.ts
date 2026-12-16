/** Generate reviewable history metadata from each actual immutable native prefix. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  auditRegisteredSnapshotHistory,
  type HistoricalPrefixContext,
} from "./schema-parity-history-audit";
import { readParityCatalog } from "./schema-parity-probe";
import {
  type CallbackTable,
  nativeParityCallback,
  readNativeCallbackMetadata,
} from "./schema-parity-proposal";

const quote = JSON.stringify;
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
interface Column {
  table_name: string;
  name: string;
  type: string;
  not_null: boolean;
  default_expression: string | null;
  identity: string;
  generated: string;
  collation: string | null;
}
function columnBuilder(type: string, name: string, enums: Set<string>): string {
  if (type.endsWith("[]"))
    return `${columnBuilder(type.slice(0, -2), name, enums)}.array()`;
  if (enums.has(type)) return `native_enum_${type}(${quote(name)})`;
  const varchar = /^character varying\((\d+)\)$/u.exec(type);
  if (varchar) return `varchar(${quote(name)}, {length:${Number(varchar[1])}})`;
  const character = /^character\((\d+)\)$/u.exec(type);
  if (character)
    return `char(${quote(name)}, {length:${Number(character[1])}})`;
  const numeric = /^numeric\((\d+),(\d+)\)$/u.exec(type);
  if (numeric)
    return `numeric(${quote(name)}, {precision:${Number(numeric[1])},scale:${Number(numeric[2])}})`;
  if (type === "bigint") return `bigint(${quote(name)}, {mode:"bigint"})`;
  if (type === "timestamp with time zone")
    return `timestamp(${quote(name)}, {withTimezone:true})`;
  const primitive: Record<string, string> = {
    text: "text",
    uuid: "uuid",
    boolean: "boolean",
    integer: "integer",
    smallint: "smallint",
    jsonb: "jsonb",
    date: "date",
  };
  if (primitive[type]) return `${primitive[type]}(${quote(name)})`;
  assert(
    type === "bytea" || /^vector(?:\(\d+\))?$/u.test(type),
    `unsupported historical column type ${type}`,
  );
  return `rawColumn(${quote(name)}, ${quote(type)})`;
}

async function nativePrefixSource(
  prefix: HistoricalPrefixContext,
  web: string,
) {
  const observed = await readParityCatalog(prefix.client, prefix.namespace);
  const columns = observed.catalog.columns as unknown as Column[];
  const enumRows = observed.catalog.enums as unknown as Array<{
    name: string;
    labels: string[];
  }>;
  const enums = new Set(enumRows.map((row) => row.name));
  const tables = new Map<string, CallbackTable>();
  for (const relation of observed.catalog.relations) {
    assert(
      relation.kind === "r" &&
        relation.persistence === "p" &&
        !relation.row_security &&
        !relation.force_row_security &&
        !relation.options,
      "unhandled historical table property",
    );
    const name = String(relation.name);
    assert(/^[a-z_][a-z0-9_]*$/u.test(name));
    tables.set(name, {
      tableName: name,
      variable: `native_${name}`,
      file: "native-prefix-schema.ts",
      columns: Object.fromEntries(
        columns
          .filter((column) => column.table_name === name)
          .map((column) => {
            assert(/^[a-z_][a-z0-9_]*$/u.test(column.name));
            return [column.name, column.name];
          }),
      ),
    });
  }
  const serials = new Map<string, string>();
  for (const sequence of observed.catalog.sequences) {
    assert(
      sequence.owned_table && sequence.owned_column,
      "standalone historical sequence needs explicit support",
    );
    assert.equal(
      sequence.name,
      `${sequence.owned_table}_${sequence.owned_column}_seq`,
    );
    assert.equal(sequence.start_value, "1");
    assert.equal(sequence.min_value, "1");
    assert.equal(sequence.increment_by, "1");
    assert.equal(sequence.cache_size, "1");
    assert.equal(sequence.cycle, false);
    assert.equal(sequence.data_type, "bigint");
    assert.equal(sequence.max_value, "9223372036854775807");
    serials.set(
      `${sequence.owned_table}.${sequence.owned_column}`,
      String(sequence.name),
    );
  }
  const { constraints, indexes } = await readNativeCallbackMetadata(
    prefix.client,
    prefix.namespace,
  );
  const declarations = [...tables.values()].map((table) => {
    const fields = columns
      .filter((column) => column.table_name === table.tableName)
      .map((column) => {
        assert.equal(
          column.identity,
          "",
          "historical identity column needs explicit support",
        );
        assert.equal(
          column.generated,
          "",
          "historical generated column needs explicit support",
        );
        assert(
          column.collation === null ||
            column.collation === "pg_catalog.default",
          "historical custom collation needs explicit support",
        );
        const sequence = serials.get(`${column.table_name}.${column.name}`);
        let builder = columnBuilder(column.type, column.name, enums);
        if (sequence) {
          assert.equal(column.type, "bigint");
          assert(
            column.not_null && column.default_expression?.includes(sequence),
          );
          builder = `bigserial(${quote(column.name)}, {mode:"bigint"})`;
        }
        if (column.not_null) builder += ".notNull()";
        if (column.default_expression !== null && !sequence)
          builder += `.default(paritySql.raw(${quote(column.default_expression)}))`;
        return `${quote(column.name)}: ${builder}`;
      });
    return `export const ${table.variable} = pgTable(${quote(table.tableName)}, {\n${fields.join(",\n")}\n}, ${nativeParityCallback(
      table,
      constraints.filter(
        (constraint) => constraint.table_name === table.tableName,
      ),
      indexes.filter((index) => index.table_name === table.tableName),
      tables,
      new Map(),
      web,
    )});`;
  });
  return {
    source: [
      'import {sql as paritySql} from "drizzle-orm";',
      'import {pgTable,pgEnum,customType,bigint,bigserial,boolean,char,date,integer,jsonb,numeric,smallint,text,timestamp,uuid,varchar,check as parityCheck,foreignKey as parityForeignKey,index as parityIndex,primaryKey as parityPrimaryKey,unique as parityUnique,uniqueIndex as parityUniqueIndex,type PgTableExtraConfigValue as ParityExtraConfig} from "drizzle-orm/pg-core";',
      "const rawColumn=(name:string,type:string)=>customType<{data:unknown}>({dataType:()=>type})(name);",
      ...enumRows.map((row) => {
        assert(/^[a-z_][a-z0-9_]*$/u.test(row.name));
        return `export const native_enum_${row.name}=pgEnum(${quote(row.name)},${quote(row.labels)});`;
      }),
      ...declarations,
    ].join("\n"),
    native: {
      columns,
      enums: enumRows,
      sequences: observed.catalog.sequences,
      constraints,
      indexes,
      unsupported: observed.unsupported,
    },
  };
}

export async function reconstructHistoricalSnapshots(output: string) {
  assert.equal(
    dirname(resolve(output)),
    "/tmp",
    "history proposal must be a new direct child of /tmp",
  );
  assert(
    !existsSync(output),
    "history proposal must not overwrite existing artifacts",
  );
  const web = fileURLToPath(new URL("../../../", import.meta.url));
  const journalText = readFileSync(
    join(web, "drizzle/meta/_journal.json"),
    "utf8",
  );
  const journal = JSON.parse(journalText) as {
    entries: Array<{ idx: number; tag: string }>;
  };
  mkdirSync(output);
  symlinkSync(join(web, "node_modules"), join(output, "node_modules"), "dir");
  const history = join(output, "generated-history");
  mkdirSync(join(history, "meta"), { recursive: true });
  for (let index = 0; index < 3; index++)
    cpSync(
      join(web, `drizzle/meta/${String(index).padStart(4, "0")}_snapshot.json`),
      join(history, `meta/${String(index).padStart(4, "0")}_snapshot.json`),
    );
  writeFileSync(
    join(history, "meta/_journal.json"),
    JSON.stringify({
      ...JSON.parse(journalText),
      entries: journal.entries.slice(0, 3),
    }),
  );
  const receipts: Array<Record<string, unknown>> = [];
  const results = await auditRegisteredSnapshotHistory(
    join(output, "native-audit"),
    async (prefix) => {
      if (prefix.index < 3) return undefined;
      const folder = join(
        output,
        `prefix-${String(prefix.index).padStart(4, "0")}`,
      );
      mkdirSync(folder);
      const schema = await nativePrefixSource(prefix, web);
      const sourcePath = join(folder, "schema.ts");
      writeFileSync(sourcePath, schema.source);
      writeFileSync(
        join(folder, "native-source-input.json"),
        JSON.stringify(schema.native, null, 2),
      );
      const configuration = join(folder, "config.ts");
      // The final prefix uses the actual production typed union, so the repaired
      // latest snapshot also remains a real no-op baseline for future generation.
      const final = prefix.index === journal.entries.length - 1;
      writeFileSync(
        configuration,
        final
          ? `import config from ${quote(join(web, "drizzle.config.ts"))};\nexport default {...config,out:${quote(relative(web, history))}};\n`
          : `export default {dialect:"postgresql",schema:${quote(sourcePath)},out:${quote(relative(web, history))}};\n`,
      );
      const command = [
        "--require",
        join(web, "scripts/drizzle-bigint-json.cjs"),
        join(web, "node_modules/drizzle-kit/bin.cjs"),
        "generate",
        "--config",
        configuration,
      ];
      let stdout = execFileSync(process.execPath, command, {
        cwd: web,
        env: process.env,
        encoding: "utf8",
        timeout: 60000,
      });
      let generatedJournal = JSON.parse(
        readFileSync(join(history, "meta/_journal.json"), "utf8"),
      );
      let sqlOnlyPrefix = false;
      // A real registered SQL-only function/trigger migration can leave all
      // representable metadata unchanged. Kit's genuine custom mode advances its
      // metadata identity for that existing prefix. Its temporary empty SQL is
      // never adopted; canonical SQL and its observed routine ledger are retained.
      if (
        generatedJournal.entries.length === prefix.index &&
        stdout.includes("No schema changes")
      ) {
        sqlOnlyPrefix = true;
        stdout += execFileSync(
          process.execPath,
          [...command, "--custom", "--name", `canonical_${prefix.tag}`],
          { cwd: web, env: process.env, encoding: "utf8", timeout: 60000 },
        );
        generatedJournal = JSON.parse(
          readFileSync(join(history, "meta/_journal.json"), "utf8"),
        );
      }
      writeFileSync(join(folder, "real-cli-generation.log"), stdout);
      assert.equal(
        generatedJournal.entries.length,
        prefix.index + 1,
        "real CLI failed to create the exact next historical state",
      );
      const snapshotText = readFileSync(
        join(
          history,
          `meta/${String(prefix.index).padStart(4, "0")}_snapshot.json`,
        ),
        "utf8",
      );
      const snapshot = JSON.parse(snapshotText);
      const previous = JSON.parse(
        readFileSync(
          join(
            history,
            `meta/${String(prefix.index - 1).padStart(4, "0")}_snapshot.json`,
          ),
          "utf8",
        ),
      );
      assert.equal(
        snapshot.prevId,
        previous.id,
        "CLI-generated parent does not match the actual preceding snapshot",
      );
      receipts.push({
        index: prefix.index,
        tag: prefix.tag,
        canonicalSqlSha256: prefix.sourceSha256,
        originalSnapshotSha256: hash(prefix.originalSnapshotText),
        generatedSnapshotSha256: hash(snapshotText),
        schemaSourceSha256: hash(schema.source),
        finalProductionUnion: final,
        sqlOnlyPrefix,
        id: snapshot.id,
        prevId: snapshot.prevId,
        nativeSource: relative(
          output,
          join(folder, "native-source-input.json"),
        ),
        cliReceipt: relative(output, join(folder, "real-cli-generation.log")),
      });
      writeFileSync(
        join(output, "reconstruction-ledger.json"),
        JSON.stringify(
          {
            status: "proposal-pending-all-prefix-native-proof",
            preservedOriginalSnapshots: [0, 1, 2],
            canonicalJournalSha256: hash(journalText),
            scope:
              "Reconstructed metadata from actual immutable native prefixes; generated SQL/journal are diagnostic artifacts and must never replace canonical SQL/journal. Snapshot IDs/parents are actual CLI output, not hand-written.",
            receipts,
          },
          null,
          2,
        ),
      );
      return snapshotText;
    },
  );
  assert(
    results.every((result) => result.status === "representable-prefix-parity"),
    "reconstructed metadata still differs from a native prefix; adoption refused",
  );
  writeFileSync(
    join(output, "reconstruction-complete.json"),
    JSON.stringify(
      {
        status: "all-registered-prefixes-native-parity",
        prefixes: results,
        receiptCount: receipts.length,
      },
      null,
      2,
    ),
  );
  return { results, receipts };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const output = process.env.SCHEMA_PARITY_HISTORY_RECONSTRUCTION_DIRECTORY;
  assert(
    output,
    "explicit new historical reconstruction proposal directory required",
  );
  await reconstructHistoricalSnapshots(output);
}
