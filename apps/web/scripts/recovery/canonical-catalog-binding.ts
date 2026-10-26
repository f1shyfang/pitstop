import type {
  CanonicalCatalogBinding,
  CompleteCatalogInventoryV2,
} from "./canonical-installer";
import type { LedgerQuery } from "./canonical-ledger-reader";
import { CANONICAL_FILE_MANIFEST, stableJson } from "./canonical-protocol";
import {
  isLoadedRuntimeEvidence,
  type LoadedRuntimeEvidence,
  type RuntimeBindingEnvelope,
} from "./canonical-runtime-evidence";
import {
  applicationCatalogProjection,
  assertDrizzleInfrastructure,
  assertCompleteCatalogV2 as assertP2CompleteCatalogV2,
  captureCompleteCatalog as captureP2CompleteCatalog,
  type CompleteCatalogInventoryV2 as P2CompleteCatalogInventoryV2,
} from "./catalog";
import { sha256 } from "./manifest";
import {
  assessUnsupportedSemanticsV2,
  buildUnsupportedSemanticsSpec,
} from "./unsupported-semantics";

export type SupplementalCatalogInventory = {
  protocol: 1;
  target: Record<string, unknown>;
  namespaces: Array<Record<string, unknown>>;
  relations: Array<Record<string, unknown>>;
  types: Array<Record<string, unknown>>;
  routines: Array<Record<string, unknown>>;
  triggers: Array<Record<string, unknown>>;
  policies: Array<Record<string, unknown>>;
  constraints: Array<Record<string, unknown>>;
  collations: Array<Record<string, unknown>>;
  operators: Array<Record<string, unknown>>;
  operatorClasses: Array<Record<string, unknown>>;
  operatorFamilies: Array<Record<string, unknown>>;
  dependencies: Array<Record<string, unknown>>;
};

export type CatalogProjection = {
  application: unknown;
  routines: unknown[];
  triggers: unknown[];
  extensionMembership: unknown[];
  supplemental: unknown;
};

type CapturedSidecar = {
  p2Sha256: string;
  supplemental: SupplementalCatalogInventory;
  supplementalSha256: string;
  unsupportedAssessment: ReturnType<typeof assessUnsupportedSemanticsV2> | null;
};

const captureSidecars = new WeakMap<object, CapturedSidecar>();

export const SUPPLEMENTAL_CATALOG_SQL = {
  target: `
    SELECT d.oid::text AS database_oid, current_database() AS database_name,
           session_user AS session_user, current_user AS role,
           pg_get_userbyid(d.datdba) AS database_owner,
           inet_server_addr()::text AS server_address,
           inet_server_port() AS server_port,
           current_setting('server_version_num') AS server_version_num
      FROM pg_database d WHERE d.datname = current_database()
  `,
  namespaces: `
    SELECT n.oid::text AS namespace_oid, n.nspname AS name,
           pg_get_userbyid(n.nspowner) AS owner, n.nspacl AS acl
      FROM pg_namespace n
     WHERE n.nspname IN ('public', 'drizzle', 'slowlane_install')
     ORDER BY n.nspname
  `,
  relations: `
    SELECT n.nspname AS schema, c.oid::text AS object_oid,
           c.relname AS name, c.relkind AS kind, c.relpersistence AS persistence,
           pg_get_userbyid(c.relowner) AS owner, c.relacl AS acl,
           c.relrowsecurity AS row_security,
           c.relforcerowsecurity AS force_row_security,
           CASE WHEN c.relkind = 'i' THEN (
             SELECT parent_ns.nspname || '.' || parent.relname
               FROM pg_index i JOIN pg_class parent ON parent.oid = i.indrelid
               JOIN pg_namespace parent_ns ON parent_ns.oid = parent.relnamespace
              WHERE i.indexrelid = c.oid
           ) WHEN c.relkind = 'S' THEN (
             SELECT owner_ns.nspname || '.' || owner_table.relname || '.' || owner_column.attname
               FROM pg_depend dep JOIN pg_class owner_table ON owner_table.oid = dep.refobjid
               JOIN pg_namespace owner_ns ON owner_ns.oid = owner_table.relnamespace
               JOIN pg_attribute owner_column ON owner_column.attrelid = owner_table.oid AND owner_column.attnum = dep.refobjsubid
              WHERE dep.objid = c.oid AND dep.classid = 'pg_class'::regclass
                AND dep.refclassid = 'pg_class'::regclass AND dep.deptype IN ('a', 'i')
           ) ELSE NULL END AS owner_reference
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname IN ('public', 'drizzle', 'slowlane_install')
     ORDER BY n.nspname, c.relname
  `,
  types: `
    SELECT n.nspname AS schema, t.oid::text AS object_oid,
           t.typname AS name, t.typtype AS kind,
           pg_get_userbyid(t.typowner) AS owner, t.typacl AS acl,
           t.typnotnull AS not_null, t.typdefault AS default_expr,
           CASE WHEN t.typrelid = 0 THEN NULL ELSE
             (SELECT c.relname FROM pg_class c WHERE c.oid = t.typrelid)
           END AS relation_name
      FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname IN ('public', 'drizzle', 'slowlane_install')
     ORDER BY n.nspname, t.typname
  `,
  routines: `
    SELECT n.nspname AS schema, p.oid::text AS object_oid,
           p.proname AS name, p.prokind AS kind,
           pg_get_function_identity_arguments(p.oid) AS identity_arguments,
           pg_get_userbyid(p.proowner) AS owner, p.proacl AS acl,
           p.proconfig AS configuration, p.prosecdef AS security_definer,
           p.provolatile AS volatility,
           CASE WHEN p.prokind = 'a' THEN NULL ELSE pg_get_functiondef(p.oid) END AS definition
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname IN ('public', 'drizzle', 'slowlane_install')
     ORDER BY n.nspname, p.proname,
              pg_get_function_identity_arguments(p.oid), p.prokind
  `,
  triggers: `
    SELECT n.nspname AS schema, c.relname AS table_name,
           t.oid::text AS trigger_oid, t.tgname AS name,
           t.tgfoid::text AS function_oid, fn_ns.nspname AS function_schema,
           p.proname AS function_name,
           pg_get_function_identity_arguments(p.oid) AS function_identity_arguments,
           t.tgenabled AS enabled, t.tgtype::int AS event_bits,
           t.tgisinternal AS internal,
           ARRAY(SELECT a.attname FROM unnest(t.tgattr::smallint[]) WITH ORDINALITY x(attnum, ord)
                 JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = x.attnum
                 ORDER BY x.ord) AS update_of_columns,
           t.tgqual::text AS when_expression_raw,
           pg_get_triggerdef(t.oid, true) AS definition,
           t.tgoldtable AS old_transition_table, t.tgnewtable AS new_transition_table
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_proc p ON p.oid = t.tgfoid
      JOIN pg_namespace fn_ns ON fn_ns.oid = p.pronamespace
     WHERE n.nspname IN ('public', 'drizzle', 'slowlane_install')
     ORDER BY n.nspname, c.relname, t.tgname
  `,
  policies: `
    SELECT n.nspname AS schema, c.relname AS table_name,
           p.polname AS name, p.polcmd AS command,
           p.polpermissive AS permissive,
           ARRAY(SELECT r.rolname FROM unnest(p.polroles) role_ref(oid)
                 JOIN pg_roles r ON r.oid = role_ref.oid ORDER BY r.rolname) AS roles,
           pg_get_expr(p.polqual, p.polrelid) AS using_expr,
           pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
      FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname IN ('public', 'drizzle', 'slowlane_install')
     ORDER BY n.nspname, c.relname, p.polname
  `,
  constraints: `
    SELECT n.nspname AS schema, c.relname AS table_name,
           con.oid::text AS constraint_oid, con.conname AS name,
           con.contype AS kind, pg_get_constraintdef(con.oid, true) AS definition,
           con.condeferrable AS deferrable, con.condeferred AS initially_deferred,
           con.convalidated AS validated, con.conislocal AS is_local,
           con.coninhcount AS inheritance_count, con.connoinherit AS no_inherit,
           CASE WHEN con.contype IN ('p', 'u') THEN idx.indnullsnotdistinct ELSE NULL END AS nulls_not_distinct
      FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_index idx ON idx.indexrelid = con.conindid
     WHERE n.nspname IN ('public', 'drizzle', 'slowlane_install')
     ORDER BY n.nspname, c.relname, con.conname
  `,
  collations: `
    SELECT n.nspname AS schema, c.oid::text AS object_oid, c.collname AS name,
           pg_get_userbyid(c.collowner) AS owner, c.collprovider AS provider,
           c.collisdeterministic AS deterministic, c.collencoding AS encoding,
           c.collcollate AS locale, c.collctype AS ctype, c.collversion AS version,
           pg_collation_actual_version(c.oid) AS actual_version
      FROM pg_collation c JOIN pg_namespace n ON n.oid = c.collnamespace
     WHERE n.nspname IN ('public', 'drizzle', 'slowlane_install')
     ORDER BY n.nspname, c.collname
  `,
  operators: `
    SELECT n.nspname AS schema, o.oid::text AS object_oid, o.oprname AS name,
           pg_get_userbyid(o.oprowner) AS owner, o.oprkind AS kind,
           o.oprleft::regtype::text AS left_type, o.oprright::regtype::text AS right_type,
           o.oprcode::regprocedure::text AS procedure_identity,
           o.oprrest::regprocedure::text AS restriction_identity,
           o.oprjoin::regprocedure::text AS join_identity, o.oprcanhash AS can_hash,
           o.oprcanmerge AS can_merge
      FROM pg_operator o JOIN pg_namespace n ON n.oid = o.oprnamespace
     WHERE n.nspname IN ('public', 'drizzle', 'slowlane_install')
     ORDER BY n.nspname, o.oprname, o.oprleft, o.oprright
  `,
  operatorClasses: `
    SELECT n.nspname AS schema, oc.oid::text AS object_oid, oc.opcname AS name,
           pg_get_userbyid(oc.opcowner) AS owner, am.amname AS access_method,
           oc.opcintype::regtype::text AS input_type,
           oc.opckeytype::regtype::text AS key_type,
           oc.opcdefault AS is_default, ofn.nspname AS family_schema, opf.opfname AS family_name
      FROM pg_opclass oc JOIN pg_namespace n ON n.oid = oc.opcnamespace
      JOIN pg_am am ON am.oid = oc.opcmethod
      JOIN pg_opfamily opf ON opf.oid = oc.opcfamily
      JOIN pg_namespace ofn ON ofn.oid = opf.opfnamespace
     WHERE n.nspname IN ('public', 'drizzle', 'slowlane_install')
     ORDER BY n.nspname, oc.opcname, am.amname
  `,
  operatorFamilies: `
    SELECT n.nspname AS schema, opf.oid::text AS object_oid, opf.opfname AS name,
           pg_get_userbyid(opf.opfowner) AS owner, am.amname AS access_method
      FROM pg_opfamily opf JOIN pg_namespace n ON n.oid = opf.opfnamespace
      JOIN pg_am am ON am.oid = opf.opfmethod
     WHERE n.nspname IN ('public', 'drizzle', 'slowlane_install')
     ORDER BY n.nspname, opf.opfname, am.amname
  `,
  dependencies: `
    SELECT obj_ident.schema AS schema, obj_ident.type AS object_type,
           obj_ident.identity AS object_identity, dep.deptype AS dependency_kind,
           dep.classid::regclass::text AS object_catalog,
           ref_ident.type AS referenced_type,
           ref_ident.schema AS referenced_schema,
           ref_ident.identity AS referenced_identity,
           dep.refclassid::regclass::text AS referenced_catalog
      FROM pg_depend dep
      CROSS JOIN LATERAL pg_identify_object(dep.classid, dep.objid, dep.objsubid) obj_ident
      CROSS JOIN LATERAL pg_identify_object(dep.refclassid, dep.refobjid, dep.refobjsubid) ref_ident
     WHERE obj_ident.schema IN ('public', 'drizzle', 'slowlane_install')
     ORDER BY obj_ident.schema, obj_ident.type, obj_ident.identity,
              dep.deptype, ref_ident.type, ref_ident.identity
  `,
} as const;

function fail(message: string): never {
  throw new Error(`Canonical catalog binding unavailable: ${message}`);
}

function asRows(value: unknown, label: string): Array<Record<string, unknown>> {
  if (
    !Array.isArray(value) ||
    !value.every((row) => row && typeof row === "object" && !Array.isArray(row))
  )
    fail(`supplemental query ${label} did not return complete row evidence`);
  return value as Array<Record<string, unknown>>;
}

function parseArtifact<T>(evidence: LoadedRuntimeEvidence, path: string): T {
  const bytes = evidence.artifacts.get(path);
  if (!bytes) fail(`verified reference artifact is absent: ${path}`);
  try {
    return JSON.parse(bytes) as T;
  } catch {
    fail(`verified reference artifact is not valid JSON: ${path}`);
  }
}

function portableRoutine(
  row: Record<string, unknown>,
): Record<string, unknown> {
  const { routine_oid: _routineOid, ...portable } = row;
  return portable;
}

function assertNoRawOidHandles(value: unknown, path: string): void {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries())
      assertNoRawOidHandles(item, `${path}[${index}]`);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (/(?:^|_)oid$/i.test(key))
      fail(
        `catalog projection contains an unjoined raw OID field: ${path}.${key}`,
      );
    assertNoRawOidHandles(child, `${path}.${key}`);
  }
}

function portableInventory(inventory: P2CompleteCatalogInventoryV2): unknown {
  assertP2CompleteCatalogV2(inventory);
  const sections = inventory.sections;
  const {
    routines: _rawRoutines,
    triggers: _rawTriggers,
    extensionMembership: _rawExtensionMembership,
    ...application
  } = applicationCatalogProjection(sections);
  assertNoRawOidHandles(application, "application");
  const routineByOid = new Map<string, Record<string, unknown>>();
  const portableRoutines = sections.routines.map((routine) => {
    const oid = String(routine.routine_oid);
    if (!/^\d+$/.test(oid) || routineByOid.has(oid))
      fail("routine OID join handles are malformed or duplicate");
    routineByOid.set(oid, routine);
    return portableRoutine(routine);
  });
  const triggerIdentityByOid = new Map<string, string>();
  for (const trigger of sections.triggers) {
    const oid = String(trigger.trigger_oid);
    const identity = `${trigger.schema}.${trigger.table_name}.${trigger.name}`;
    if (!/^\d+$/.test(oid) || triggerIdentityByOid.has(oid))
      fail("trigger OID join handles are malformed or duplicate");
    triggerIdentityByOid.set(oid, identity);
  }
  const portableTriggers = sections.triggers.map((trigger) => {
    const routine = routineByOid.get(String(trigger.function_oid));
    if (
      !routine ||
      routine.schema !== trigger.routine_schema ||
      routine.name !== trigger.routine_name ||
      routine.kind !== trigger.routine_kind ||
      routine.identity_arguments !== trigger.routine_identity_arguments
    )
      fail(
        "trigger routine OID does not resolve to its exact qualified routine identity",
      );
    return {
      schema: trigger.schema,
      table_name: trigger.table_name,
      name: trigger.name,
      definition: trigger.definition,
      enabled: trigger.enabled,
      event_bits: trigger.event_bits,
      internal: trigger.internal,
      timing: trigger.timing,
      row_level: trigger.row_level,
      on_insert: trigger.on_insert,
      on_delete: trigger.on_delete,
      on_update: trigger.on_update,
      on_truncate: trigger.on_truncate,
      update_of_columns: trigger.update_of_columns,
      when_expression_raw: trigger.when_expression_raw,
      arguments_hex: trigger.arguments_hex,
      old_transition_table: trigger.old_transition_table,
      new_transition_table: trigger.new_transition_table,
      is_constraint: trigger.is_constraint,
      deferrable: trigger.deferrable,
      initially_deferred: trigger.initially_deferred,
      parent_trigger:
        trigger.parent_trigger_oid === null
          ? null
          : (triggerIdentityByOid.get(String(trigger.parent_trigger_oid)) ??
            fail("parent trigger OID is unresolved")),
      routine: portableRoutine(routine),
    };
  });
  const membershipIdentities = new Set<string>();
  const portableMembership = sections.extensionMembership.map((member) => {
    if (
      !/^[0-9]+$/.test(String(member.object_oid)) ||
      typeof member.object_identity !== "string" ||
      member.object_identity.length === 0 ||
      !Number.isSafeInteger(member.object_subid)
    )
      fail("extension member lacks a qualified portable identity");
    const key = `${member.extension_name}|${member.object_class}|${member.object_identity}|${member.object_subid}`;
    if (membershipIdentities.has(key))
      fail("extension membership contains duplicate identities");
    membershipIdentities.add(key);
    return {
      extension_name: member.extension_name,
      extension_version: member.extension_version,
      extension_schema: member.extension_schema,
      object_class: member.object_class,
      object_subid: member.object_subid,
      object_type: member.object_type,
      object_schema: member.object_schema,
      object_name: member.object_name,
      object_identity: member.object_identity,
    };
  });
  return {
    application,
    routines: portableRoutines,
    triggers: portableTriggers,
    extensionMembership: portableMembership,
  };
}

function portableSupplement(
  supplemental: SupplementalCatalogInventory,
  expectedTarget?: RuntimeBindingEnvelope["target"],
): unknown {
  const observed = supplemental.target;
  if (expectedTarget) {
    const targetValues = {
      databaseName: observed.databaseName,
      databaseOid: String(observed.databaseOid),
      sessionUser: observed.sessionUser,
      databaseOwner: observed.databaseOwner,
      role: observed.role,
      host: observed.serverAddress,
      port: Number(observed.serverPort),
      serverVersionNum: String(observed.serverVersionNum),
    };
    const expectedValues = {
      databaseName: expectedTarget.databaseName,
      databaseOid: expectedTarget.databaseOid,
      sessionUser: expectedTarget.sessionUser,
      databaseOwner: expectedTarget.databaseOwner,
      role: expectedTarget.role,
      host: expectedTarget.serverAddress,
      port: expectedTarget.serverPort,
      serverVersionNum: expectedTarget.serverVersionNum,
    };
    if (stableJson(targetValues) !== stableJson(expectedValues))
      fail("observed live catalog target differs from root-attested identity");
  }
  const { protocol: _protocol, target: _target, ...portable } = supplemental;
  const oidFields = new Set([
    "namespace_oid",
    "object_oid",
    "constraint_oid",
    "trigger_oid",
    "function_oid",
  ]);
  return Object.fromEntries(
    Object.entries(portable).map(([section, rows]) => [
      section,
      (rows as Array<Record<string, unknown>>).map((row) => {
        for (const key of Object.keys(row)) {
          if (/(?:^|_)oid$/i.test(key) && !oidFields.has(key))
            fail(
              `supplemental catalog has an unreviewed OID field: ${section}.${key}`,
            );
        }
        return Object.fromEntries(
          Object.entries(row).filter(([key]) => !oidFields.has(key)),
        );
      }),
    ]),
  );
}

function assertSupplementalP2Joins(
  inventory: P2CompleteCatalogInventoryV2,
  supplemental: SupplementalCatalogInventory,
): void {
  const routineByOid = new Map(
    inventory.sections.routines
      .filter((row) =>
        ["public", "drizzle", "slowlane_install"].includes(row.schema),
      )
      .map((row) => [String(row.routine_oid), row]),
  );
  const supplementalRoutineIds = new Set<string>();
  for (const row of supplemental.routines) {
    const oid = String(row.object_oid);
    const routine = routineByOid.get(oid);
    if (
      !routine ||
      supplementalRoutineIds.has(oid) ||
      routine.schema !== row.schema ||
      routine.name !== row.name ||
      routine.kind !== row.kind ||
      routine.identity_arguments !== row.identity_arguments
    )
      fail(
        "supplemental routine OID does not join to the exact P2 qualified identity",
      );
    supplementalRoutineIds.add(oid);
  }
  if (supplementalRoutineIds.size !== routineByOid.size)
    fail(
      "supplemental routine coverage differs from the complete P2 inventory",
    );
  const p2Triggers = new Map(
    inventory.sections.triggers
      .filter((row) =>
        ["public", "drizzle", "slowlane_install"].includes(row.schema),
      )
      .map((row) => [String(row.trigger_oid), row]),
  );
  const supplementalTriggerIds = new Set<string>();
  for (const row of supplemental.triggers) {
    const oid = String(row.trigger_oid);
    const trigger = p2Triggers.get(oid);
    if (
      !trigger ||
      supplementalTriggerIds.has(oid) ||
      trigger.schema !== row.schema ||
      trigger.table_name !== row.table_name ||
      trigger.name !== row.name ||
      trigger.function_oid !== String(row.function_oid) ||
      trigger.routine_schema !== row.function_schema ||
      trigger.routine_name !== row.function_name ||
      trigger.routine_identity_arguments !== row.function_identity_arguments
    )
      fail(
        "supplemental trigger/function OIDs do not join to P2 qualified identities",
      );
    supplementalTriggerIds.add(oid);
  }
  if (supplementalTriggerIds.size !== p2Triggers.size)
    fail(
      "supplemental trigger coverage differs from the complete P2 inventory",
    );
}

export function installerCatalogProjection(
  inventory: P2CompleteCatalogInventoryV2,
  supplemental: SupplementalCatalogInventory,
): CatalogProjection {
  const full = portableInventory(inventory) as CatalogProjection;
  const application = Object.fromEntries(
    Object.entries(full.application as Record<string, unknown[]>).map(
      ([section, rows]) => [
        section,
        rows.filter((row) =>
          section === "schemas"
            ? (row as Record<string, unknown>).name === "slowlane_install"
            : (row as Record<string, unknown>).schema === "slowlane_install",
        ),
      ],
    ),
  );
  const portableSupplemental = portableSupplement(supplemental) as Record<
    string,
    Array<Record<string, unknown>>
  >;
  const supplementary = Object.fromEntries(
    Object.entries(portableSupplemental).map(([section, rows]) => [
      section,
      (rows as Array<Record<string, unknown>>).filter((row) =>
        section === "namespaces"
          ? row.name === "slowlane_install"
          : row.schema === "slowlane_install",
      ),
    ]),
  );
  return {
    application,
    routines: full.routines.filter(
      (row) => (row as Record<string, unknown>).schema === "slowlane_install",
    ),
    triggers: full.triggers.filter(
      (row) => (row as Record<string, unknown>).schema === "slowlane_install",
    ),
    extensionMembership: full.extensionMembership.filter(
      (row) =>
        (row as Record<string, unknown>).object_schema === "slowlane_install",
    ),
    supplemental: supplementary,
  };
}

export function applicationCatalogProjectionWithoutInstaller(
  inventory: P2CompleteCatalogInventoryV2,
  supplemental: SupplementalCatalogInventory,
): CatalogProjection {
  const full = portableInventory(inventory) as CatalogProjection;
  const application = Object.fromEntries(
    Object.entries(full.application as Record<string, unknown[]>).map(
      ([section, rows]) => [
        section,
        rows.filter((row) =>
          section === "schemas"
            ? (row as Record<string, unknown>).name !== "slowlane_install"
            : (row as Record<string, unknown>).schema !== "slowlane_install",
        ),
      ],
    ),
  );
  const portableSupplemental = portableSupplement(supplemental) as Record<
    string,
    Array<Record<string, unknown>>
  >;
  const supplementary = Object.fromEntries(
    Object.entries(portableSupplemental).map(([section, rows]) => [
      section,
      (rows as Array<Record<string, unknown>>).filter((row) =>
        section === "namespaces"
          ? row.name !== "slowlane_install"
          : row.schema !== "slowlane_install",
      ),
    ]),
  );
  return {
    application,
    routines: full.routines.filter(
      (row) => (row as Record<string, unknown>).schema !== "slowlane_install",
    ),
    triggers: full.triggers.filter(
      (row) => (row as Record<string, unknown>).schema !== "slowlane_install",
    ),
    extensionMembership: full.extensionMembership.filter(
      (row) =>
        (row as Record<string, unknown>).object_schema !== "slowlane_install",
    ),
    supplemental: supplementary,
  };
}

export function catalogProjection(
  inventory: P2CompleteCatalogInventoryV2,
  supplemental: SupplementalCatalogInventory,
  expectedTarget?: RuntimeBindingEnvelope["target"],
): CatalogProjection {
  assertSupplementalP2Joins(inventory, supplemental);
  return {
    ...(portableInventory(inventory) as Omit<
      CatalogProjection,
      "supplemental"
    >),
    supplemental: portableSupplement(supplemental, expectedTarget),
  };
}

export function assertExactCatalogProjection(
  actual: CatalogProjection,
  expected: CatalogProjection,
): void {
  if (stableJson(actual) !== stableJson(expected))
    fail(
      "complete raw catalog projection differs from the genuine same-prefix reference",
    );
}

export function createCanonicalCatalogBinding(input: {
  evidence: LoadedRuntimeEvidence;
  envelope: RuntimeBindingEnvelope;
  canonicalFiles: Record<string, { contents: string; sha256: string }>;
}): CanonicalCatalogBinding {
  if (!isLoadedRuntimeEvidence(input.evidence))
    fail("runtime evidence bundle was not loaded from hash-verified files");
  if (input.evidence.missingProofs.length > 0)
    fail(
      `required root evidence is unavailable: ${input.evidence.missingProofs.join("; ")}`,
    );
  const sidecars = new WeakMap<object, CapturedSidecar>();
  const references = new Map(
    input.evidence.manifest.catalogReferences.map((reference) => [
      reference.throughOrdinal,
      reference,
    ]),
  );
  const unsupportedSpec = buildUnsupportedSemanticsSpec(input.canonicalFiles);
  const assertEvidenceIntegrity = () => {
    if (!isLoadedRuntimeEvidence(input.evidence))
      fail("runtime evidence bytes or proof status changed after binding");
    if (input.evidence.missingProofs.length > 0)
      fail(
        `required root evidence is unavailable: ${input.evidence.missingProofs.join("; ")}`,
      );
    if (stableJson(input.evidence.envelope) !== stableJson(input.envelope))
      fail("runtime evidence is bound to another runtime envelope");
  };
  const binding: CanonicalCatalogBinding = {
    async captureCompleteCatalog(query) {
      assertEvidenceIntegrity();
      const queryFn: LedgerQuery = (sql, parameters = []) =>
        query(sql, parameters);
      const inventory = await captureP2CompleteCatalog(queryFn);
      assertP2CompleteCatalogV2(inventory);
      assertDrizzleInfrastructure(inventory.sections);
      const supplemental = await captureSupplementalCatalog(queryFn);
      assertSupplementalP2Joins(inventory, supplemental);
      const sidecar: CapturedSidecar = {
        p2Sha256: sha256(stableJson(inventory)),
        supplemental,
        supplementalSha256: sha256(stableJson(supplemental)),
        unsupportedAssessment: null,
      };
      sidecars.set(inventory, sidecar);
      captureSidecars.set(inventory, sidecar);
      return inventory as unknown as CompleteCatalogInventoryV2;
    },
    assertCompleteCatalogV2(inventory) {
      assertEvidenceIntegrity();
      const sidecar = sidecars.get(inventory);
      if (!sidecar)
        fail(
          "catalog object did not originate from the actual P2 collector binding",
        );
      assertP2CompleteCatalogV2(
        inventory as unknown as P2CompleteCatalogInventoryV2,
      );
      if (sha256(stableJson(inventory)) !== sidecar.p2Sha256)
        fail("captured P2 V2 inventory mutated after collection");
    },
    assertCanonicalPrefix(inventory, throughOrdinal) {
      assertEvidenceIntegrity();
      const sidecar = requireSidecar(sidecars, inventory);
      const reference = references.get(throughOrdinal);
      if (!reference)
        fail(`genuine V2 reference for prefix ${throughOrdinal} is absent`);
      if (
        unsupportedSpec.some(
          ({ introductionPrefix }) => introductionPrefix <= throughOrdinal,
        )
      ) {
        sidecar.unsupportedAssessment ??= assessUnsupportedSemanticsV2(
          unsupportedSpec,
          inventory as unknown as P2CompleteCatalogInventoryV2,
          input.canonicalFiles,
        );
        assertUnsupportedSemanticsAtPrefix(
          sidecar.unsupportedAssessment,
          unsupportedSpec,
          throughOrdinal,
        );
      }
      const expectedInventory = parseArtifact<P2CompleteCatalogInventoryV2>(
        input.evidence,
        reference.inventory.path,
      );
      assertP2CompleteCatalogV2(expectedInventory);
      const expectedSupplement = parseArtifact<SupplementalCatalogInventory>(
        input.evidence,
        reference.supplemental.path,
      );
      assertSupplementalP2Joins(expectedInventory, expectedSupplement);
      const installerExists = sidecar.supplemental.namespaces.some(
        (row) => row.name === "slowlane_install",
      );
      if (installerExists) {
        binding.assertInstallerInfrastructure(inventory, true);
        portableSupplement(sidecar.supplemental, input.envelope.target);
      }
      assertExactCatalogProjection(
        installerExists
          ? applicationCatalogProjectionWithoutInstaller(
              inventory as unknown as P2CompleteCatalogInventoryV2,
              sidecar.supplemental,
            )
          : catalogProjection(
              inventory as unknown as P2CompleteCatalogInventoryV2,
              sidecar.supplemental,
              input.envelope.target,
            ),
        catalogProjection(expectedInventory, expectedSupplement),
      );
    },
    assertInstallerInfrastructure(inventory, present) {
      assertEvidenceIntegrity();
      const sidecar = requireSidecar(sidecars, inventory);
      const installObjects = sidecar.supplemental.relations.filter(
        (row) => row.schema === "slowlane_install",
      );
      const installNamespace = sidecar.supplemental.namespaces.filter(
        (row) => row.name === "slowlane_install",
      );
      if (!present) {
        const otherInstallerObjects = [
          "types",
          "routines",
          "triggers",
          "policies",
          "constraints",
          "collations",
          "operators",
          "operatorClasses",
          "operatorFamilies",
          "dependencies",
        ].some((section) =>
          (
            sidecar.supplemental[
              section as keyof SupplementalCatalogInventory
            ] as Array<Record<string, unknown>>
          ).some((row) => row.schema === "slowlane_install"),
        );
        if (
          installNamespace.length !== 0 ||
          installObjects.length !== 0 ||
          otherInstallerObjects
        )
          fail("installer namespace exists before authorized bootstrap");
        return;
      }
      const reference = input.evidence.manifest.installerInfrastructure;
      const expectedInventory = parseArtifact<P2CompleteCatalogInventoryV2>(
        input.evidence,
        reference.inventory.path,
      );
      assertP2CompleteCatalogV2(expectedInventory);
      const expectedSupplement = parseArtifact<SupplementalCatalogInventory>(
        input.evidence,
        reference.supplemental.path,
      );
      assertSupplementalP2Joins(expectedInventory, expectedSupplement);
      assertExactCatalogProjection(
        installerCatalogProjection(
          inventory as unknown as P2CompleteCatalogInventoryV2,
          sidecar.supplemental,
        ),
        installerCatalogProjection(expectedInventory, expectedSupplement),
      );
    },
    assertFreshTargetEmpty(inventory) {
      assertEvidenceIntegrity();
      binding.assertCanonicalPrefix(inventory, -1);
      const sidecar = requireSidecar(sidecars, inventory);
      const applicationObjects = sidecar.supplemental.relations.filter(
        (row) => row.schema === "public",
      );
      if (applicationObjects.length > 0)
        fail(
          "fresh target contains application relations despite empty-prefix reference parity",
        );
    },
    assertCanonicalFileAdmissible(inventory, ordinal) {
      assertEvidenceIntegrity();
      const sidecar = requireSidecar(sidecars, inventory);
      if (
        !Number.isInteger(ordinal) ||
        ordinal < 0 ||
        ordinal >= CANONICAL_FILE_MANIFEST.length
      )
        fail("canonical file ordinal is outside 0000 through 0012");
      binding.assertCanonicalPrefix(inventory, ordinal - 1);
      const record = parseArtifact<Record<string, unknown>>(
        input.evidence,
        input.evidence.manifest.admissibilityRecord.path,
      );
      assertAdmissibilityRecord(record, ordinal);
    },
  };
  return binding;
}

function assertUnsupportedSemanticsAtPrefix(
  assessments: ReturnType<typeof assessUnsupportedSemanticsV2>,
  spec: ReturnType<typeof buildUnsupportedSemanticsSpec>,
  throughOrdinal: number,
): void {
  const applicableIds = new Set(
    spec
      .filter(({ introductionPrefix }) => introductionPrefix <= throughOrdinal)
      .map(({ id }) => id),
  );
  const mismatches = assessments.filter(
    ({ id, status }) => applicableIds.has(id) && status === "catalog-mismatch",
  );
  if (mismatches.length > 0)
    fail(
      `unsupported semantics catalog mismatch through ${throughOrdinal}: ${mismatches.map(({ id }) => id).join(",")}`,
    );
}

function requireSidecar(
  sidecars: WeakMap<object, CapturedSidecar>,
  inventory: object,
): CapturedSidecar {
  const sidecar = sidecars.get(inventory);
  if (!sidecar || !captureSidecars.has(inventory))
    fail(
      "catalog projection sidecar is absent or belongs to another captured object",
    );
  return sidecar;
}

async function captureSupplementalCatalog(
  query: LedgerQuery,
): Promise<SupplementalCatalogInventory> {
  const targetRows = asRows(
    await query(SUPPLEMENTAL_CATALOG_SQL.target),
    "target",
  );
  if (targetRows.length !== 1)
    fail("target identity query did not return exactly one row");
  const targetRow = targetRows[0];
  const targetKeys = [
    "database_oid",
    "database_name",
    "session_user",
    "role",
    "database_owner",
    "server_address",
    "server_port",
    "server_version_num",
  ];
  if (
    JSON.stringify(Object.keys(targetRow).sort()) !==
    JSON.stringify([...targetKeys].sort())
  )
    fail(
      "supplemental target identity query returned unknown or missing fields",
    );
  if (
    !/^\d+$/.test(String(targetRow.database_oid ?? "")) ||
    !Number.isSafeInteger(Number(targetRow.server_port)) ||
    !/^\d+$/.test(String(targetRow.server_version_num ?? ""))
  )
    fail("supplemental target identity has malformed OID, port, or version");
  const target = {
    databaseName: targetRow.database_name,
    databaseOid: String(targetRow.database_oid),
    sessionUser: targetRow.session_user,
    role: targetRow.role,
    databaseOwner: targetRow.database_owner,
    serverAddress: targetRow.server_address,
    serverPort: Number(targetRow.server_port),
    serverVersionNum: String(targetRow.server_version_num),
  };
  const sections = {} as Omit<
    SupplementalCatalogInventory,
    "protocol" | "target"
  >;
  for (const section of [
    "namespaces",
    "relations",
    "types",
    "routines",
    "triggers",
    "policies",
    "constraints",
    "collations",
    "operators",
    "operatorClasses",
    "operatorFamilies",
    "dependencies",
  ] as const) {
    sections[section] = asRows(
      await query(SUPPLEMENTAL_CATALOG_SQL[section]),
      section,
    );
  }
  return { protocol: 1, target, ...sections };
}

function assertAdmissibilityRecord(
  value: Record<string, unknown>,
  ordinal: number,
): void {
  if (
    value.protocol !== 1 ||
    value.status !== "independently-root-ratified" ||
    !Array.isArray(value.files) ||
    value.files.length !== CANONICAL_FILE_MANIFEST.length
  )
    fail("independent 13-file admissibility evidence is absent");
  const entry = value.files[ordinal] as Record<string, unknown>;
  if (
    entry.ordinal !== ordinal ||
    entry.filename !== CANONICAL_FILE_MANIFEST[ordinal].filename ||
    entry.sha256 !== CANONICAL_FILE_MANIFEST[ordinal].sha256 ||
    entry.reviewStatus !== "transactional-whole-file-approved" ||
    typeof entry.reviewId !== "string" ||
    typeof entry.reviewedBy !== "string"
  )
    fail(
      `canonical file ${ordinal} lacks exact independent transactional admissibility`,
    );
}
