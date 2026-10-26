import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  applicationCatalogProjection,
  assertCompleteCatalogV2,
  assertDrizzleInfrastructure,
  type CatalogInventory,
  type CompleteCatalogInventoryV2,
  captureCatalog,
} from "./catalog";
import { loadGrant, verifyHarnessCheckout } from "./grant";
import {
  assertDisposableOwnedDatabase,
  assertEmptyOwnedDatabase,
  assertLocalConnectionUrl,
  assertPostgresServerVersion,
  connectWithKitDriver,
} from "./local-guard";
import { RECOVERY_SOURCE, sha256, verifyManifest } from "./manifest";
import { assertToolchain } from "./toolchain";

export const CATALOG_CONTROL_FIXTURE = [
  "CREATE TYPE \"{{schema}}\".\"control_status\" AS ENUM ('queued', 'running', 'done');",
  'CREATE TABLE "{{schema}}"."target" (tenant_id integer NOT NULL, code text NOT NULL, external_code text NOT NULL, payload text DEFAULT \'seed\', status "{{schema}}"."control_status" DEFAULT \'queued\' NOT NULL, CONSTRAINT "target_pk" PRIMARY KEY (tenant_id, code), CONSTRAINT "target_tenant_external_code_uq" UNIQUE (tenant_id, external_code));',
  'CREATE TABLE "{{schema}}"."source_a" (tenant_id integer NOT NULL, target_code text NOT NULL, CONSTRAINT "source_a_target_fk" FOREIGN KEY (tenant_id, target_code) REFERENCES "{{schema}}"."target" (tenant_id, external_code) ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED);',
  'CREATE TABLE "{{schema}}"."source_b" (tenant_id integer NOT NULL, target_code text NOT NULL, CONSTRAINT "source_b_target_fk" FOREIGN KEY (tenant_id, target_code) REFERENCES "{{schema}}"."target" (tenant_id, external_code) ON DELETE CASCADE);',
  'CREATE INDEX "mixed_flags_idx" ON "{{schema}}"."target" (tenant_id ASC NULLS FIRST, code DESC NULLS LAST) INCLUDE (payload);',
  'CREATE INDEX "expression_partial_idx" ON "{{schema}}"."target" (lower(code)) WHERE payload IS NOT NULL;',
  'CREATE TABLE "{{schema}}"."sequence_control" (serial_id serial, identity_id bigint GENERATED ALWAYS AS IDENTITY, observed_not_null text CONSTRAINT "observed_not_null_control" NOT NULL);',
  'CREATE TABLE "{{schema}}"."exclusion_control" (during int4range NOT NULL, CONSTRAINT "exclusion_range_control" EXCLUDE USING gist (during WITH &&));',
] as const;

/** SQL text for future controls only; P2 never executes these statements. */
export const CATALOG_V2_CONTROL_FIXTURE_SQL = [
  'CREATE SCHEMA "{{schema}}_a";',
  'CREATE SCHEMA "{{schema}}_b";',
  'CREATE FUNCTION "{{schema}}_a"."same_name"(integer) RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT $1 $$;',
  'CREATE FUNCTION "{{schema}}_b"."same_name"(integer) RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT $1 + 1 $$;',
  'CREATE FUNCTION "{{schema}}_a"."same_name"(text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT $1 $$;',
  'CREATE FUNCTION "{{schema}}_a"."body_control"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;',
  'CREATE OR REPLACE FUNCTION "{{schema}}_a"."body_control"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION \'changed body\'; END $$;',
  'CREATE FUNCTION "{{schema}}_b"."body_control"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;',
  'CREATE FUNCTION "{{schema}}_a"."guarded"() RETURNS trigger LANGUAGE plpgsql VOLATILE STRICT SECURITY DEFINER SET search_path = pg_catalog AS $$ BEGIN RETURN NEW; END $$;',
  'CREATE TABLE "{{schema}}_a"."trigger_target" (payload text);',
  'CREATE TRIGGER "target_capture" BEFORE UPDATE OF payload ON "{{schema}}_a"."trigger_target" FOR EACH ROW WHEN (NEW.payload IS NOT NULL) EXECUTE FUNCTION "{{schema}}_a"."body_control"();',
  'ALTER TABLE "{{schema}}_a"."trigger_target" ENABLE REPLICA TRIGGER "target_capture";',
  'CREATE TRIGGER "disabled_control" BEFORE INSERT ON "{{schema}}_a"."trigger_target" FOR EACH ROW EXECUTE FUNCTION "{{schema}}_a"."body_control"();',
  'ALTER TABLE "{{schema}}_a"."trigger_target" DISABLE TRIGGER "disabled_control";',
  'CREATE FUNCTION "{{schema}}_b"."same_trigger_target"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;',
  'CREATE FUNCTION "{{schema}}_a"."digest"(bytea, text) RETURNS bytea LANGUAGE sql IMMUTABLE AS $$ SELECT $1 $$;',
] as const;

function asArray(value: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(value)) return value as Array<Record<string, unknown>>;
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed))
        return parsed as Array<Record<string, unknown>>;
    } catch {
      return [];
    }
  }
  return [];
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Catalog control failed: ${message}`);
}

export function optionalDiagnosticHash(value: unknown): string | null {
  return value === undefined ? null : sha256(JSON.stringify(value));
}

export function assertCatalogControlEvidence(
  inventory: CatalogInventory,
  schemaName = "metadata_control",
): {
  assertions: string[];
  expected: Record<string, unknown>;
  observed: Record<string, unknown>;
  observedNotNullConstraintRows: number;
} {
  const assertions: string[] = [];
  const controls = new Set([
    `${schemaName}.target`,
    `${schemaName}.source_a`,
    `${schemaName}.source_b`,
    `${schemaName}.sequence_control`,
    `${schemaName}.exclusion_control`,
  ]);
  const relations = new Set(
    inventory.tablesAndColumns
      .filter((row) => ["r", "p"].includes(String(row.kind)))
      .map((row) => `${String(row.schema)}.${String(row.name)}`),
  );
  for (const identity of controls)
    assert(relations.has(identity), `missing ${identity}`);
  assertions.push("qualified table identities");

  const targetColumns = inventory.tablesAndColumns
    .filter((row) => row.schema === schemaName && row.name === "target")
    .sort((left, right) => Number(left.ordinal) - Number(right.ordinal));
  assert(
    JSON.stringify(targetColumns.map((row) => row.column_name)) ===
      JSON.stringify([
        "tenant_id",
        "code",
        "external_code",
        "payload",
        "status",
      ]),
    "ordered ordinary columns",
  );
  const codeColumn = targetColumns.find((row) => row.column_name === "code");
  const payloadColumn = targetColumns.find(
    (row) => row.column_name === "payload",
  );
  const statusColumn = targetColumns.find(
    (row) => row.column_name === "status",
  );
  assert(codeColumn?.not_null === true, "ordinary column nullability");
  assert(payloadColumn?.not_null === false, "nullable ordinary column");
  assert(
    String(payloadColumn?.default_expr).includes("seed"),
    "ordinary column default",
  );
  assert(
    String(statusColumn?.type).includes("control_status") &&
      String(statusColumn?.default_expr).includes("queued"),
    "enum column type and default",
  );
  assertions.push("ordered ordinary columns, type, default, and nullability");

  const enumRow = inventory.enums.find(
    (row) => row.schema === schemaName && row.name === "control_status",
  );
  assert(
    JSON.stringify(enumRow?.values) ===
      JSON.stringify(["queued", "running", "done"]),
    "ordered enum values",
  );
  assertions.push("ordered enum values");

  const targetFks = inventory.constraints.filter(
    (row) =>
      row.schema === schemaName &&
      ["source_a_target_fk", "source_b_target_fk"].includes(String(row.name)),
  );
  assert(
    targetFks.length === 2,
    "multiple incoming foreign keys are both captured",
  );
  const sourceA = targetFks.find((row) => row.name === "source_a_target_fk");
  const sourceB = targetFks.find((row) => row.name === "source_b_target_fk");
  for (const fk of [sourceA, sourceB]) {
    assert(fk?.kind === "f", "incoming FK kind");
    assert(
      JSON.stringify(fk.columns) ===
        JSON.stringify(["tenant_id", "target_code"]),
      "ordered local FK columns",
    );
    assert(fk.target === `${schemaName}.target`, "qualified FK target");
    assert(
      JSON.stringify(fk.target_columns) ===
        JSON.stringify(["tenant_id", "external_code"]),
      "ordered target FK columns",
    );
    assert(fk.validated === true, "FK validation state");
  }
  assert(sourceA?.deferrable === true, "deferred FK deferrability");
  assert(sourceA?.initially_deferred === true, "deferred FK initial mode");
  assert(sourceA?.update_action === "c", "FK update action");
  assert(sourceB?.delete_action === "c", "FK delete action");
  assertions.push(
    "ordered composite FKs, actions, validation, and deferred flags",
  );

  const uniqueOwner = inventory.indexes.filter(
    (row) =>
      row.schema === schemaName &&
      row.name === "target_tenant_external_code_uq",
  );
  assert(
    uniqueOwner.length === 1,
    "referenced unique index appears exactly once",
  );
  const primaryOwner = inventory.indexes.filter(
    (row) => row.schema === schemaName && row.name === "target_pk",
  );
  assert(primaryOwner.length === 1, "primary index appears exactly once");
  assert(
    primaryOwner[0].owned_by_constraint === "target_pk",
    "primary index belongs to its primary constraint",
  );
  assert(
    uniqueOwner[0].owned_by_constraint === "target_tenant_external_code_uq",
    "unique index belongs to its unique constraint only",
  );
  assertions.push("p/u/x index ownership and single FK target index row");

  const mixed = inventory.indexes.find(
    (row) => row.schema === schemaName && row.name === "mixed_flags_idx",
  );
  assert(Boolean(mixed), "mixed order index exists");
  const keyElements = asArray(mixed?.key_elements);
  const included = asArray(mixed?.included_columns);
  assert(keyElements.length === 2, "mixed index has two key elements");
  assert(keyElements[0].column === "tenant_id", "first mixed index key");
  assert(
    keyElements[0].descending === false,
    "ASC flag uses zero-based indoption",
  );
  assert(keyElements[0].nulls_first === true, "ASC NULLS FIRST flag");
  assert(keyElements[1].column === "code", "second mixed index key");
  assert(
    keyElements[1].descending === true,
    "DESC flag uses zero-based indoption",
  );
  assert(keyElements[1].nulls_first === false, "DESC NULLS LAST flag");
  assert(included.length === 1, "included column is separate from index keys");
  assert(included[0].column === "payload", "included column identity");
  assertions.push("mixed index ordering, NULL flags, and included columns");

  const expression = inventory.indexes.find(
    (row) => row.schema === schemaName && row.name === "expression_partial_idx",
  );
  assert(Boolean(expression), "expression partial index exists");
  assert(
    String(expression?.expressions).includes("lower"),
    "expression index expression",
  );
  assert(
    String(expression?.predicate).includes("IS NOT NULL"),
    "partial index predicate",
  );
  const expressionKeys = asArray(expression?.key_elements);
  assert(
    String(expressionKeys[0]?.expression).includes("lower"),
    "expression key element",
  );
  assertions.push("expression index and partial predicate");

  const exclusion = inventory.indexes.find(
    (row) =>
      row.schema === schemaName && row.name === "exclusion_range_control",
  );
  assert(Boolean(exclusion), "built-in range exclusion index exists");
  assert(exclusion?.method === "gist", "exclusion uses GiST");
  assert(
    exclusion?.owned_by_constraint === "exclusion_range_control",
    "exclusion index ownership",
  );
  assertions.push("built-in GiST exclusion constraint ownership");

  const serial = inventory.sequences.find(
    (row) =>
      row.schema === schemaName &&
      row.name === "sequence_control_serial_id_seq",
  );
  const identity = inventory.sequences.find(
    (row) =>
      row.schema === schemaName &&
      row.name === "sequence_control_identity_id_seq",
  );
  assert(
    serial?.owned_table === "sequence_control",
    "serial sequence table ownership",
  );
  assert(
    serial?.owned_column === "serial_id",
    "serial sequence column ownership",
  );
  assert(
    identity?.owned_table === "sequence_control",
    "identity sequence table ownership",
  );
  assert(
    identity?.owned_column === "identity_id",
    "identity sequence column ownership",
  );
  assertions.push("serial and identity sequence ownership");

  const observedNotNullConstraintRows = inventory.constraints.filter(
    (row) =>
      row.schema === schemaName &&
      row.table_name === "sequence_control" &&
      row.kind === "n",
  ).length;
  assertions.push(
    `PG18 NOT NULL pg_constraint rows observed: ${observedNotNullConstraintRows}`,
  );
  const expected = {
    tables: [
      `${schemaName}.target`,
      `${schemaName}.source_a`,
      `${schemaName}.source_b`,
      `${schemaName}.sequence_control`,
      `${schemaName}.exclusion_control`,
    ],
    orderedEnum: ["queued", "running", "done"],
    targetColumns: [
      { name: "tenant_id", notNull: true },
      { name: "code", notNull: true },
      { name: "external_code", notNull: true },
      { name: "payload", notNull: false, defaultContains: "seed" },
      {
        name: "status",
        notNull: true,
        typeContains: "control_status",
        defaultContains: "queued",
      },
    ],
    incomingFkCount: 2,
    deferredFk: {
      columns: ["tenant_id", "target_code"],
      target: `${schemaName}.target`,
      targetColumns: ["tenant_id", "external_code"],
      deferrable: true,
      initiallyDeferred: true,
      updateAction: "c",
    },
    uniqueIndexOwner: "target_tenant_external_code_uq",
    primaryIndexOwner: "target_pk",
    mixedIndex: {
      key: [
        { column: "tenant_id", descending: false, nullsFirst: true },
        { column: "code", descending: true, nullsFirst: false },
      ],
      includedColumns: ["payload"],
    },
    expressionIndex: {
      expressionContains: "lower",
      predicateContains: "IS NOT NULL",
    },
    exclusionIndex: {
      method: "gist",
      ownedByConstraint: "exclusion_range_control",
    },
    sequenceOwnership: {
      serial: ["sequence_control", "serial_id"],
      identity: ["sequence_control", "identity_id"],
    },
    notNullCatalogRows:
      "record observed PG18 representation; no count acceptance predicate",
  };
  const observed = {
    tables: [...relations]
      .filter((identity) => identity.startsWith(`${schemaName}.`))
      .sort(),
    orderedEnum: enumRow?.values,
    targetColumns: targetColumns.map((row) => ({
      name: row.column_name,
      type: row.type,
      notNull: row.not_null,
      default: row.default_expr,
    })),
    incomingFks: targetFks.map((row) => ({
      name: row.name,
      columns: row.columns,
      target: row.target,
      targetColumns: row.target_columns,
      validated: row.validated,
      deferrable: row.deferrable,
      initiallyDeferred: row.initially_deferred,
      updateAction: row.update_action,
      deleteAction: row.delete_action,
    })),
    uniqueIndexOwners: uniqueOwner.map((row) => ({
      name: row.name,
      ownedByConstraint: row.owned_by_constraint,
    })),
    primaryIndexOwners: primaryOwner.map((row) => ({
      name: row.name,
      ownedByConstraint: row.owned_by_constraint,
    })),
    mixedIndex: { keyElements, includedColumns: included },
    expressionIndex: {
      expressions: expression?.expressions,
      predicate: expression?.predicate,
    },
    exclusionIndex: {
      method: exclusion?.method,
      ownedByConstraint: exclusion?.owned_by_constraint,
    },
    sequences: [serial, identity].map((row) => ({
      name: row?.name,
      ownedTable: row?.owned_table,
      ownedColumn: row?.owned_column,
    })),
    notNullCatalogRows: observedNotNullConstraintRows,
  };
  return { assertions, expected, observed, observedNotNullConstraintRows };
}

/**
 * Pure assertion over a synthetic V2 fixture. Passing this does not establish
 * real catalog contents, extension membership, behavior, or completeness.
 */
export function assertCompleteCatalogControlEvidence(
  inventory: CompleteCatalogInventoryV2,
  schemaPrefix = "metadata_control",
): { assertions: string[]; observed: Record<string, unknown> } {
  assertCompleteCatalogV2(inventory);
  const assertions: string[] = [];
  const routines = inventory.sections.routines;
  const routine = (schema: string, name: string) =>
    routines.filter((row) => row.schema === schema && row.name === name);
  const sameNameA = routine(`${schemaPrefix}_a`, "same_name");
  const sameNameB = routine(`${schemaPrefix}_b`, "same_name");
  assert(sameNameA.length === 2, "same-schema overloads remain distinct");
  assert(
    sameNameB.length === 1,
    "same name in another schema remains distinct",
  );
  assert(
    new Set(sameNameA.map((row) => row.identity_arguments)).size === 2,
    "overloaded identity argument types remain distinct",
  );
  assertions.push("qualified same-name overload identities");

  const bodyControl = routine(`${schemaPrefix}_a`, "body_control");
  assert(
    bodyControl.length === 1,
    "same-signature routine has one current definition",
  );
  assert(
    bodyControl[0]?.source === " BEGIN RAISE EXCEPTION 'changed body'; END ",
    "same-signature body change remains visible in raw source",
  );
  const guarded = routine(`${schemaPrefix}_a`, "guarded");
  assert(guarded.length === 1, "guarded routine identity exists");
  const guardedConfiguration = guarded[0]?.configuration;
  assert(
    guarded[0]?.security_definer === true &&
      Array.isArray(guardedConfiguration) &&
      guardedConfiguration.includes("search_path=pg_catalog") &&
      guarded[0]?.volatility === "v" &&
      guarded[0]?.strict === true,
    "security, search_path, volatility, and strictness are retained",
  );
  assertions.push("raw body and execution-property controls");

  const trigger = inventory.sections.triggers.find(
    (row) => row.name === "target_capture",
  );
  assert(Boolean(trigger), "target trigger is captured");
  assert(
    trigger?.routine.schema === `${schemaPrefix}_a`,
    "trigger points to the exact qualified function schema",
  );
  assert(trigger?.routine.name === "body_control", "trigger function identity");
  assert(trigger?.enabled === "R", "replica trigger mode is retained");
  assert(trigger?.timing === "BEFORE", "trigger timing is retained");
  assert(trigger?.on_update === true, "trigger event set includes UPDATE");
  assert(
    JSON.stringify(trigger?.update_of_columns) === JSON.stringify(["payload"]),
    "ordered UPDATE OF columns are retained",
  );
  assert(
    typeof trigger?.when_expression_raw === "string" &&
      typeof trigger.definition === "string" &&
      trigger.definition.includes("WHEN") &&
      trigger.definition.includes("payload IS NOT NULL"),
    "raw tgqual and trigger-aware WHEN definition are retained",
  );
  assertions.push("qualified trigger target, event, enabled mode, and WHEN");

  const extensionMember = inventory.sections.extensionMembership.filter(
    (row) =>
      row.extension_name === "pgcrypto" &&
      row.object_class === "pg_proc" &&
      row.object_schema === "public" &&
      row.object_name === "digest" &&
      row.object_identity ===
        "public.digest(pg_catalog.bytea,pg_catalog.text)" &&
      row.object_subid === 0,
  );
  assert(extensionMember.length === 1, "qualified extension member identity");
  const lookalikes = routine(`${schemaPrefix}_a`, "digest");
  assert(lookalikes.length === 1, "user-created same-name routine is retained");
  assert(
    !inventory.sections.extensionMembership.some(
      (row) =>
        row.extension_name === "pgcrypto" &&
        row.object_schema === `${schemaPrefix}_a` &&
        row.object_name === "digest",
    ),
    "same-name user routine is not fabricated as an extension member",
  );
  assertions.push("qualified extension membership versus user lookalike");
  return {
    assertions,
    observed: {
      routines: routines.map(
        ({ schema, name, identity_arguments, source }) => ({
          schema,
          name,
          identity_arguments,
          source,
        }),
      ),
      trigger: trigger ?? null,
      extensionMember: extensionMember[0],
    },
  };
}

function controlBaselineQuery(): string {
  return `SELECT jsonb_build_object(
    'schemas', (SELECT COALESCE(jsonb_agg(nspname ORDER BY nspname), '[]'::jsonb) FROM pg_namespace WHERE nspname NOT IN ('pg_catalog', 'information_schema') AND nspname NOT LIKE 'pg_toast%'),
    'relations', (SELECT COALESCE(jsonb_agg(n.nspname || '.' || c.relname ORDER BY n.nspname, c.relname), '[]'::jsonb) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'),
    'types', (SELECT COALESCE(jsonb_agg(n.nspname || '.' || t.typname ORDER BY n.nspname, t.typname), '[]'::jsonb) FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'),
    'routines', (SELECT COALESCE(jsonb_agg(n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' ORDER BY n.nspname, p.proname, p.oid), '[]'::jsonb) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'),
    'extensions', (SELECT COALESCE(jsonb_agg(e.extname || ':' || e.extversion ORDER BY e.extname), '[]'::jsonb) FROM pg_extension e)
  ) AS baseline`;
}

const CONTROL_SQL = [
  (schema: string) => `CREATE SCHEMA "${schema}"`,
  ...CATALOG_CONTROL_FIXTURE.map(
    (statement) => (schema: string) =>
      statement.replaceAll("{{schema}}", schema),
  ),
];

async function expectInfrastructureRejection(
  query: (sql: string) => Promise<Record<string, unknown>[]>,
  expectedName: string,
): Promise<void> {
  try {
    await captureCatalog(query);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes("Unexpected objects") &&
      error.message.includes(expectedName)
    ) {
      return;
    }
    throw new Error(
      "Catalog infrastructure negative control failed unexpectedly",
    );
  }
  throw new Error("Catalog infrastructure negative control was not rejected");
}

export async function runCatalogControls(options: {
  grantFile: string;
  webRoot: string;
  outputRoot: string;
}): Promise<string> {
  const grant = await loadGrant(options.grantFile, "catalog-controls");
  await verifyHarnessCheckout(options.webRoot, grant.harnessCommit);
  const url = process.env.SLOWLANE_METADATA_DATABASE_URL;
  if (!url)
    throw new Error(
      "Set only SLOWLANE_METADATA_DATABASE_URL from the root grant; DATABASE_URL fallback is forbidden",
    );
  assertLocalConnectionUrl(
    url,
    grant.database.name,
    grant.database.host,
    grant.database.port,
    grant.database.role,
  );
  const manifest = await verifyManifest(options.webRoot);
  const toolchain = await assertToolchain(options.webRoot);
  const connection = await connectWithKitDriver(url);
  let database: Awaited<
    ReturnType<typeof assertDisposableOwnedDatabase>
  > | null = null;
  let serverVersion = "";
  let observedNotNullConstraintRows = 0;
  let baselineBefore: unknown;
  let baselineAfter: unknown;
  const controlSchema = `metadata_control_${randomUUID().replaceAll("-", "")}`;
  const fixtureSql = CONTROL_SQL.map((statement) =>
    statement(controlSchema),
  ).join(";\n");
  const assertions: string[] = [];
  const catalogHashes: Record<string, string> = {};
  let transactionOpen = false;
  let rollbackAttempted = false;
  let rollbackSucceeded: boolean | null = null;
  let teardownFailure: string | null = null;
  let controlFailure: string | null = null;
  let controlExpected: Record<string, unknown> | null = null;
  let controlObserved: Record<string, unknown> | null = null;
  try {
    if (connection.driver !== toolchain.driverResolution)
      throw new Error("Connected driver differs from installed Kit resolution");
    database = await assertDisposableOwnedDatabase(
      connection.query,
      grant.database.expectedOid,
      grant.database.name,
      grant.database.role,
    );
    serverVersion = await assertPostgresServerVersion(connection.query, "18.6");
    await assertEmptyOwnedDatabase(connection.query);
    baselineBefore = (await connection.query(controlBaselineQuery()))[0]
      ?.baseline;
    if (baselineBefore === undefined)
      throw new Error("Could not capture the pre-control database baseline");
    const emptyCatalog = await captureCatalog(connection.query);
    assertDrizzleInfrastructure(emptyCatalog);
    catalogHashes.empty = sha256(JSON.stringify(emptyCatalog));
    await connection.query("BEGIN");
    transactionOpen = true;
    for (const statement of CONTROL_SQL)
      await connection.query(statement(controlSchema));
    const firstCapture = await captureCatalog(connection.query);
    const secondCapture = await captureCatalog(connection.query);
    if (JSON.stringify(firstCapture) !== JSON.stringify(secondCapture))
      throw new Error("Catalog control capture is not deterministic");
    assertions.push("deterministic repeated catalog capture");
    const controlEvidence = assertCatalogControlEvidence(
      firstCapture,
      controlSchema,
    );
    assertions.push(...controlEvidence.assertions);
    controlExpected = controlEvidence.expected;
    controlObserved = controlEvidence.observed;
    observedNotNullConstraintRows =
      controlEvidence.observedNotNullConstraintRows;
    catalogHashes.fixture = sha256(JSON.stringify(firstCapture));

    await connection.query('CREATE SCHEMA "drizzle"');
    await connection.query(
      'CREATE TABLE "drizzle"."__drizzle_migrations" (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint NOT NULL)',
    );
    const infrastructureCatalog = await captureCatalog(connection.query);
    assertDrizzleInfrastructure(infrastructureCatalog);
    if (
      JSON.stringify(applicationCatalogProjection(firstCapture)) !==
      JSON.stringify(applicationCatalogProjection(infrastructureCatalog))
    ) {
      throw new Error(
        "Exact migrator infrastructure changed application projection",
      );
    }
    catalogHashes.exactInfrastructure = sha256(
      JSON.stringify(infrastructureCatalog),
    );
    assertions.push(
      "exact three-object migrator infrastructure passes and projects away",
    );

    await connection.query("SAVEPOINT wrong_sequence_ownership");
    await connection.query(
      'ALTER SEQUENCE "drizzle"."__drizzle_migrations_id_seq" OWNED BY NONE',
    );
    await expectInfrastructureRejection(
      connection.query,
      "__drizzle_migrations_id_seq",
    );
    await connection.query("ROLLBACK TO SAVEPOINT wrong_sequence_ownership");
    assertions.push("wrong sequence ownership rejected");

    await connection.query("SAVEPOINT extra_reserved_object");
    await connection.query('CREATE TABLE "drizzle"."unexpected" (id integer)');
    await expectInfrastructureRejection(connection.query, "unexpected");
    await connection.query("ROLLBACK TO SAVEPOINT extra_reserved_object");
    assertions.push("extra reserved object rejected");
  } catch (error) {
    controlFailure =
      error instanceof Error
        ? error.message
        : "Unknown catalog control failure";
  } finally {
    if (transactionOpen) {
      rollbackAttempted = true;
      try {
        await connection.query("ROLLBACK");
        rollbackSucceeded = true;
      } catch {
        rollbackSucceeded = false;
        teardownFailure =
          "Catalog control rollback failed; database requires root disposition";
      }
    }
    try {
      await connection.close();
    } catch {
      teardownFailure ??=
        "Catalog control connection close failed; diagnostics were withheld";
    }
  }
  controlFailure ??= teardownFailure;

  let baselineFailure: string | null = null;
  if (baselineBefore !== undefined) {
    let baselineConnection: Awaited<
      ReturnType<typeof connectWithKitDriver>
    > | null = null;
    try {
      baselineConnection = await connectWithKitDriver(url);
      if (baselineConnection.driver !== toolchain.driverResolution)
        throw new Error(
          "Connected driver differs from installed Kit resolution",
        );
      await assertDisposableOwnedDatabase(
        baselineConnection.query,
        grant.database.expectedOid,
        grant.database.name,
        grant.database.role,
      );
      serverVersion = await assertPostgresServerVersion(
        baselineConnection.query,
        "18.6",
      );
      baselineAfter = (
        await baselineConnection.query(controlBaselineQuery())
      )[0]?.baseline;
      if (baselineAfter === undefined)
        throw new Error(
          "Could not capture the post-rollback database baseline",
        );
      const afterCatalog = await captureCatalog(baselineConnection.query);
      assertDrizzleInfrastructure(afterCatalog);
      catalogHashes.afterRollback = sha256(JSON.stringify(afterCatalog));
    } catch (error) {
      baselineFailure =
        error instanceof Error
          ? error.message
          : "Unknown baseline verification failure";
    } finally {
      if (baselineConnection) {
        try {
          await baselineConnection.close();
        } catch {
          baselineFailure ??= "Catalog baseline connection close failed";
        }
      }
    }
  }
  const baselineRestored =
    baselineBefore !== undefined &&
    baselineAfter !== undefined &&
    JSON.stringify(baselineBefore) === JSON.stringify(baselineAfter);
  if (!baselineRestored && !baselineFailure)
    baselineFailure =
      "Catalog control rollback did not restore the database baseline";
  const receipt = {
    source: RECOVERY_SOURCE,
    harnessCommit: grant.harnessCommit,
    purpose: "diagnostic catalog controls only",
    command: [
      "pnpm",
      "exec",
      "tsx",
      "scripts/recovery/cli.ts",
      "catalog-controls",
      "--grant-file",
      options.grantFile,
    ],
    prefix: "catalog-controls-before-canonical-replay",
    canonicalManifestSha256: sha256(JSON.stringify(manifest)),
    connectionTarget: {
      host: grant.database.host,
      port: grant.database.port,
      role: grant.database.role,
    },
    database,
    serverVersion,
    driver: toolchain.driverResolution,
    drizzleKit: toolchain.drizzleKit,
    drizzleOrm: toolchain.drizzleOrm,
    controlSchema,
    fixtureSha256: sha256(fixtureSql),
    assertions,
    expected: controlExpected,
    observed: controlObserved,
    observedNotNullConstraintRows,
    catalogHashes,
    baselineBeforeSha256: optionalDiagnosticHash(baselineBefore),
    baselineAfterSha256: optionalDiagnosticHash(baselineAfter),
    baselineRestored,
    rollbackAttempted,
    rollbackSucceeded,
    baselineFailure,
    controlFailure,
    teardownFailure,
    extensionsInstalled: false,
    canonicalSqlExecuted: false,
    note: "Actual SQL catalog diagnostics are not metadata parity or admission evidence.",
    status:
      controlFailure || baselineFailure
        ? "failed"
        : "passed-diagnostic-controls",
  };
  await mkdir(options.outputRoot, { recursive: true });
  const receiptPath = join(options.outputRoot, "catalog-controls-receipt.json");
  await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, {
    flag: "wx",
  });
  if (controlFailure || baselineFailure)
    throw new Error(
      `Catalog controls stopped; inspect sanitized diagnostic receipt at ${receiptPath}`,
    );
  return receiptPath;
}
