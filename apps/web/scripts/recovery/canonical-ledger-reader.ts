import {
  type InstallationLedger,
  type OriginalLedgerSnapshot,
  stableJson,
  validateExecutionLedger,
} from "./canonical-protocol";
import { sha256 } from "./manifest";

export type LedgerQuery = (
  sql: string,
  parameters?: readonly unknown[],
) => Promise<Array<Record<string, unknown>>>;

export type LedgerReaderConfig = {
  expectedOwner: string;
};

export type CanonicalLedgerReaders = {
  readOriginalLedger(query: LedgerQuery): Promise<OriginalLedgerSnapshot>;
  readInstallationLedger(
    query: LedgerQuery,
  ): Promise<InstallationLedger | null>;
};

type ShapeInventory = {
  namespace: Array<Record<string, unknown>>;
  relations: Array<Record<string, unknown>>;
  columns: Array<Record<string, unknown>>;
  constraints: Array<Record<string, unknown>>;
};

function fail(message: string): never {
  throw new Error(`Canonical ledger reader HOLD: ${message}`);
}

function assertExactKeys(
  value: unknown,
  keys: readonly string[],
  label: string,
) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail(`${label} is malformed`);
  if (
    JSON.stringify(Object.keys(value).sort()) !==
    JSON.stringify([...keys].sort())
  )
    fail(`${label} has unknown or missing fields`);
}

function stringValue(value: unknown, label: string): string {
  if (typeof value !== "string") fail(`${label} is not text`);
  return value;
}

function safeInteger(value: unknown, label: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed)) fail(`${label} is not a safe integer`);
  return parsed;
}

function bigintText(value: unknown, label: string): string | null {
  if (value === null) return null;
  const text = stringValue(value, label);
  if (!/^-?(0|[1-9][0-9]*)$/.test(text))
    fail(`${label} is not an exact PostgreSQL BIGINT decimal string`);
  return text;
}

async function readShape(
  query: LedgerQuery,
  namespaceName: "drizzle" | "slowlane_install",
): Promise<ShapeInventory> {
  const namespace = await query(
    `SELECT n.oid::text AS namespace_oid, n.nspname AS name,
            n.nspowner::text AS owner_oid, pg_get_userbyid(n.nspowner) AS owner
       FROM pg_namespace n WHERE n.nspname = $1`,
    [namespaceName],
  );
  const relations = await query(
    `SELECT c.oid::text AS object_oid, c.relname AS name, c.relkind AS kind,
            pg_get_userbyid(c.relowner) AS owner, c.relpersistence AS persistence,
            c.relrowsecurity AS row_security, c.relforcerowsecurity AS force_row_security,
            CASE WHEN c.relkind = 'S' THEN (
              SELECT owner_ns.nspname || '.' || owner_table.relname || '.' || owner_column.attname
                FROM pg_depend dep JOIN pg_class owner_table ON owner_table.oid = dep.refobjid
                JOIN pg_namespace owner_ns ON owner_ns.oid = owner_table.relnamespace
                JOIN pg_attribute owner_column ON owner_column.attrelid = owner_table.oid AND owner_column.attnum = dep.refobjsubid
               WHERE dep.objid = c.oid AND dep.classid = 'pg_class'::regclass
                 AND dep.refclassid = 'pg_class'::regclass AND dep.deptype IN ('a', 'i')
            ) WHEN c.relkind = 'i' THEN (
              SELECT parent_ns.nspname || '.' || parent.relname
                FROM pg_index idx JOIN pg_class parent ON parent.oid = idx.indrelid
                JOIN pg_namespace parent_ns ON parent_ns.oid = parent.relnamespace
               WHERE idx.indexrelid = c.oid
            ) ELSE NULL END AS owner_reference
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 ORDER BY c.relname`,
    [namespaceName],
  );
  const columns = await query(
    `SELECT c.relname AS table_name, a.attnum AS ordinal, a.attname AS name,
            format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS not_null,
            pg_get_expr(d.adbin, d.adrelid) AS default_expr,
            a.attidentity AS identity_kind, a.attgenerated AS generated_kind,
            coll.collname AS collation
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
       LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
       LEFT JOIN pg_collation coll ON coll.oid = a.attcollation AND a.attcollation <> 0
      WHERE n.nspname = $1 AND c.relkind IN ('r', 'p')
      ORDER BY c.relname, a.attnum`,
    [namespaceName],
  );
  const constraints = await query(
    `SELECT c.relname AS table_name, con.conname AS name, con.contype AS kind,
            pg_get_constraintdef(con.oid, true) AS definition,
            ARRAY(SELECT a.attname
                    FROM unnest(con.conkey) WITH ORDINALITY k(attnum, ordinality)
                    JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
                   ORDER BY k.ordinality) AS columns,
            con.condeferrable AS deferrable, con.condeferred AS initially_deferred,
            con.convalidated AS validated, con.conislocal AS is_local,
            con.coninhcount AS inheritance_count
       FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 ORDER BY c.relname, con.conname`,
    [namespaceName],
  );
  return { namespace, relations, columns, constraints };
}

function exactNamespace(
  shape: ShapeInventory,
  namespaceName: "drizzle" | "slowlane_install",
  expectedOwner: string,
): boolean {
  if (shape.namespace.length === 0) return false;
  if (shape.namespace.length !== 1)
    fail(`${namespaceName} namespace is ambiguous`);
  const namespace = shape.namespace[0];
  if (
    namespace.name !== namespaceName ||
    namespace.owner !== expectedOwner ||
    !/^\d+$/.test(String(namespace.namespace_oid ?? ""))
  )
    fail(
      `${namespaceName} namespace identity or owner differs from root target`,
    );
  return true;
}

function validateOriginalShape(
  shape: ShapeInventory,
  namespacePresent: boolean,
  expectedOwner: string,
): boolean {
  if (!namespacePresent) {
    if (
      shape.relations.length !== 0 ||
      shape.columns.length !== 0 ||
      shape.constraints.length !== 0
    )
      fail(
        "Drizzle namespace inventory conflicts with its absent namespace row",
      );
    return false;
  }
  const expectedRelations = [
    "__drizzle_migrations",
    "__drizzle_migrations_id_seq",
    "__drizzle_migrations_pkey",
  ];
  if (shape.relations.length === 0) {
    if (shape.columns.length !== 0 || shape.constraints.length !== 0)
      fail("absent Drizzle ledger has orphan columns or constraints");
    return false;
  }
  if (
    JSON.stringify(shape.relations.map((row) => row.name).sort()) !==
    JSON.stringify(expectedRelations)
  )
    fail("Drizzle namespace contains an unexpected or missing relation");
  for (const relation of shape.relations) {
    if (relation.owner !== expectedOwner)
      fail("Drizzle migration object owner differs from target owner");
  }
  const table = shape.relations.find(
    (row) => row.name === "__drizzle_migrations",
  );
  const sequence = shape.relations.find(
    (row) => row.name === "__drizzle_migrations_id_seq",
  );
  const index = shape.relations.find(
    (row) => row.name === "__drizzle_migrations_pkey",
  );
  if (table?.kind !== "r" || sequence?.kind !== "S" || index?.kind !== "i")
    fail(
      "Drizzle migration table, serial sequence, or primary index kind differs",
    );
  if (
    table.owner !== expectedOwner ||
    table.persistence !== "p" ||
    table.row_security !== false ||
    table.force_row_security !== false ||
    sequence.owner_reference !== "drizzle.__drizzle_migrations.id" ||
    index.owner_reference !== "drizzle.__drizzle_migrations"
  )
    fail(
      "Drizzle migration ownership, persistence, RLS, or sequence ownership differs",
    );
  const columns = shape.columns.filter(
    (row) => row.table_name === "__drizzle_migrations",
  );
  const expectedColumns = [
    {
      ordinal: 1,
      name: "id",
      type: "integer",
      not_null: true,
      default_expr: "nextval('drizzle.__drizzle_migrations_id_seq'::regclass)",
      identity_kind: "",
      generated_kind: "",
    },
    {
      ordinal: 2,
      name: "hash",
      type: "text",
      not_null: true,
      default_expr: null,
      identity_kind: "",
      generated_kind: "",
    },
    {
      ordinal: 3,
      name: "created_at",
      type: "bigint",
      not_null: false,
      default_expr: null,
      identity_kind: "",
      generated_kind: "",
    },
  ];
  const actualColumns = columns.map((row) => ({
    ordinal: safeInteger(row.ordinal, "Drizzle column ordinal"),
    name: row.name,
    type: row.type,
    not_null: row.not_null,
    default_expr: row.default_expr,
    identity_kind: row.identity_kind,
    generated_kind: row.generated_kind,
  }));
  if (stableJson(actualColumns) !== stableJson(expectedColumns))
    fail("Drizzle migration table column order, type, or nullability differs");
  const constraints = shape.constraints.filter(
    (row) => row.table_name === "__drizzle_migrations",
  );
  const notNullConstraints = constraints
    .filter((row) => row.kind === "n")
    .map((row) => ({
      name: row.name,
      columns: row.columns,
      definition: row.definition,
      deferrable: row.deferrable,
      initially_deferred: row.initially_deferred,
      validated: row.validated,
      is_local: row.is_local,
      inheritance_count: row.inheritance_count,
    }))
    .sort((left, right) => String(left.name).localeCompare(String(right.name)));
  const expectedNotNullConstraints = [
    {
      name: "__drizzle_migrations_hash_not_null",
      columns: ["hash"],
      definition: "NOT NULL hash",
      deferrable: false,
      initially_deferred: false,
      validated: true,
      is_local: true,
      inheritance_count: 0,
    },
    {
      name: "__drizzle_migrations_id_not_null",
      columns: ["id"],
      definition: "NOT NULL id",
      deferrable: false,
      initially_deferred: false,
      validated: true,
      is_local: true,
      inheritance_count: 0,
    },
  ];
  if (stableJson(notNullConstraints) !== stableJson(expectedNotNullConstraints))
    fail("Drizzle migration automatic NOT NULL constraint set differs");
  const keyAndCheckConstraints = constraints.filter((row) => row.kind !== "n");
  const primaryKeyColumns = keyAndCheckConstraints[0]?.columns;
  if (
    keyAndCheckConstraints.length !== 1 ||
    keyAndCheckConstraints[0].name !== "__drizzle_migrations_pkey" ||
    keyAndCheckConstraints[0].kind !== "p" ||
    keyAndCheckConstraints[0].definition !== "PRIMARY KEY (id)" ||
    !Array.isArray(primaryKeyColumns) ||
    primaryKeyColumns.length !== 1 ||
    primaryKeyColumns[0] !== "id" ||
    keyAndCheckConstraints[0].validated !== true ||
    keyAndCheckConstraints[0].deferrable !== false ||
    keyAndCheckConstraints[0].initially_deferred !== false ||
    keyAndCheckConstraints[0].is_local !== true ||
    keyAndCheckConstraints[0].inheritance_count !== 0
  )
    fail("Drizzle migration primary key definition differs");
  return true;
}

function originalSchemaDigest(input: {
  namespacePresent: boolean;
  shape: ShapeInventory;
}): string {
  return sha256(stableJson({ protocol: 1, ...input }));
}

export function createCanonicalLedgerReaders(
  config: LedgerReaderConfig,
): CanonicalLedgerReaders {
  if (!config.expectedOwner)
    fail("root-attested target owner is required to construct ledger readers");
  return {
    async readOriginalLedger(query) {
      const shape = await readShape(query, "drizzle");
      const namespacePresent = exactNamespace(
        shape,
        "drizzle",
        config.expectedOwner,
      );
      const ledgerPresent = validateOriginalShape(
        shape,
        namespacePresent,
        config.expectedOwner,
      );
      const schemaSha256 = originalSchemaDigest({ namespacePresent, shape });
      if (!ledgerPresent) return { schemaSha256, rows: [] };
      const rawRows = await query(
        'SELECT id::text AS id, hash, created_at::text AS created_at FROM "drizzle"."__drizzle_migrations" ORDER BY id',
      );
      const rows = rawRows.map((row, index) => {
        assertExactKeys(
          row,
          ["id", "hash", "created_at"],
          `original ledger row ${index}`,
        );
        const idText = stringValue(row.id, `original ledger id ${index}`);
        if (!/^-?(0|[1-9][0-9]*)$/.test(idText))
          fail(`original ledger id ${index} is malformed`);
        const asNumber = Number(idText);
        const id: string | number = Number.isSafeInteger(asNumber)
          ? asNumber
          : idText;
        const createdAt = bigintText(
          row.created_at,
          `original ledger created_at ${index}`,
        );
        if (createdAt === null)
          fail(`original Drizzle ledger created_at ${index} is NULL`);
        return {
          id,
          hash: stringValue(row.hash, `original ledger hash ${index}`),
          createdAt,
        };
      });
      const identities = new Set(
        rows.map(({ id }) => `${typeof id}:${String(id)}`),
      );
      if (identities.size !== rows.length)
        fail("original Drizzle ledger contains duplicate IDs");
      return { schemaSha256, rows };
    },
    async readInstallationLedger(query) {
      const shape = await readShape(query, "slowlane_install");
      const namespacePresent = exactNamespace(
        shape,
        "slowlane_install",
        config.expectedOwner,
      );
      if (!namespacePresent) {
        validateInstallerAbsent(shape);
        return null;
      }
      const tableNames = new Set(
        shape.relations
          .filter((row) => ["r", "p"].includes(String(row.kind)))
          .map((row) => row.name),
      );
      if (
        shape.relations.length === 0 ||
        !tableNames.has("installations") ||
        !tableNames.has("executions")
      )
        fail("installer namespace is orphaned or only partially bootstrapped");
      const origins = await query(
        `SELECT installation_id, manifest_sha256, origin_kind,
                origin_through_ordinal::text AS origin_through_ordinal,
                attestation_sha256, original_ledger_sha256
           FROM slowlane_install.installations ORDER BY installation_id`,
      );
      if (origins.length === 0)
        fail("installer infrastructure has no truthful immutable origin row");
      if (origins.length !== 1)
        fail("installer namespace contains multiple installation origins");
      const row = origins[0];
      assertExactKeys(
        row,
        [
          "installation_id",
          "manifest_sha256",
          "origin_kind",
          "origin_through_ordinal",
          "attestation_sha256",
          "original_ledger_sha256",
        ],
        "installation origin row",
      );
      const installationId = stringValue(
        row.installation_id,
        "installation ID",
      );
      const originKind = row.origin_kind;
      if (originKind !== "fresh" && originKind !== "adopted-prefix")
        fail("installation origin kind is unsupported");
      const executions = await query(
        `SELECT installation_id, ordinal::text AS ordinal, filename,
                file_sha256, previous_execution_sha256, execution_sha256,
                backend_pid::text AS backend_pid, committed_at::text AS committed_at
           FROM slowlane_install.executions
          WHERE installation_id = $1 ORDER BY ordinal`,
        [installationId],
      );
      const ledger: InstallationLedger = {
        installationId,
        manifestSha256: stringValue(
          row.manifest_sha256,
          "canonical manifest digest",
        ),
        origin: {
          kind: originKind,
          throughOrdinal: safeInteger(
            row.origin_through_ordinal,
            "origin ordinal",
          ),
          attestationSha256: nullableString(
            row.attestation_sha256,
            "attestation digest",
          ),
          originalLedgerSha256: nullableString(
            row.original_ledger_sha256,
            "original ledger digest",
          ),
        },
        executions: executions.map((execution, index) => {
          assertExactKeys(
            execution,
            [
              "installation_id",
              "ordinal",
              "filename",
              "file_sha256",
              "previous_execution_sha256",
              "execution_sha256",
              "backend_pid",
              "committed_at",
            ],
            `execution row ${index}`,
          );
          if (execution.installation_id !== installationId)
            fail("execution row belongs to another installation origin");
          return {
            installationId,
            ordinal: safeInteger(
              execution.ordinal,
              `execution ordinal ${index}`,
            ),
            filename: stringValue(
              execution.filename,
              `execution filename ${index}`,
            ),
            fileSha256: stringValue(
              execution.file_sha256,
              `execution file hash ${index}`,
            ),
            previousExecutionSha256: nullableString(
              execution.previous_execution_sha256,
              `previous execution hash ${index}`,
            ),
            executionSha256: stringValue(
              execution.execution_sha256,
              `execution hash ${index}`,
            ),
            backendPid: safeInteger(
              execution.backend_pid,
              `execution backend PID ${index}`,
            ),
            committedAt: stringValue(
              execution.committed_at,
              `execution committed_at ${index}`,
            ),
          };
        }),
      };
      validateExecutionLedger(ledger);
      return ledger;
    },
  };
}

function nullableString(value: unknown, label: string): string | null {
  return value === null ? null : stringValue(value, label);
}

function validateInstallerAbsent(shape: ShapeInventory): void {
  if (
    shape.relations.length !== 0 ||
    shape.columns.length !== 0 ||
    shape.constraints.length !== 0
  )
    fail("installer relations exist without their namespace row");
}
