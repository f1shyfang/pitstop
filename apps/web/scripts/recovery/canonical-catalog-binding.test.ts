import { describe, expect, it } from "vitest";
import {
  assertExactCatalogProjection,
  catalogProjection,
  SUPPLEMENTAL_CATALOG_SQL,
  type SupplementalCatalogInventory,
} from "./canonical-catalog-binding";
import type { CompleteCatalogInventoryV2 } from "./catalog";

function routineFixture() {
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
    source: "BEGIN RETURN NEW; END",
    volatility: "v",
    strict: false,
    security_definer: false,
    leakproof: false,
    parallel_safety: "u",
    cost: 100,
    estimated_rows: 0,
    owner: "owner",
    acl: null,
    configuration: null,
    coverage_gaps: [],
  };
}

function triggerFixture(routine: ReturnType<typeof routineFixture>) {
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
    routine,
  };
}

describe("catalog projection binding", () => {
  it("keeps each category and definition significant", () => {
    const reference = {
      application: { tables: [{ name: "accounts", columns: ["id"] }] },
      routines: [{ schema: "public", name: "touch", definition: "BEGIN END" }],
      triggers: [],
      extensionMembership: [],
      supplemental: {
        relations: [{ schema: "public", name: "accounts", owner: "owner" }],
      },
    };
    expect(() =>
      assertExactCatalogProjection(reference, {
        ...reference,
        routines: [
          { ...reference.routines[0], definition: "BEGIN changed END" },
        ],
      }),
    ).toThrow(/differs from the genuine same-prefix reference/);
  });

  it("compares portable app and routine projections across database-specific OIDs", () => {
    const sectionNames = [
      "schemas",
      "drizzleInfrastructure",
      "tablesAndColumns",
      "enums",
      "userTypes",
      "constraints",
      "indexes",
      "sequences",
      "views",
      "policies",
      "triggers",
      "extensions",
      "routines",
      "extensionMembership",
    ];
    const inventory = {
      formatVersion: 2,
      sections: Object.fromEntries(sectionNames.map((name) => [name, []])),
    } as unknown as CompleteCatalogInventoryV2;
    const routine = routineFixture();
    const trigger = triggerFixture(routine);
    inventory.sections.schemas.push({ name: "public", owner: "owner" });
    inventory.sections.tablesAndColumns.push({
      schema: "public",
      name: "app_items",
      kind: "r",
      ordinal: 1,
      column_name: "id",
      type: "integer",
    });
    inventory.sections.routines.push(routine);
    inventory.sections.triggers.push(trigger);
    const target = {
      databaseName: "fixture",
      databaseOid: "42",
      role: "owner",
      sessionUser: "owner",
      databaseOwner: "owner",
      clientHost: "127.0.0.1",
      clientPort: 55432,
      serverAddress: "127.0.0.1",
      serverPort: 55432,
      serverVersionNum: "180000",
      serverIdentityAttestationSha256: "a".repeat(64),
      databaseIdentitySha256: "b".repeat(64),
    };
    const supplemental: SupplementalCatalogInventory = {
      protocol: 1,
      target: {
        databaseName: "fixture",
        databaseOid: "42",
        role: "owner",
        sessionUser: "owner",
        databaseOwner: "owner",
        serverAddress: "127.0.0.1",
        serverPort: 55432,
        serverVersionNum: "180000",
      },
      namespaces: [
        { namespace_oid: "11", name: "public", owner: "owner", acl: null },
      ],
      relations: [
        {
          schema: "public",
          object_oid: "101",
          name: "app_items",
          kind: "r",
          persistence: "p",
          owner: "owner",
          acl: null,
          row_security: false,
          force_row_security: false,
          owner_reference: null,
        },
      ],
      types: [],
      routines: [
        {
          schema: "public",
          object_oid: "1001",
          name: "guard",
          kind: "f",
          identity_arguments: "",
        },
      ],
      triggers: [
        {
          schema: "public",
          trigger_oid: "2001",
          object_oid: "2001",
          table_name: "items",
          name: "items_guard",
          function_oid: "1001",
          function_schema: "public",
          function_name: "guard",
          function_identity_arguments: "",
        },
      ],
      policies: [],
      constraints: [],
      collations: [],
      operators: [],
      operatorClasses: [],
      operatorFamilies: [],
      dependencies: [],
    };
    const changedOid = structuredClone(supplemental);
    changedOid.relations[0].object_oid = "999";
    changedOid.namespaces[0].namespace_oid = "99";
    changedOid.routines[0].object_oid = "1009";
    changedOid.triggers[0].trigger_oid = "2009";
    changedOid.triggers[0].object_oid = "2009";
    changedOid.triggers[0].function_oid = "1009";
    const liveInventory = structuredClone(inventory);
    liveInventory.sections.routines[0].routine_oid = "1009";
    liveInventory.sections.triggers[0].trigger_oid = "2009";
    liveInventory.sections.triggers[0].function_oid = "1009";
    liveInventory.sections.triggers[0].routine_oid = "1009";
    liveInventory.sections.triggers[0].routine.routine_oid = "1009";
    assertExactCatalogProjection(
      catalogProjection(inventory, supplemental, target),
      catalogProjection(liveInventory, changedOid, target),
    );
    const projection = catalogProjection(inventory, supplemental, target);
    expect(projection.application).not.toHaveProperty("routines");
    expect(projection.application).not.toHaveProperty("triggers");
    expect(projection.application).not.toHaveProperty("extensionMembership");
    const unreviewedOid = structuredClone(inventory);
    unreviewedOid.sections.tablesAndColumns[0].collation_oid = "555";
    expect(() =>
      catalogProjection(unreviewedOid, supplemental, target),
    ).toThrow(/unjoined raw OID field/);
    const changedOwner = structuredClone(supplemental);
    changedOwner.relations[0].owner = "attacker";
    expect(() =>
      assertExactCatalogProjection(
        catalogProjection(inventory, supplemental, target),
        catalogProjection(inventory, changedOwner, target),
      ),
    ).toThrow(/differs from the genuine same-prefix reference/);
    const changedAcl = structuredClone(supplemental);
    changedAcl.relations[0].acl = ["PUBLIC:r"];
    expect(() =>
      assertExactCatalogProjection(
        catalogProjection(inventory, supplemental, target),
        catalogProjection(inventory, changedAcl, target),
      ),
    ).toThrow(/differs from the genuine same-prefix reference/);
    const customOperator = structuredClone(supplemental);
    customOperator.operators.push({
      schema: "public",
      object_oid: "201",
      name: "===",
      owner: "owner",
      kind: "b",
      left_type: "integer",
      right_type: "integer",
      procedure_identity: "public.equals(integer,integer)",
      restriction_identity: "-",
      join_identity: "-",
      can_hash: false,
      can_merge: false,
    });
    expect(() =>
      assertExactCatalogProjection(
        catalogProjection(inventory, supplemental, target),
        catalogProjection(inventory, customOperator, target),
      ),
    ).toThrow(/differs from the genuine same-prefix reference/);
    const wrongDatabase = structuredClone(target);
    wrongDatabase.databaseOid = "43";
    expect(() =>
      catalogProjection(inventory, supplemental, wrongDatabase),
    ).toThrow(/live catalog target differs from root-attested identity/);
  });

  it("declares queries for all reserved-namespace object categories and uses valid index null semantics", () => {
    expect(SUPPLEMENTAL_CATALOG_SQL).toHaveProperty("collations");
    expect(SUPPLEMENTAL_CATALOG_SQL).toHaveProperty("operators");
    expect(SUPPLEMENTAL_CATALOG_SQL).toHaveProperty("operatorClasses");
    expect(SUPPLEMENTAL_CATALOG_SQL).toHaveProperty("operatorFamilies");
    expect(SUPPLEMENTAL_CATALOG_SQL).toHaveProperty("dependencies");
    expect(SUPPLEMENTAL_CATALOG_SQL.constraints).toContain(
      "idx.indnullsnotdistinct",
    );
    expect(SUPPLEMENTAL_CATALOG_SQL.constraints).not.toContain(
      "con.connullsnotdistinct",
    );
  });

  it("requires supplemental trigger and routine OIDs to resolve to exact qualified identities", () => {
    const routine = routineFixture();
    const trigger = triggerFixture(routine);
    const sectionNames = [
      "schemas",
      "drizzleInfrastructure",
      "tablesAndColumns",
      "enums",
      "userTypes",
      "constraints",
      "indexes",
      "sequences",
      "views",
      "policies",
      "extensions",
    ];
    const inventory = {
      formatVersion: 2,
      sections: {
        ...Object.fromEntries(sectionNames.map((name) => [name, []])),
        routines: [routine],
        triggers: [trigger],
        extensionMembership: [],
      },
    } as unknown as CompleteCatalogInventoryV2;
    const target = {
      databaseName: "fixture",
      databaseOid: "42",
      role: "owner",
      sessionUser: "owner",
      databaseOwner: "owner",
      clientHost: "127.0.0.1",
      clientPort: 55432,
      serverAddress: "127.0.0.1",
      serverPort: 55432,
      serverVersionNum: "180000",
      serverIdentityAttestationSha256: "a".repeat(64),
      databaseIdentitySha256: "b".repeat(64),
    };
    const supplemental: SupplementalCatalogInventory = {
      protocol: 1,
      target: {
        databaseName: "fixture",
        databaseOid: "42",
        role: "owner",
        sessionUser: "owner",
        databaseOwner: "owner",
        serverAddress: "127.0.0.1",
        serverPort: 55432,
        serverVersionNum: "180000",
      },
      namespaces: [],
      relations: [],
      types: [],
      routines: [
        {
          object_oid: "1001",
          schema: "public",
          name: "guard",
          kind: "f",
          identity_arguments: "",
        },
      ],
      triggers: [
        {
          schema: "public",
          table_name: "items",
          name: "items_guard",
          trigger_oid: "2001",
          function_oid: "1001",
          function_schema: "public",
          function_name: "guard",
          function_identity_arguments: "",
        },
      ],
      policies: [],
      constraints: [],
      collations: [],
      operators: [],
      operatorClasses: [],
      operatorFamilies: [],
      dependencies: [],
    };
    expect(() =>
      catalogProjection(inventory, supplemental, target),
    ).not.toThrow();
    const forgedJoin = structuredClone(supplemental);
    forgedJoin.triggers[0].function_oid = "1002";
    expect(() => catalogProjection(inventory, forgedJoin, target)).toThrow(
      /trigger\/function OIDs do not join/,
    );
  });
});
