import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertCatalogMatchesUnion,
  assertCompleteCatalogV2,
  assertCredentialFkSemantics,
  assertDrizzleInfrastructure,
  assertIdentityOwnerMembershipFkSemantics,
  assertUnsupportedSemanticsThrough,
  type CatalogInventory,
  type CompleteCatalogInventoryV2,
  type CompleteRoutineRow,
  type CompleteTriggerRow,
  captureCatalog,
  captureCompleteCatalog,
  catalogsMatchApplicationObjects,
  type ExtensionMembershipRow,
  UNSUPPORTED_SEMANTICS,
} from "./catalog";
import {
  assertCatalogControlEvidence,
  assertCompleteCatalogControlEvidence,
  CATALOG_CONTROL_FIXTURE,
  CATALOG_V2_CONTROL_FIXTURE_SQL,
  optionalDiagnosticHash,
} from "./catalog-controls";
import {
  assertSameGrantedDatabase,
  assertUrlMatchesGrant,
  preflightReplayAndPullGrants,
  validateGrantShape,
} from "./grant";
import {
  initializeReconstruction,
  verifyInheritedHistory,
  verifySeededPrefix,
} from "./history";
import {
  assertKitNoChangeEvidence,
  assertKitNoErrorEvidence,
} from "./kit-evidence";
import {
  assertDisposableOwnedDatabase,
  assertEmptyOwnedDatabase,
  assertLocalConnectionUrl,
  isExpectedPostgresServerVersion,
  type Query,
} from "./local-guard";
import {
  CANONICAL_MIGRATIONS,
  EXPECTED_SQL_0012_SHA256,
  RECOVERY_SOURCE,
  validateOrderedPrefix,
} from "./manifest";
import { migrationTagParts } from "./naming";
import { webRelativeWorkPath } from "./paths";
import { sanitizeDiagnosticText, validateFreshPullArtifacts } from "./pull";
import {
  assertRegisteredAdmission,
  createRegisteredConfig,
} from "./registered";
import { assertExpectedUnion, collectSchemaUnion } from "./schema-union";
import { assertAdditiveSmokeSnapshot } from "./smoke";
import { assertToolchain } from "./toolchain";

function completeRoutineRow(
  overrides: Record<string, unknown> = {},
): CompleteRoutineRow {
  return {
    routine_oid: "1001",
    schema: "public",
    name: "guard",
    kind: "f",
    identity_arguments: "",
    arguments_declaration: "",
    input_argument_count: 0,
    default_argument_count: 0,
    argument_defaults: null,
    argument_types: [],
    return_type: {
      schema: "pg_catalog",
      name: "trigger",
      formatted: "trigger",
    },
    returns_set: false,
    language: "plpgsql",
    definition: "CREATE FUNCTION public.guard() RETURNS trigger ...",
    source: " BEGIN RETURN NEW; END ",
    volatility: "v",
    strict: false,
    security_definer: false,
    leakproof: false,
    parallel_safety: "u",
    cost: 100,
    estimated_rows: 0,
    owner: "recovery",
    acl: null,
    configuration: null,
    coverage_gaps: [],
    ...overrides,
  } as CompleteRoutineRow;
}

function completeTriggerQueryRow(
  routine: CompleteRoutineRow,
): Record<string, unknown> {
  return {
    schema: "public",
    table_name: "items",
    name: "items_guard",
    definition: "CREATE TRIGGER items_guard BEFORE INSERT ON public.items ...",
    enabled: "O",
    trigger_oid: "2001",
    function_oid: routine.routine_oid,
    event_bits: 7,
    internal: false,
    timing: "BEFORE",
    row_level: true,
    on_insert: true,
    on_delete: false,
    on_update: false,
    on_truncate: false,
    update_of_columns: [],
    when_expression_raw: null,
    arguments_hex: "",
    old_transition_table: null,
    new_transition_table: null,
    is_constraint: false,
    deferrable: false,
    initially_deferred: false,
    parent_trigger_oid: null,
    routine_oid: routine.routine_oid,
    routine_schema: routine.schema,
    routine_name: routine.name,
    routine_kind: routine.kind,
    routine_identity_arguments: routine.identity_arguments,
  };
}

function extensionMemberRow(): ExtensionMembershipRow {
  return {
    extension_name: "pgcrypto",
    extension_version: "1.4",
    extension_schema: "public",
    object_class: "pg_proc",
    object_oid: "3001",
    object_subid: 0,
    object_type: "function",
    object_schema: "public",
    object_name: "digest",
    object_identity: "public.digest(pg_catalog.bytea,pg_catalog.text)",
  };
}

function digestRoutineRow(): CompleteRoutineRow {
  return completeRoutineRow({
    routine_oid: "3001",
    name: "digest",
    kind: "f",
    identity_arguments: "bytea, text",
    arguments_declaration: "bytea, text",
    input_argument_count: 2,
    argument_types: [
      {
        position: 1,
        schema: "pg_catalog",
        name: "bytea",
        formatted: "bytea",
        mode: "i",
        argument_name: null,
      },
      {
        position: 2,
        schema: "pg_catalog",
        name: "text",
        formatted: "text",
        mode: "i",
        argument_name: null,
      },
    ],
    return_type: {
      schema: "pg_catalog",
      name: "bytea",
      formatted: "bytea",
    },
    language: "c",
    definition: "CREATE FUNCTION public.digest(bytea, text) ...",
    source: "pg_digest",
  });
}

describe("metadata recovery inputs", () => {
  it("pins the complete canonical SQL sequence and exact reviewed 0012 digest", () => {
    expect(CANONICAL_MIGRATIONS).toHaveLength(13);
    expect(CANONICAL_MIGRATIONS.at(-1)?.[1]).toBe(EXPECTED_SQL_0012_SHA256);
    expect(() => validateOrderedPrefix(13)).not.toThrow();
    expect(() => validateOrderedPrefix(14)).toThrow();
  });

  it("verifies immutable inherited metadata 0000–0002 and all frozen SQL hashes", async () => {
    const webRoot = resolve(import.meta.dirname, "../..");
    const receipts = await verifyInheritedHistory(resolve(webRoot, "drizzle"));
    expect(receipts).toHaveLength(17);
    expect(
      receipts.find(
        ({ path }) =>
          path ===
          "drizzle/0012_billing_resource_allocation_workspace_id_unique.sql",
      )?.sha256,
    ).toBe(EXPECTED_SQL_0012_SHA256);
  });

  it("seeds and verifies only immutable files 0000–0002 in reconstruction output", async () => {
    const webRoot = resolve(import.meta.dirname, "../..");
    await mkdir(join(webRoot, "scripts/recovery/.work"), { recursive: true });
    const scratch = await mkdtemp(
      join(webRoot, "scripts/recovery/.work/seed-test-"),
    );
    const target = join(scratch, "drizzle");
    try {
      await initializeReconstruction(resolve(webRoot, "drizzle"), target);
      expect(await verifySeededPrefix(target)).toHaveLength(7);
      expect(
        (await readdir(target)).filter((file) => file.endsWith(".sql")),
      ).toHaveLength(3);
      expect(await readdir(join(target, "meta"))).toEqual([
        "0000_snapshot.json",
        "0001_snapshot.json",
        "0002_snapshot.json",
        "_journal.json",
      ]);
      await expect(
        readFile(join(scratch, "recovery-input-receipts.json"), "utf8"),
      ).resolves.toContain("0002_identity_foundation.sql");
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it("pins the installed Kit/ORM versions and records Kit driver precedence", async () => {
    const receipt = await assertToolchain(
      resolve(import.meta.dirname, "../.."),
    );
    expect(receipt).toMatchObject({
      drizzleKit: "0.31.11",
      drizzleOrm: "0.44.7",
    });
    expect(["pg", "postgres"]).toContain(receipt.driverResolution);
  });

  it("collects a collision-checked complete module union by qualified identity", () => {
    const inventory = collectSchemaUnion();
    expect(() => assertExpectedUnion(inventory)).not.toThrow();
    expect(inventory.tables).toHaveLength(158);
    expect(inventory.enums).toHaveLength(4);
    expect(inventory.enums.map(({ name }) => name)).toEqual([
      "provisioning_fulfillment_state",
      "provisioning_payment_state",
      "provisioning_platform",
      "provisioning_recovery_state",
    ]);
  });

  it("accepts only the exact local disposable PostgreSQL URL", () => {
    const localName = "slowlane_metadata_prefix_20261026";
    expect(
      assertLocalConnectionUrl(
        `postgres://u:p@127.0.0.1:5432/${localName}`,
        localName,
      ).hostname,
    ).toBe("127.0.0.1");
    expect(() =>
      assertLocalConnectionUrl(`postgres://u:p@127.0.0.1:5432/${localName}`),
    ).not.toThrow();
    expect(() =>
      assertLocalConnectionUrl("postgres://u:p@db.example.com:5432/other"),
    ).toThrow(/host/);
    expect(() =>
      assertLocalConnectionUrl("postgres://u:p@localhost:5432/production"),
    ).toThrow(/reservation set/);
    const strict = (raw: string) =>
      assertLocalConnectionUrl(
        raw,
        localName,
        "127.0.0.1",
        55432,
        "slowlane_test",
      );
    expect(
      strict(`postgresql://slowlane_test:secret@127.0.0.1:55432/${localName}`)
        .protocol,
    ).toBe("postgresql:");
    for (const unsafe of [
      `mysql://slowlane_test:p@127.0.0.1:55432/${localName}`,
      `postgres://slowlane_test:p@127.0.0.1/${localName}`,
      `postgres://slowlane_test:p@127.0.0.1:55432/${localName}?host=remote`,
      `postgres://slowlane_test:p@127.0.0.1:55432/${localName}#fragment`,
      `postgres://slowlane_test:p@127.0.0.1:55432/${localName.replace("_", "%5f")}`,
      `postgres://other:p@127.0.0.1:55432/${localName}`,
      `postgres://slowlane_test:p@127.0.0.1:55433/${localName}`,
      `postgres://slowlane_test:p@localhost:55432/${localName}`,
      `postgres://slowlane_test:p@127.0.0.1:55432/${localName}?port=5432`,
      `postgres://slowlane_test:p@127.0.0.1:55432/${localName}?user=other`,
      `postgres://slowlane_test:p@127.0.0.1:55432/${localName}?dbname=other`,
    ]) {
      expect(() => strict(unsafe)).toThrow();
    }
    expect(isExpectedPostgresServerVersion("18.6", "18.6")).toBe(true);
    expect(isExpectedPostgresServerVersion("18.6 (vendor build)", "18.6")).toBe(
      true,
    );
    expect(isExpectedPostgresServerVersion("18.7", "18.6")).toBe(false);
  });

  it("requires matching database OID, ownership and an empty schema before writes", async () => {
    const rows = [
      [
        {
          name: "slowlane_metadata_prefix_20261026",
          oid: "4321",
          current_user: "recovery",
          owner: "recovery",
        },
      ],
      [{ count: 0 }],
      [{ count: 0 }],
      [{ count: 0 }],
    ];
    const query: Query = async () => rows.shift() ?? [];
    await expect(
      assertDisposableOwnedDatabase(
        query,
        "4321",
        "slowlane_metadata_prefix_20261026",
        "recovery",
      ),
    ).resolves.toMatchObject({ oid: "4321", owner: "recovery" });
    await expect(assertEmptyOwnedDatabase(query)).resolves.toBeUndefined();

    const wrongOid: Query = async () => [
      {
        name: "slowlane_metadata_prefix_20261026",
        oid: "4322",
        current_user: "recovery",
        owner: "recovery",
      },
    ];
    await expect(
      assertDisposableOwnedDatabase(
        wrongOid,
        "4321",
        "slowlane_metadata_prefix_20261026",
        "recovery",
      ),
    ).rejects.toThrow(/OID changed/);
    const notOwned: Query = async () => [
      {
        name: "slowlane_metadata_prefix_20261026",
        oid: "4321",
        current_user: "recovery",
        owner: "postgres",
      },
    ];
    await expect(
      assertDisposableOwnedDatabase(
        notOwned,
        "4321",
        "slowlane_metadata_prefix_20261026",
        "recovery",
      ),
    ).rejects.toThrow(/does not own/);
    const nonempty: Query = async () => [{ count: 1 }];
    await expect(assertEmptyOwnedDatabase(nonempty)).rejects.toThrow(
      /not empty/,
    );
  });

  it("validates a nonsecret root grant against purpose, source, SQL hashes, mode and DB identity", () => {
    const grant = {
      version: 1 as const,
      purpose: "metadata-recovery" as const,
      sourceCommit: RECOVERY_SOURCE,
      harnessCommit: "a".repeat(40),
      canonicalMigrations: Object.fromEntries(CANONICAL_MIGRATIONS),
      allowedModes: ["catalog-controls" as const],
      database: {
        host: "127.0.0.1" as const,
        port: 5432,
        name: "slowlane_metadata_prefix_20261026" as const,
        expectedOid: "4321",
        role: "recovery",
      },
      issuedAt: new Date().toISOString(),
    };
    expect(validateGrantShape(grant, "catalog-controls")).toBe(grant);
    expect(
      assertUrlMatchesGrant(
        "postgres://recovery@127.0.0.1:5432/slowlane_metadata_prefix_20261026",
        grant,
      ).port,
    ).toBe("5432");
    expect(() => validateGrantShape(grant, "registered-fresh")).toThrow(
      /does not allow/,
    );
    expect(() =>
      assertUrlMatchesGrant(
        "postgres://recovery@127.0.0.1:5432/slowlane_metadata_registered_20261026",
        grant,
      ),
    ).toThrow(/database name/);
    expect(() =>
      validateGrantShape(
        { ...grant, sourceCommit: "0".repeat(40) },
        "catalog-controls",
      ),
    ).toThrow(/source commit/);
    expect(() =>
      validateGrantShape(
        { ...grant, canonicalMigrations: {} },
        "catalog-controls",
      ),
    ).toThrow(/hash inventory/);
  });

  it("preflights both replay and pull modes against one exact grant identity", () => {
    const base = {
      version: 1 as const,
      purpose: "metadata-recovery" as const,
      sourceCommit: RECOVERY_SOURCE,
      harnessCommit: "a".repeat(40),
      canonicalMigrations: Object.fromEntries(CANONICAL_MIGRATIONS),
      database: {
        host: "127.0.0.1" as const,
        port: 5432,
        name: "slowlane_metadata_prefix_20261026" as const,
        expectedOid: "4321",
        role: "recovery",
      },
      issuedAt: new Date().toISOString(),
    };
    const modes: Array<"prefix-replay" | "drizzle-pull"> = [
      "prefix-replay",
      "drizzle-pull",
    ];
    const replayGrant = { ...base, allowedModes: modes };
    const pullGrant = { ...base, allowedModes: modes };
    expect(
      preflightReplayAndPullGrants(
        replayGrant,
        pullGrant,
        "postgres://recovery@127.0.0.1:5432/slowlane_metadata_prefix_20261026",
      ),
    ).toMatchObject({ replay: replayGrant, pull: pullGrant });
    expect(() =>
      preflightReplayAndPullGrants(
        replayGrant,
        { ...pullGrant, allowedModes: ["registered-fresh"] },
        "postgres://recovery@127.0.0.1:5432/slowlane_metadata_prefix_20261026",
      ),
    ).toThrow(/does not allow mode/);
    expect(() =>
      preflightReplayAndPullGrants(
        replayGrant,
        {
          ...pullGrant,
          database: { ...pullGrant.database, expectedOid: "4322" },
        },
        "postgres://recovery@127.0.0.1:5432/slowlane_metadata_prefix_20261026",
      ),
    ).toThrow(/same source, hashes, database, OID and role/);
    expect(() =>
      assertSameGrantedDatabase(replayGrant, {
        ...pullGrant,
        harnessCommit: "b".repeat(40),
      }),
    ).toThrow(/same source, hashes, database/);
    expect(() =>
      validateGrantShape(
        { ...base, allowedModes: ["catalog-controls", "prefix-replay"] },
        "prefix-replay",
      ),
    ).toThrow(/only catalog-controls/);
  });

  it("uses Kit's numeric prefix plus canonical suffix and accepts only explicit no-op evidence", () => {
    expect(migrationTagParts("0003_brand.sql")).toEqual({
      index: 3,
      tag: "0003_brand",
      suffix: "brand",
    });
    expect(() => migrationTagParts("brand.sql")).toThrow(/malformed/);
    expect(() =>
      assertKitNoChangeEvidence("No schema changes, nothing to migrate", ""),
    ).not.toThrow();
    expect(() =>
      assertKitNoChangeEvidence(
        "No schema changes, nothing to migrate",
        "Error: schema loader failed",
      ),
    ).toThrow(/error evidence/);
    expect(() =>
      assertKitNoChangeEvidence("", "Error: caught but exit 0"),
    ).toThrow(/error evidence/);
    expect(() => assertKitNoChangeEvidence("", "")).toThrow(/success marker/);
  });

  it("rejects captured generation errors even when Kit appended a valid migration", () => {
    expect(() =>
      assertKitNoErrorEvidence("0003_smoke.sql created", ""),
    ).not.toThrow();
    expect(() =>
      assertKitNoErrorEvidence(
        "0003_smoke.sql created\nError: caught during generation",
        "",
      ),
    ).toThrow(/error evidence/);
    expect(() =>
      assertKitNoErrorEvidence(
        "0003_smoke.sql created",
        "Interactive prompts require a TTY terminal",
      ),
    ).toThrow(/error evidence/);
  });

  it("asserts the unsupported initially-deferred Publishing credential FK exactly", () => {
    const inventory = {
      constraints: [
        {
          schema: "public",
          table_name: "publishing_accounts",
          name: "publishing_accounts_credential_fk",
          kind: "f",
          columns: ["workspace_id", "credential_id"],
          target: "public.publishing_credential_vault",
          target_columns: ["workspace_id", "id"],
          update_action: "a",
          delete_action: "a",
          match_type: "s",
          deferrable: true,
          initially_deferred: true,
          validated: true,
        },
      ],
    } as unknown as CatalogInventory;
    expect(() => assertCredentialFkSemantics(inventory)).not.toThrow();
    inventory.constraints[0].initially_deferred = false;
    expect(() => assertCredentialFkSemantics(inventory)).toThrow(
      /semantics differ/,
    );
    expect(UNSUPPORTED_SEMANTICS).toHaveLength(2);
    expect(UNSUPPORTED_SEMANTICS[1].migration).toBe("0007_publishing.sql");
  });

  it("validates the grant-bound catalog control assertions without database access", () => {
    const inventory = {
      tablesAndColumns: [
        ...[
          "source_a",
          "source_b",
          "sequence_control",
          "exclusion_control",
        ].map((name) => ({ schema: "metadata_control", name, kind: "r" })),
        ...[
          { column_name: "tenant_id", ordinal: 1, not_null: true },
          { column_name: "code", ordinal: 2, not_null: true },
          { column_name: "external_code", ordinal: 3, not_null: true },
          {
            column_name: "payload",
            ordinal: 4,
            not_null: false,
            default_expr: "'seed'::text",
          },
          {
            column_name: "status",
            ordinal: 5,
            not_null: true,
            type: "metadata_control.control_status",
            default_expr: "'queued'::metadata_control.control_status",
          },
        ].map((column) => ({
          schema: "metadata_control",
          name: "target",
          kind: "r",
          ...column,
        })),
      ],
      enums: [
        {
          schema: "metadata_control",
          name: "control_status",
          values: ["queued", "running", "done"],
        },
      ],
      constraints: [
        ...["source_a_target_fk", "source_b_target_fk"].map((name) => ({
          schema: "metadata_control",
          table_name: name.startsWith("source_a") ? "source_a" : "source_b",
          name,
          kind: "f",
          columns: ["tenant_id", "target_code"],
          target: "metadata_control.target",
          target_columns: ["tenant_id", "external_code"],
          validated: true,
          deferrable: name.startsWith("source_a"),
          initially_deferred: name.startsWith("source_a"),
          update_action: name.startsWith("source_a") ? "c" : "a",
          delete_action: name.startsWith("source_b") ? "c" : "a",
        })),
        {
          schema: "metadata_control",
          table_name: "sequence_control",
          name: "observed_not_null_control",
          kind: "n",
        },
      ],
      indexes: [
        {
          schema: "metadata_control",
          name: "target_pk",
          owned_by_constraint: "target_pk",
        },
        {
          schema: "metadata_control",
          name: "target_tenant_external_code_uq",
          owned_by_constraint: "target_tenant_external_code_uq",
        },
        {
          schema: "metadata_control",
          name: "mixed_flags_idx",
          key_elements: [
            { column: "tenant_id", descending: false, nulls_first: true },
            { column: "code", descending: true, nulls_first: false },
          ],
          included_columns: [{ column: "payload" }],
        },
        {
          schema: "metadata_control",
          name: "expression_partial_idx",
          expressions: "lower(code)",
          predicate: "payload IS NOT NULL",
          key_elements: [{ expression: "lower(code)" }],
        },
        {
          schema: "metadata_control",
          name: "exclusion_range_control",
          method: "gist",
          owned_by_constraint: "exclusion_range_control",
        },
      ],
      sequences: [
        {
          schema: "metadata_control",
          name: "sequence_control_serial_id_seq",
          owned_table: "sequence_control",
          owned_column: "serial_id",
        },
        {
          schema: "metadata_control",
          name: "sequence_control_identity_id_seq",
          owned_table: "sequence_control",
          owned_column: "identity_id",
        },
      ],
    } as unknown as CatalogInventory;
    const evidence = assertCatalogControlEvidence(inventory);
    expect(evidence.observedNotNullConstraintRows).toBe(1);
    expect(evidence.assertions).toContain(
      "mixed index ordering, NULL flags, and included columns",
    );
    expect(CATALOG_CONTROL_FIXTURE.join("\n")).not.toContain(
      "CREATE EXTENSION",
    );
    expect(CATALOG_CONTROL_FIXTURE.join("\n")).toContain("INCLUDE (payload)");
    expect(CATALOG_CONTROL_FIXTURE.join("\n")).toContain("lower(code)");
    expect(CATALOG_CONTROL_FIXTURE.join("\n")).toContain(
      'CREATE INDEX "mixed_flags_idx" ON "{{schema}}"."target"',
    );
    expect(CATALOG_CONTROL_FIXTURE.join("\n")).not.toContain(
      'CREATE INDEX "{{schema}}"."mixed_flags_idx"',
    );
  });

  it("validates standalone installed-pull artifacts and sanitizes captured output", () => {
    const tag = "0000_fresh_control";
    const files = [
      "schema.ts",
      "relations.ts",
      "meta/_journal.json",
      "meta/0000_snapshot.json",
      `${tag}.sql`,
    ].map((path) => ({ path, sha256: "a".repeat(64) }));
    const snapshot = {
      id: "tool-root-id",
      prevId: "",
      version: "7",
      dialect: "postgresql",
      tables: {
        "public.users": {
          name: "users",
          schema: "",
          columns: {
            id: {
              name: "id",
              type: "uuid",
              primaryKey: true,
              notNull: true,
            },
          },
          indexes: {},
          foreignKeys: {},
          compositePrimaryKeys: {},
          uniqueConstraints: {},
          policies: {},
          checkConstraints: {},
          isRLSEnabled: false,
        },
      },
      enums: {},
      schemas: {},
      sequences: {},
      roles: {},
      policies: {},
      views: {},
      _meta: { columns: {}, schemas: {}, tables: {} },
    };
    const journal = {
      version: "7",
      dialect: "postgresql",
      entries: [{ idx: 0, version: "7", when: 100, tag, breakpoints: true }],
    };
    expect(() =>
      validateFreshPullArtifacts(
        files,
        snapshot,
        journal,
        "export const users = {};",
        "export {};",
      ),
    ).not.toThrow();
    expect(() =>
      validateFreshPullArtifacts(
        files.filter(({ path }) => path !== `${tag}.sql`),
        snapshot,
        journal,
        "export const users = {};",
        "export {};",
      ),
    ).toThrow(/does not refer/);
    expect(() =>
      validateFreshPullArtifacts(
        files,
        { ...snapshot, dialect: "mysql" },
        journal,
        "schema",
        "relations",
      ),
    ).toThrow(/invalid PostgreSQL v7 shape/);
    expect(
      sanitizeDiagnosticText(
        "Error connecting postgres://secret:pw@127.0.0.1:55432/db password=pw",
      ),
    ).toBe("Error connecting [redacted PostgreSQL URL] password=[redacted]");
  });

  it("asserts the inherited Identity owner-membership deferrability from prefix 0002", () => {
    const inventory = {
      constraints: [
        {
          schema: "public",
          table_name: "identity_workspaces",
          name: "identity_workspaces_owner_membership_fk",
          kind: "f",
          columns: ["id", "owner_user_id"],
          target: "public.identity_memberships",
          target_columns: ["workspace_id", "user_id"],
          update_action: "a",
          delete_action: "a",
          match_type: "s",
          deferrable: true,
          initially_deferred: true,
          validated: true,
        },
      ],
    } as unknown as CatalogInventory;
    expect(() => assertUnsupportedSemanticsThrough(inventory, 1)).not.toThrow();
    expect(() => assertUnsupportedSemanticsThrough(inventory, 2)).not.toThrow();
    expect(() =>
      assertIdentityOwnerMembershipFkSemantics(inventory),
    ).not.toThrow();
    inventory.constraints[0].deferrable = false;
    expect(() => assertUnsupportedSemanticsThrough(inventory, 2)).toThrow(
      /semantics differ/,
    );
    expect(UNSUPPORTED_SEMANTICS[0]).toMatchObject({
      migration: "0002_identity_foundation.sql",
      object:
        "public.identity_workspaces.identity_workspaces_owner_membership_fk",
    });
    expect(UNSUPPORTED_SEMANTICS[0].behavioralProbe).toContain(
      "commit failure",
    );
  });

  it("compares application catalog evidence while validating infrastructure separately", () => {
    const base = {
      schemas: [],
      drizzleInfrastructure: [],
      tablesAndColumns: [{ schema: "public", name: "kept", kind: "r" }],
      enums: [],
      userTypes: [],
      constraints: [],
      indexes: [],
      sequences: [],
      views: [],
      policies: [],
      triggers: [],
      extensions: [],
    } as unknown as CatalogInventory;
    const withLedger = {
      ...base,
      drizzleInfrastructure: [
        { kind: "r", name: "__drizzle_migrations", owner_reference: null },
        {
          kind: "S",
          name: "__drizzle_migrations_id_seq",
          owner_reference: "drizzle.__drizzle_migrations.id",
        },
        {
          kind: "i",
          name: "__drizzle_migrations_pkey",
          owner_reference: "drizzle.__drizzle_migrations",
        },
      ],
    } as CatalogInventory;
    expect(catalogsMatchApplicationObjects(base, withLedger)).toBe(true);
    expect(
      catalogsMatchApplicationObjects(
        {
          ...base,
          tablesAndColumns: [],
        } as CatalogInventory,
        withLedger,
      ),
    ).toBe(false);
    expect(
      catalogsMatchApplicationObjects(base, {
        ...base,
        tablesAndColumns: [
          ...base.tablesAndColumns,
          { schema: "public", name: "unexpected", kind: "r" },
        ],
      } as CatalogInventory),
    ).toBe(false);
    expect(() =>
      catalogsMatchApplicationObjects(base, {
        ...base,
        drizzleInfrastructure: [
          { kind: "r", name: "unexpected", owner_reference: null },
        ],
      } as CatalogInventory),
    ).toThrow(/Unexpected objects/);
  });

  it("keeps the legacy capture shape unchanged and captures V2 sections separately", async () => {
    const legacy = await captureCatalog(async () => []);
    expect(legacy).not.toHaveProperty("routines");
    expect(legacy).not.toHaveProperty("extensionMembership");
    expect(legacy).not.toHaveProperty("formatVersion");
    expect(Object.keys(legacy)).toHaveLength(12);

    const routine = completeRoutineRow();
    const digest = digestRoutineRow();
    const triggerRow = completeTriggerQueryRow(routine);
    const membership = extensionMemberRow();
    const calls: string[] = [];
    // Query results here are injected fixtures; assertions cover capture routing and SQL text, not PostgreSQL execution.
    const query: Query = async (sql) => {
      calls.push(sql);
      if (sql.includes("recovery:complete-catalog-v2:routines"))
        return [routine, digest];
      if (sql.includes("recovery:complete-catalog-v2:extension-membership"))
        return [membership];
      if (sql.includes("recovery:complete-catalog-v2:triggers"))
        return [triggerRow];
      if (sql.includes("SELECT e.extname AS name"))
        return [{ name: "pgcrypto", version: "1.4", schema: "public" }];
      return [];
    };
    const complete = await captureCompleteCatalog(query);
    expect(complete.formatVersion).toBe(2);
    expect(calls).toHaveLength(15);
    expect(
      calls
        .slice(-3)
        .map((sql) => sql.match(/recovery:complete-catalog-v2:[\w-]+/)?.[0]),
    ).toEqual([
      "recovery:complete-catalog-v2:routines",
      "recovery:complete-catalog-v2:extension-membership",
      "recovery:complete-catalog-v2:triggers",
    ]);
    expect(complete.sections.triggers[0]?.routine).toBe(
      complete.sections.routines[0],
    );
    expect(complete.sections.extensionMembership).toEqual([membership]);
    expect(() => assertCompleteCatalogV2(complete)).not.toThrow();
    expect(() =>
      assertCompleteCatalogV2(JSON.parse(JSON.stringify(complete))),
    ).not.toThrow();
    expect(calls.at(-3)).toContain(
      "n.nspname NOT IN ('pg_catalog', 'information_schema', 'drizzle')",
    );
    expect(calls.at(-3)).toContain("n.nspname NOT LIKE 'pg_temp_%'");
    const membershipSql = calls.at(-2);
    if (!membershipSql)
      throw new Error("Expected the extension membership capture query");
    expect(membershipSql).toMatch(
      /CASE WHEN dependency\.classid = 'pg_proc'::regclass\s+THEN routine_ns\.nspname ELSE identified\.schema\s+END AS object_schema/,
    );
    expect(membershipSql).toMatch(
      /CASE WHEN dependency\.classid = 'pg_proc'::regclass\s+THEN routine\.proname ELSE identified\.name\s+END AS object_name/,
    );
    expect(membershipSql).toMatch(
      /LEFT JOIN pg_proc routine\s+ON dependency\.classid = 'pg_proc'::regclass\s+AND routine\.oid = dependency\.objid/,
    );
    expect(membershipSql).toContain(
      "LEFT JOIN pg_namespace routine_ns ON routine_ns.oid = routine.pronamespace",
    );
    expect(membershipSql).toContain("identified.type AS object_type");
    expect(membershipSql).toContain("identified.identity AS object_identity");
    expect(calls.at(-1)).toContain("t.tgqual::text AS when_expression_raw");
    expect(calls.at(-1)).not.toContain("pg_get_expr(t.tgqual");
  });

  it("rejects missing V2 evidence, unresolved members, and unjoined trigger routines", async () => {
    const routine = completeRoutineRow();
    const digest = digestRoutineRow();
    const triggerRow = completeTriggerQueryRow(routine);
    const queryRows: Query = async (sql) => {
      if (sql.includes("recovery:complete-catalog-v2:routines"))
        return [routine, digest];
      if (sql.includes("recovery:complete-catalog-v2:extension-membership"))
        return [extensionMemberRow()];
      if (sql.includes("recovery:complete-catalog-v2:triggers"))
        return [triggerRow];
      if (sql.includes("SELECT e.extname AS name"))
        return [{ name: "pgcrypto", version: "1.4", schema: "public" }];
      return [];
    };
    const captured = await captureCompleteCatalog(queryRows);
    const missingSection = structuredClone(captured) as unknown as {
      formatVersion: number;
      sections: Record<string, unknown>;
    };
    delete missingSection.sections.routines;
    expect(() => assertCompleteCatalogV2(missingSection)).toThrow(
      /missing or unknown sections/,
    );
    expect(() =>
      assertCompleteCatalogV2({ ...captured, formatVersion: 1 }),
    ).toThrow(/formatVersion 2/);

    const unresolved = structuredClone(captured) as CompleteCatalogInventoryV2;
    const unresolvedMember = unresolved.sections.extensionMembership[0];
    if (!unresolvedMember)
      throw new Error("Expected extension membership fixture row");
    unresolvedMember.object_identity = null as unknown as string;
    expect(() => assertCompleteCatalogV2(unresolved)).toThrow(
      /member identity is unresolved/,
    );

    const wrongMemberOid = structuredClone(captured);
    const wrongOidMember = wrongMemberOid.sections.extensionMembership[0];
    if (!wrongOidMember)
      throw new Error("Expected extension membership fixture row");
    wrongOidMember.object_oid = "9999";
    expect(() => assertCompleteCatalogV2(wrongMemberOid)).toThrow(
      /does not resolve to its captured pg_proc row/,
    );

    const wrongMemberSchema = structuredClone(captured);
    const wrongSchemaMember = wrongMemberSchema.sections.extensionMembership[0];
    if (!wrongSchemaMember)
      throw new Error("Expected extension membership fixture row");
    wrongSchemaMember.object_schema = "other_schema";
    expect(() => assertCompleteCatalogV2(wrongMemberSchema)).toThrow(
      /does not resolve to its captured pg_proc row/,
    );

    const wrongMemberName = structuredClone(captured);
    const wrongNameMember = wrongMemberName.sections.extensionMembership[0];
    if (!wrongNameMember)
      throw new Error("Expected extension membership fixture row");
    wrongNameMember.object_name = "other_name";
    expect(() => assertCompleteCatalogV2(wrongMemberName)).toThrow(
      /does not resolve to its captured pg_proc row/,
    );

    const missingMemberRoutine = structuredClone(captured);
    missingMemberRoutine.sections.routines = [routine];
    expect(() => assertCompleteCatalogV2(missingMemberRoutine)).toThrow(
      /does not resolve to its captured pg_proc row/,
    );

    const duplicateTrigger = structuredClone(captured);
    const firstTrigger = duplicateTrigger.sections.triggers[0];
    if (!firstTrigger)
      throw new Error("Expected trigger fixture row for duplicate test");
    duplicateTrigger.sections.triggers.push({ ...firstTrigger });
    expect(() => assertCompleteCatalogV2(duplicateTrigger)).toThrow(
      /duplicate trigger identity/,
    );

    const wrongExtensionIdentity = structuredClone(captured);
    const wrongExtension = wrongExtensionIdentity.sections.extensions[0];
    if (!wrongExtension)
      throw new Error("Expected extension fixture row for mismatch test");
    wrongExtension.version = "0.0";
    expect(() => assertCompleteCatalogV2(wrongExtensionIdentity)).toThrow(
      /extension identity is missing or ambiguous/,
    );

    const conflictingExtensionRows = structuredClone(captured);
    conflictingExtensionRows.sections.extensions.push({
      name: "pgcrypto",
      version: "2.0",
      schema: "different_schema",
    });
    expect(() => assertCompleteCatalogV2(conflictingExtensionRows)).toThrow(
      /duplicate extension identity: pgcrypto/,
    );

    const contradictoryMemberHandle = structuredClone(captured);
    const originalMember =
      contradictoryMemberHandle.sections.extensionMembership[0];
    if (!originalMember)
      throw new Error("Expected extension membership fixture row");
    contradictoryMemberHandle.sections.extensionMembership.push({
      ...originalMember,
      object_identity: "public.other_function()",
    });
    expect(() => assertCompleteCatalogV2(contradictoryMemberHandle)).toThrow(
      /duplicate or contradictory extension member handle/,
    );

    const crossExtensionHandle = structuredClone(captured);
    crossExtensionHandle.sections.extensions.push({
      name: "other_extension",
      version: "1.0",
      schema: "public",
    });
    const pgcryptoMember = crossExtensionHandle.sections.extensionMembership[0];
    if (!pgcryptoMember)
      throw new Error("Expected extension member for ownership mutation");
    crossExtensionHandle.sections.extensionMembership.push({
      ...pgcryptoMember,
      extension_name: "other_extension",
      extension_version: "1.0",
    });
    expect(() => assertCompleteCatalogV2(crossExtensionHandle)).toThrow(
      /duplicate or contradictory extension member handle/,
    );

    const unexpectedArgumentField = structuredClone(captured);
    const argumentRoutine = unexpectedArgumentField.sections.routines[0];
    if (!argumentRoutine)
      throw new Error("Expected routine fixture row for argument mutation");
    const rawArgumentRoutine = argumentRoutine as Record<string, unknown>;
    rawArgumentRoutine.argument_types = [
      {
        position: 1,
        schema: "pg_catalog",
        name: "text",
        formatted: "text",
        mode: "i",
        argument_name: "value",
      },
    ];
    const nestedArgument = (
      rawArgumentRoutine.argument_types as Record<string, unknown>[]
    )[0];
    if (!nestedArgument)
      throw new Error("Expected nested routine argument fixture");
    nestedArgument.invented_catalog_fact = true;
    expect(() => assertCompleteCatalogV2(unexpectedArgumentField)).toThrow(
      /routine row is malformed/,
    );

    const unexpectedReturnField = structuredClone(captured);
    const returnRoutine = unexpectedReturnField.sections.routines[0];
    if (!returnRoutine)
      throw new Error("Expected routine fixture row for return mutation");
    const nestedReturn = returnRoutine.return_type as unknown as Record<
      string,
      unknown
    >;
    nestedReturn.invented_catalog_fact = true;
    expect(() => assertCompleteCatalogV2(unexpectedReturnField)).toThrow(
      /routine row is malformed/,
    );

    const missingRoutine: Query = async (sql) => {
      if (sql.includes("recovery:complete-catalog-v2:routines")) return [];
      if (sql.includes("recovery:complete-catalog-v2:triggers"))
        return [triggerRow];
      return [];
    };
    await expect(captureCompleteCatalog(missingRoutine)).rejects.toThrow(
      /target is absent from routine inventory/,
    );

    const permissionDenied: Query = async (sql) => {
      if (sql.includes("recovery:complete-catalog-v2:extension-membership"))
        throw new Error("permission denied for pg_depend");
      return [];
    };
    await expect(captureCompleteCatalog(permissionDenied)).rejects.toThrow(
      /permission denied/,
    );
  });

  it("retains aggregate routine coverage gaps instead of inventing a definition", () => {
    const aggregate = completeRoutineRow({
      kind: "a",
      definition: null,
      coverage_gaps: [
        "aggregate definition is not exposed by pg_get_functiondef",
      ],
    });
    const inventory: CompleteCatalogInventoryV2 = {
      formatVersion: 2,
      sections: {
        schemas: [],
        drizzleInfrastructure: [],
        tablesAndColumns: [],
        enums: [],
        userTypes: [],
        constraints: [],
        indexes: [],
        sequences: [],
        views: [],
        policies: [],
        triggers: [],
        extensions: [],
        routines: [aggregate],
        extensionMembership: [],
      },
    };
    expect(() => assertCompleteCatalogV2(inventory)).not.toThrow();
    const noGap = structuredClone(inventory);
    const noGapAggregate = noGap.sections.routines[0];
    if (!noGapAggregate) throw new Error("Expected aggregate fixture row");
    noGapAggregate.coverage_gaps = [];
    expect(() => assertCompleteCatalogV2(noGap)).toThrow(
      /aggregate routine lacks an explicit coverage gap/,
    );
  });

  it("declares only inert future SQL fixtures and keeps mock controls separate from database truth", () => {
    expect(CATALOG_V2_CONTROL_FIXTURE_SQL).toContainEqual(
      expect.stringContaining("CREATE OR REPLACE FUNCTION"),
    );
    expect(CATALOG_V2_CONTROL_FIXTURE_SQL).toContainEqual(
      expect.stringContaining("ENABLE REPLICA TRIGGER"),
    );
    expect(
      CATALOG_V2_CONTROL_FIXTURE_SQL.some((statement) =>
        statement.includes("CREATE EXTENSION"),
      ),
    ).toBe(false);
  });

  it("checks synthetic V2 overload, trigger, body, and extension membership controls only", () => {
    const schemaA = "metadata_control_a";
    const schemaB = "metadata_control_b";
    const sameNameIntegerA = completeRoutineRow({
      routine_oid: "4101",
      schema: schemaA,
      name: "same_name",
      identity_arguments: "integer",
      arguments_declaration: "integer",
      input_argument_count: 1,
      argument_types: [
        {
          position: 1,
          schema: "pg_catalog",
          name: "int4",
          formatted: "integer",
          mode: "i",
          argument_name: null,
        },
      ],
      return_type: {
        schema: "pg_catalog",
        name: "int4",
        formatted: "integer",
      },
      language: "sql",
      definition: "CREATE FUNCTION metadata_control_a.same_name(integer) ...",
      source: " SELECT $1 ",
    });
    const sameNameTextA = completeRoutineRow({
      ...sameNameIntegerA,
      routine_oid: "4102",
      identity_arguments: "text",
      arguments_declaration: "text",
      argument_types: [
        {
          position: 1,
          schema: "pg_catalog",
          name: "text",
          formatted: "text",
          mode: "i",
          argument_name: null,
        },
      ],
      return_type: { schema: "pg_catalog", name: "text", formatted: "text" },
    });
    const sameNameB = completeRoutineRow({
      ...sameNameIntegerA,
      routine_oid: "4103",
      schema: schemaB,
    });
    const bodyControl = completeRoutineRow({
      routine_oid: "4104",
      schema: schemaA,
      name: "body_control",
      source: " BEGIN RAISE EXCEPTION 'changed body'; END ",
    });
    const bodyControlB = completeRoutineRow({
      routine_oid: "4107",
      schema: schemaB,
      name: "body_control",
    });
    const guarded = completeRoutineRow({
      routine_oid: "4105",
      schema: schemaA,
      name: "guarded",
      security_definer: true,
      configuration: ["search_path=pg_catalog"],
      volatility: "v",
      strict: true,
    });
    const lookalike = completeRoutineRow({
      routine_oid: "4106",
      schema: schemaA,
      name: "digest",
      identity_arguments: "bytea, text",
    });
    const trigger = {
      ...completeTriggerQueryRow(bodyControl),
      schema: schemaA,
      table_name: "trigger_target",
      name: "target_capture",
      enabled: "R",
      event_bits: 19,
      timing: "BEFORE",
      on_insert: false,
      on_update: true,
      update_of_columns: ["payload"],
      when_expression_raw: "{RAW WHEN NODE TREE}",
      definition:
        'CREATE TRIGGER "target_capture" BEFORE UPDATE OF payload ON "metadata_control_a"."trigger_target" FOR EACH ROW WHEN ((payload IS NOT NULL)) EXECUTE FUNCTION "metadata_control_a"."body_control"();',
      routine_schema: schemaA,
      routine_name: "body_control",
      routine: bodyControl,
    } as unknown as CompleteTriggerRow;
    const inventory: CompleteCatalogInventoryV2 = {
      formatVersion: 2,
      sections: {
        schemas: [],
        drizzleInfrastructure: [],
        tablesAndColumns: [],
        enums: [],
        userTypes: [],
        constraints: [],
        indexes: [],
        sequences: [],
        views: [],
        policies: [],
        triggers: [trigger],
        routines: [
          sameNameIntegerA,
          sameNameTextA,
          sameNameB,
          bodyControl,
          bodyControlB,
          guarded,
          lookalike,
          digestRoutineRow(),
        ],
        extensions: [{ name: "pgcrypto", version: "1.4", schema: "public" }],
        extensionMembership: [extensionMemberRow()],
      },
    };
    const result = assertCompleteCatalogControlEvidence(inventory);
    expect(result.assertions).toHaveLength(4);
    expect(result.observed.routines).toHaveLength(8);

    const oldDigestDisplayIdentity = structuredClone(inventory);
    const oldDigestMember =
      oldDigestDisplayIdentity.sections.extensionMembership.find(
        (row) =>
          row.extension_name === "pgcrypto" &&
          row.object_class === "pg_proc" &&
          row.object_name === "digest",
      );
    if (!oldDigestMember)
      throw new Error("Expected pgcrypto digest membership fixture");
    oldDigestMember.object_identity = "public.digest(bytea, text)";
    expect(() =>
      assertCompleteCatalogControlEvidence(oldDigestDisplayIdentity),
    ).toThrow(/qualified extension member identity/);

    const changedBody = structuredClone(inventory);
    const bodyRow = changedBody.sections.routines.find(
      (row) => row.schema === schemaA && row.name === "body_control",
    );
    const triggerBody = changedBody.sections.triggers[0]?.routine;
    if (!bodyRow || !triggerBody)
      throw new Error("Expected body and trigger fixture rows");
    bodyRow.source = " BEGIN RETURN NEW; END ";
    triggerBody.source = bodyRow.source;
    expect(() => assertCompleteCatalogControlEvidence(changedBody)).toThrow(
      /same-signature body change/,
    );

    const wrongQualifiedTarget = structuredClone(inventory);
    const wrongTrigger = wrongQualifiedTarget.sections.triggers[0];
    if (!wrongTrigger) throw new Error("Expected qualified trigger fixture");
    wrongQualifiedTarget.sections.triggers[0] = {
      ...wrongTrigger,
      routine_oid: bodyControlB.routine_oid,
      function_oid: bodyControlB.routine_oid,
      routine_schema: schemaB,
      routine_name: "body_control",
      routine_kind: "f",
      routine_identity_arguments: "",
      routine: bodyControlB,
    };
    expect(() =>
      assertCompleteCatalogControlEvidence(wrongQualifiedTarget),
    ).toThrow(/exact qualified function schema/);

    const changedColumns = structuredClone(inventory);
    const changedTrigger = changedColumns.sections.triggers[0];
    if (!changedTrigger) throw new Error("Expected trigger control fixture");
    changedTrigger.update_of_columns = ["changed_column"];
    expect(() => assertCompleteCatalogControlEvidence(changedColumns)).toThrow(
      /ordered UPDATE OF columns/,
    );

    const wrongDependencyClass = structuredClone(inventory);
    const membership = wrongDependencyClass.sections.extensionMembership[0];
    if (!membership) throw new Error("Expected extension membership fixture");
    membership.object_class = "pg_class";
    expect(() =>
      assertCompleteCatalogControlEvidence(wrongDependencyClass),
    ).toThrow(/qualified extension member identity/);

    const lookalikeMembership = structuredClone(inventory);
    const lookalikeMember = lookalikeMembership.sections.extensionMembership[0];
    if (!lookalikeMember)
      throw new Error("Expected extension membership fixture");
    lookalikeMember.object_schema = schemaA;
    lookalikeMember.object_identity = `${schemaA}.digest(bytea, text)`;
    expect(() =>
      assertCompleteCatalogControlEvidence(lookalikeMembership),
    ).toThrow(/does not resolve to its captured pg_proc row/);
  });

  it("records a missing diagnostic baseline without masking the original failure", () => {
    const originalFailure =
      "Could not capture the pre-control database baseline";
    const receipt = {
      baselineBeforeSha256: optionalDiagnosticHash(undefined),
      baselineAfterSha256: optionalDiagnosticHash(undefined),
      controlFailure: originalFailure,
    };
    expect(receipt).toEqual({
      baselineBeforeSha256: null,
      baselineAfterSha256: null,
      controlFailure: originalFailure,
    });
    expect(optionalDiagnosticHash({ baseline: [] })).toMatch(/^[0-9a-f]{64}$/);
  });

  it("requires the smoke snapshot to preserve seeded tables and add exactly one table", () => {
    const seed = {
      tables: {
        "public.users": { name: "users" },
        "public.identity": { name: "identity" },
      },
      enums: {},
    };
    const generated = {
      tables: {
        ...seed.tables,
        "public.recovery_smoke_rows": { name: "recovery_smoke_rows" },
      },
      enums: {},
    };
    expect(() => assertAdditiveSmokeSnapshot(seed, generated)).not.toThrow();
    expect(() =>
      assertAdditiveSmokeSnapshot(seed, {
        tables: {
          "public.recovery_smoke_rows": { name: "recovery_smoke_rows" },
        },
        enums: {},
      }),
    ).toThrow(/retain all seeded tables/);
    expect(() =>
      assertAdditiveSmokeSnapshot(seed, {
        tables: {
          ...generated.tables,
          "public.another_extra": { name: "another_extra" },
        },
        enums: {},
      }),
    ).toThrow(/retain all seeded tables/);
  });

  it("compares qualified catalog table identities and ordered enum values to the source union", () => {
    const inventory = {
      tablesAndColumns: [
        { schema: "public", name: "one", kind: "r" },
        { schema: "public", name: "one", kind: "r" },
      ],
      enums: [{ schema: "public", name: "status", values: ["queued", "done"] }],
    } as unknown as CatalogInventory;
    expect(() =>
      assertCatalogMatchesUnion(
        inventory,
        [{ schema: "public", name: "one" }],
        [{ name: "status", values: ["queued", "done"] }],
      ),
    ).not.toThrow();
    expect(() =>
      assertCatalogMatchesUnion(
        inventory,
        [
          { schema: "public", name: "one" },
          { schema: "public", name: "missing" },
        ],
        [{ name: "status", values: ["queued", "done"] }],
      ),
    ).toThrow(/table identity mismatch/);
    expect(() =>
      assertCatalogMatchesUnion(
        inventory,
        [{ schema: "public", name: "one" }],
        [{ name: "status", values: ["done", "queued"] }],
      ),
    ).toThrow(/enum identity or value-order mismatch/);
  });

  it("excludes only the exact owned Drizzle ledger table, sequence and primary key", () => {
    const inventory = {
      drizzleInfrastructure: [
        { kind: "r", name: "__drizzle_migrations", owner_reference: null },
        {
          kind: "S",
          name: "__drizzle_migrations_id_seq",
          owner_reference: "drizzle.__drizzle_migrations.id",
        },
        {
          kind: "i",
          name: "__drizzle_migrations_pkey",
          owner_reference: "drizzle.__drizzle_migrations",
        },
      ],
    } as unknown as CatalogInventory;
    expect(() => assertDrizzleInfrastructure(inventory)).not.toThrow();
    inventory.drizzleInfrastructure.push({
      kind: "r",
      name: "unreviewed",
      owner_reference: null,
    });
    expect(() => assertDrizzleInfrastructure(inventory)).toThrow(
      /Unexpected objects/,
    );
  });

  it("blocks registered migrations before grant loading or database access", async () => {
    await expect(
      import("./registered").then(({ registeredFresh }) =>
        registeredFresh({
          grantFile: "/not-a-grant",
          webRoot: "/not-a-project",
          drizzleRoot: "/not-a-history",
          catalogRoot: "/not-a-catalog",
          finalPrefixCatalogFile: "/not-a-prefix",
          outputRoot: "/not-an-output",
        }),
      ),
    ).rejects.toThrow(
      /NOT ADMITTED.*snapshot-to-catalog.*deferred-constraint.*partial-failure/,
    );
    expect(() => assertRegisteredAdmission()).toThrow(/NOT ADMITTED/);
  });

  it("derives tool configs from unique run paths inside ignored work", async () => {
    const webRoot = resolve(import.meta.dirname, "../..");
    await mkdir(join(webRoot, "scripts/recovery/.work"), { recursive: true });
    const scratch = await mkdtemp(
      join(webRoot, "scripts/recovery/.work/config-test-"),
    );
    const drizzleRoot = join(scratch, "candidate", "drizzle");
    try {
      const first = await createRegisteredConfig(
        webRoot,
        drizzleRoot,
        "registered-upgrade",
      );
      const second = await createRegisteredConfig(
        webRoot,
        drizzleRoot,
        "registered-upgrade",
      );
      expect(first.configPath).not.toBe(second.configPath);
      expect(first.configArg).toContain(
        "scripts/recovery/.work/configs/registered-upgrade-",
      );
      expect(await readFile(first.configPath, "utf8")).toContain(
        webRelativeWorkPath(webRoot, drizzleRoot),
      );
      expect(await readFile(first.configPath, "utf8")).toContain(
        "SLOWLANE_METADATA_DATABASE_URL",
      );
      await rm(first.directory, { recursive: true, force: true });
      await rm(second.directory, { recursive: true, force: true });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
});
