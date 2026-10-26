import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  applicationCatalogProjectionWithoutInstaller,
  assertExactCatalogProjection,
  catalogProjection,
  createCanonicalCatalogBinding,
  installerCatalogProjection,
  SUPPLEMENTAL_CATALOG_SQL,
  type SupplementalCatalogInventory,
} from "./canonical-catalog-binding";
import { canonicalGrantAllowedPaths } from "./canonical-grant";
import { INSTALLER_BOOTSTRAP_DDL } from "./canonical-installer";
import {
  CANONICAL_FILE_MANIFEST,
  CANONICAL_MANIFEST_SHA256,
  stableJson,
} from "./canonical-protocol";
import { validateRuntimePreflight } from "./canonical-runtime";
import {
  canonicalInputPaths,
  loadRuntimeEvidence,
  observeRuntimeSource,
  P2_SOURCE_COMMIT,
  P4_SOURCE_COMMIT,
  P4_SOURCE_TREE_SHA256,
  RUNTIME_BINDING_PURPOSE,
  type RuntimeBindingEnvelope,
  type RuntimeEvidenceManifest,
  runtimeDatabaseIdentitySha256,
} from "./canonical-runtime-evidence";
import type { CompleteCatalogInventoryV2 } from "./catalog";
import { sha256 } from "./manifest";

async function syntheticEvidenceFixture() {
  const repoRoot = resolve(process.cwd(), "../..");
  const fixtureId = randomUUID();
  const evidenceRoot = resolve(
    repoRoot,
    `apps/web/scripts/recovery/.work/canonical-runtime-evidence/synthetic-${fixtureId}`,
  );
  const target = {
    databaseName: "synthetic-db",
    databaseOid: "42",
    role: "synthetic-owner",
    sessionUser: "synthetic-owner",
    databaseOwner: "synthetic-owner",
    clientHost: "127.0.0.1",
    clientPort: 55432,
    serverAddress: "127.0.0.1",
    serverPort: 55432,
    serverVersionNum: "180000",
    serverIdentityAttestationSha256: "a".repeat(64),
    databaseIdentitySha256: "",
  };
  target.databaseIdentitySha256 = runtimeDatabaseIdentitySha256(target);
  const supplemental: SupplementalCatalogInventory = {
    protocol: 1,
    target: {
      databaseName: target.databaseName,
      databaseOid: target.databaseOid,
      sessionUser: target.sessionUser,
      role: target.role,
      databaseOwner: target.databaseOwner,
      serverAddress: target.serverAddress,
      serverPort: target.serverPort,
      serverVersionNum: target.serverVersionNum,
    },
    namespaces: [
      { namespace_oid: "11", name: "public", owner: target.role, acl: null },
    ],
    relations: [
      {
        schema: "public",
        object_oid: "101",
        name: "app_items",
        kind: "r",
        persistence: "p",
        owner: target.role,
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
        table_name: "app_items",
        name: "app_items_guard",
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
  const targetIdentitySha256 = sha256(
    stableJson({
      databaseName: target.databaseName,
      databaseOid: target.databaseOid,
      databaseOwner: target.databaseOwner,
      role: target.role,
      host: target.serverAddress,
      port: target.serverPort,
      serverVersionNum: target.serverVersionNum,
    }),
  );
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
  const appRoutine = routineFixture();
  const appTrigger = {
    ...triggerFixture(appRoutine),
    table_name: "app_items",
    name: "app_items_guard",
    definition:
      "CREATE TRIGGER app_items_guard BEFORE INSERT ON public.app_items ...",
  };
  inventory.sections.schemas.push({ name: "public", owner: target.role });
  inventory.sections.tablesAndColumns.push({
    schema: "public",
    name: "app_items",
    kind: "r",
    ordinal: 1,
    column_name: "id",
    type: "integer",
  });
  inventory.sections.routines.push(appRoutine);
  inventory.sections.triggers.push(appTrigger);
  const emptyPrefixInventory = {
    formatVersion: 2,
    sections: Object.fromEntries(sectionNames.map((name) => [name, []])),
  } as unknown as CompleteCatalogInventoryV2;
  emptyPrefixInventory.sections.schemas.push({
    name: "public",
    owner: target.role,
  });
  const emptyPrefixSupplemental: SupplementalCatalogInventory = {
    ...supplemental,
    relations: [],
    routines: [],
    triggers: [],
  };
  const put = async (path: string, value: unknown) => {
    const bytes = stableJson(value);
    const fullPath = resolve(evidenceRoot, path);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, bytes, "utf8");
    return { path, sha256: sha256(bytes) };
  };
  const catalogReferences: RuntimeEvidenceManifest["catalogReferences"] = [];
  for (const throughOrdinal of [
    -1,
    ...Array.from({ length: 13 }, (_, n) => n),
  ]) {
    const prefixInventory =
      throughOrdinal === -1 ? emptyPrefixInventory : inventory;
    const prefixSupplemental =
      throughOrdinal === -1 ? emptyPrefixSupplemental : supplemental;
    const inventoryRef = await put(
      `catalog/${throughOrdinal}/inventory.json`,
      prefixInventory,
    );
    const supplementalRef = await put(
      `catalog/${throughOrdinal}/supplemental.json`,
      prefixSupplemental,
    );
    const receipt = {
      protocol: 1,
      kind: "canonical-prefix-catalog",
      throughOrdinal,
      inventorySha256: inventoryRef.sha256,
      supplementalSha256: supplementalRef.sha256,
      targetIdentitySha256,
      collectorCommit: P2_SOURCE_COMMIT,
      canonicalManifestSha256: CANONICAL_MANIFEST_SHA256,
      sourceCommit: "synthetic-test-fixture",
      serverVersionNum: target.serverVersionNum,
      serverIdentityAttestationSha256: target.serverIdentityAttestationSha256,
      serverAddress: target.serverAddress,
      querySha256: "c".repeat(64),
      status: "complete",
      proofStatus: "independently-root-ratified",
      issuedBy: "root",
      reviewId: "synthetic-test-fixture",
    };
    const receiptRef = await put(
      `catalog/${throughOrdinal}/receipt.json`,
      receipt,
    );
    catalogReferences.push({
      throughOrdinal,
      inventory: inventoryRef,
      supplemental: supplementalRef,
      receipt: receiptRef,
    });
  }
  const p2NativeReceipt = await put("receipts/p2-native.json", {
    protocol: 1,
    status: "native-query-controls-passed",
    collectorCommit: P2_SOURCE_COMMIT,
    querySha256: "d".repeat(64),
    targetIdentitySha256,
    serverIdentityAttestationSha256: target.serverIdentityAttestationSha256,
    serverVersionNum: target.serverVersionNum,
    serverAddress: target.serverAddress,
    issuedBy: "root",
    reviewId: "synthetic-test-fixture",
    proofStatus: "independently-root-ratified",
  });
  const installerInventory = {
    formatVersion: 2,
    sections: Object.fromEntries(sectionNames.map((name) => [name, []])),
  } as unknown as CompleteCatalogInventoryV2;
  installerInventory.sections.schemas.push({
    name: "slowlane_install",
    owner: target.role,
  });
  installerInventory.sections.tablesAndColumns.push({
    schema: "slowlane_install",
    name: "installations",
    kind: "r",
    ordinal: 1,
    column_name: "id",
    type: "text",
  });
  const installerSupplemental: SupplementalCatalogInventory = {
    ...supplemental,
    namespaces: [
      {
        namespace_oid: "12",
        name: "slowlane_install",
        owner: target.role,
        acl: null,
      },
    ],
    relations: [
      {
        schema: "slowlane_install",
        object_oid: "102",
        name: "installations",
        kind: "r",
        persistence: "p",
        owner: target.role,
        acl: null,
        row_security: false,
        force_row_security: false,
        owner_reference: null,
      },
    ],
    routines: [],
    triggers: [],
  };
  const infraInventory = await put(
    "installer/inventory.json",
    installerInventory,
  );
  const infraSupplemental = await put(
    "installer/supplemental.json",
    installerSupplemental,
  );
  const infraReceipt = await put("installer/receipt.json", {
    protocol: 1,
    kind: "installer-infrastructure-fixture",
    ddlSha256: sha256(stableJson(INSTALLER_BOOTSTRAP_DDL)),
    inventorySha256: infraInventory.sha256,
    supplementalSha256: infraSupplemental.sha256,
    targetIdentitySha256,
    serverIdentityAttestationSha256: target.serverIdentityAttestationSha256,
    serverVersionNum: target.serverVersionNum,
    serverAddress: target.serverAddress,
    status: "complete",
    proofStatus: "independently-root-ratified",
    issuedBy: "root",
    reviewId: "synthetic-test-fixture",
  });
  const projectionSpecification = await put("projection.json", {
    protocol: 1,
    status: "independently-root-ratified",
  });
  const admissibilityRecord = await put("admissibility.json", {
    protocol: 1,
    status: "independently-root-ratified",
    files: CANONICAL_FILE_MANIFEST.map((file, ordinal) => ({
      ordinal,
      filename: file.filename,
      sha256: file.sha256,
      reviewStatus: "transactional-whole-file-approved",
      reviewId: "synthetic-test-fixture",
      reviewedBy: "root",
      predecessorThroughOrdinal: ordinal - 1,
      predecessorCatalogSha256: catalogReferences.find(
        ({ throughOrdinal }) => throughOrdinal === ordinal - 1,
      )?.inventory.sha256,
      runtimePredicateSha256: projectionSpecification.sha256,
      serverVersionNum: target.serverVersionNum,
      extensionPreconditions:
        ordinal === 9
          ? [
              {
                name: "pgcrypto",
                beforePrefix: 8,
                afterPrefix: 9,
                schema: "public",
                version: "1.4",
                beforeState: "absent",
                afterState: "present",
                sqlSha256: file.sha256,
                controlFileSha256: "e".repeat(64),
                privilegeReviewId: "synthetic-test-fixture",
              },
            ]
          : [],
    })),
  });
  const canonicalInputs = [];
  for (const path of canonicalInputPaths()) {
    const bytes = await readFile(resolve(repoRoot, path), "utf8");
    canonicalInputs.push({ path, sha256: sha256(bytes) });
  }
  const manifest = {
    protocol: 1,
    purpose: "slowlane-canonical-metadata-runtime-evidence",
    p2NativeReceipt,
    canonicalInputs,
    catalogReferences,
    installerInfrastructure: {
      ddlSha256: sha256(stableJson(INSTALLER_BOOTSTRAP_DDL)),
      inventory: infraInventory,
      supplemental: infraSupplemental,
      receipt: infraReceipt,
    },
    admissibilityRecord,
    projectionSpecification,
  };
  const manifestBytes = stableJson(manifest);
  const manifestSha256 = sha256(manifestBytes);
  const manifestPath = "manifest.json";
  await writeFile(resolve(evidenceRoot, manifestPath), manifestBytes, "utf8");
  const references = [
    p2NativeReceipt,
    ...catalogReferences.flatMap(
      ({ inventory: inv, supplemental: supp, receipt }) => [inv, supp, receipt],
    ),
    infraInventory,
    infraSupplemental,
    infraReceipt,
    admissibilityRecord,
    projectionSpecification,
  ];
  const bundleSha256 = sha256(
    stableJson({
      manifestSha256,
      artifacts: references.map(({ path, sha256: digest }) => ({
        path,
        sha256: digest,
      })),
    }),
  );
  const envelope = {
    target,
    evidenceBundle: {
      rootPath: `apps/web/scripts/recovery/.work/canonical-runtime-evidence/synthetic-${fixtureId}`,
      manifestPath,
      manifestSha256,
      bundleSha256,
    },
  } as RuntimeBindingEnvelope;
  try {
    const evidence = await loadRuntimeEvidence({
      repoRoot,
      webRoot: "",
      envelope,
    });
    const canonicalFiles: Record<string, { contents: string; sha256: string }> =
      {};
    for (const file of CANONICAL_FILE_MANIFEST) {
      canonicalFiles[file.filename] = {
        contents: await readFile(
          resolve(repoRoot, "apps/web/drizzle", file.filename),
          "utf8",
        ),
        sha256: file.sha256,
      };
    }
    return {
      repoRoot,
      fixtureId,
      evidence,
      envelope,
      canonicalFiles,
      cleanup: () => rm(evidenceRoot, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(evidenceRoot, { recursive: true, force: true });
    throw error;
  }
}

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
  it("passes source preflight and creates the production binding from a complete synthetic evidence bundle", async () => {
    const fixture = await syntheticEvidenceFixture();
    const preflightRoot = resolve(
      fixture.repoRoot,
      `apps/web/scripts/recovery/.work/preflight-${fixture.fixtureId}`,
    );
    try {
      const webRoot = resolve(fixture.repoRoot, "apps/web");
      const source = await observeRuntimeSource({
        cwd: fixture.repoRoot,
        webRoot,
      });
      const now = Date.now();
      const issuedAt = new Date(now - 1_000).toISOString();
      const expiresAt = new Date(now + 60 * 60_000).toISOString();
      const grant = {
        protocol: 1,
        grantId: `synthetic-${fixture.fixtureId}`,
        issuedBy: "root",
        issuedAt,
        expiresAt,
        mode: "proposal",
        source: {
          commit: P4_SOURCE_COMMIT,
          treeSha256: P4_SOURCE_TREE_SHA256,
          manifestSha256: CANONICAL_MANIFEST_SHA256,
          allowedPaths: [...canonicalGrantAllowedPaths()],
        },
        target: {
          databaseIdentitySha256:
            fixture.envelope.target.databaseIdentitySha256,
          role: fixture.envelope.target.role,
          databaseName: fixture.envelope.target.databaseName,
          host: `${fixture.envelope.target.clientHost}:${fixture.envelope.target.clientPort}`,
        },
        budgets: {
          connectMs: 5_000,
          lockMs: 2_000,
          statementMs: 10_000,
          inspectionMs: 5_000,
          fileMs: 60_000,
          runMs: 300_000,
          postFailureInspectionMs: 15_000,
          cleanupMs: 5_000,
        },
        adoptionAttestationSha256: null,
      };
      const grantBytes = stableJson(grant);
      const grantSha256 = sha256(grantBytes);
      const envelope: RuntimeBindingEnvelope = {
        protocol: 1,
        purpose: RUNTIME_BINDING_PURPOSE,
        issuedBy: "root",
        issuedAt,
        expiresAt,
        canonicalGrantSha256: grantSha256,
        canonicalMode: "proposal",
        runtimeSource: {
          commit: source.commit,
          treeSha256: source.treeSha256,
          files: source.files,
        },
        dependencies: {
          p4Commit: source.p4Commit,
          p4TreeSha256: source.p4TreeSha256,
          p2Commit: source.p2Commit,
          p2TreeSha256: source.p2TreeSha256,
          lockfileSha256: source.lockfileSha256,
          nodeVersion: source.nodeVersion,
          pnpmVersion: source.pnpmVersion,
          postgresVersion: source.postgresVersion,
          drizzleKitVersion: source.drizzleKitVersion,
          drizzleOrmVersion: source.drizzleOrmVersion,
        },
        target: fixture.envelope.target,
        evidenceBundle: fixture.envelope.evidenceBundle,
        modeAuthorities: [
          {
            mode: "proposal",
            authority: "read-only-proposal",
            expiresAt,
            budgets: {
              connectMs: 5_000,
              lockMs: 2_000,
              statementMs: 10_000,
              inspectionMs: 5_000,
              fileMs: 60_000,
              runMs: 300_000,
              cleanupMs: 5_000,
            },
          },
        ],
      };
      const envelopeBytes = stableJson(envelope);
      await mkdir(preflightRoot, { recursive: true });
      const grantPath = resolve(preflightRoot, "grant.json");
      const envelopePath = resolve(preflightRoot, "envelope.json");
      await writeFile(grantPath, grantBytes, "utf8");
      await writeFile(envelopePath, envelopeBytes, "utf8");
      const preflightInput = {
        repoRoot: fixture.repoRoot,
        webRoot,
        grantPath,
        grantSha256,
        envelopePath,
        envelopeSha256: sha256(envelopeBytes),
        now,
      };
      const preflight = await validateRuntimePreflight(preflightInput);
      expect(preflight.evidence.missingProofs).toEqual([]);
      const binding = createCanonicalCatalogBinding({
        evidence: preflight.evidence,
        envelope: preflight.envelope,
        canonicalFiles: fixture.canonicalFiles,
      });
      expect(binding).toHaveProperty("captureCompleteCatalog");
      expect(binding).toHaveProperty("assertCanonicalPrefix");
      const emptyReference = fixture.evidence.manifest.catalogReferences.find(
        ({ throughOrdinal }) => throughOrdinal === -1,
      );
      if (!emptyReference)
        throw new Error("Synthetic empty reference is absent");
      const installerInventoryRef =
        fixture.evidence.manifest.installerInfrastructure.inventory;
      const installerSupplementalRef =
        fixture.evidence.manifest.installerInfrastructure.supplemental;
      const parseEvidence = <T>(path: string): T => {
        const bytes = fixture.evidence.artifacts.get(path);
        if (!bytes)
          throw new Error(`Synthetic fixture artifact missing: ${path}`);
        return JSON.parse(bytes) as T;
      };
      const appReference = fixture.evidence.manifest.catalogReferences.find(
        ({ throughOrdinal }) => throughOrdinal === 12,
      );
      if (!appReference) throw new Error("Synthetic app reference is absent");
      const appReferenceInventory = parseEvidence<CompleteCatalogInventoryV2>(
        appReference.inventory.path,
      );
      const appReferenceSupplemental =
        parseEvidence<SupplementalCatalogInventory>(
          appReference.supplemental.path,
        );
      const liveAppInventory = structuredClone(appReferenceInventory);
      const liveInstallerInventory = parseEvidence<CompleteCatalogInventoryV2>(
        installerInventoryRef.path,
      );
      liveAppInventory.sections.schemas.push(
        ...liveInstallerInventory.sections.schemas,
      );
      liveAppInventory.sections.tablesAndColumns.push(
        ...liveInstallerInventory.sections.tablesAndColumns,
      );
      liveAppInventory.sections.routines[0].routine_oid = "1101";
      liveAppInventory.sections.triggers[0].trigger_oid = "2201";
      liveAppInventory.sections.triggers[0].function_oid = "1101";
      liveAppInventory.sections.triggers[0].routine_oid = "1101";
      liveAppInventory.sections.triggers[0].routine.routine_oid = "1101";
      const liveAppSupplemental = structuredClone(appReferenceSupplemental);
      const liveInstallerSupplemental =
        parseEvidence<SupplementalCatalogInventory>(
          installerSupplementalRef.path,
        );
      liveAppSupplemental.namespaces[0].namespace_oid = "91";
      liveAppSupplemental.relations[0].object_oid = "9201";
      liveAppSupplemental.routines[0].object_oid = "1101";
      liveAppSupplemental.triggers[0].trigger_oid = "2201";
      liveAppSupplemental.triggers[0].object_oid = "2201";
      liveAppSupplemental.triggers[0].function_oid = "1101";
      liveAppSupplemental.namespaces.push(
        ...liveInstallerSupplemental.namespaces.map((row) => ({
          ...row,
          namespace_oid: "92",
        })),
      );
      liveAppSupplemental.relations.push(
        ...liveInstallerSupplemental.relations.map((row) => ({
          ...row,
          object_oid: "9202",
        })),
      );
      assertExactCatalogProjection(
        applicationCatalogProjectionWithoutInstaller(
          liveAppInventory,
          liveAppSupplemental,
        ),
        catalogProjection(
          appReferenceInventory,
          appReferenceSupplemental,
          fixture.envelope.target,
        ),
      );
      assertExactCatalogProjection(
        installerCatalogProjection(liveAppInventory, liveAppSupplemental),
        installerCatalogProjection(
          liveInstallerInventory,
          liveInstallerSupplemental,
        ),
      );
      const capturedRows = parseEvidence<CompleteCatalogInventoryV2>(
        emptyReference.inventory.path,
      );
      const installerRows = parseEvidence<CompleteCatalogInventoryV2>(
        installerInventoryRef.path,
      );
      const capturedSupplemental = parseEvidence<SupplementalCatalogInventory>(
        emptyReference.supplemental.path,
      );
      const installerSupplemental = parseEvidence<SupplementalCatalogInventory>(
        installerSupplementalRef.path,
      );
      capturedRows.sections.schemas.push(
        ...installerRows.sections.schemas.filter(
          (row) => row.name === "slowlane_install",
        ),
      );
      capturedRows.sections.tablesAndColumns.push(
        ...installerRows.sections.tablesAndColumns,
      );
      capturedRows.sections.drizzleInfrastructure.push(
        { name: "__drizzle_migrations", kind: "r", owner_reference: null },
        {
          name: "__drizzle_migrations_pkey",
          kind: "i",
          owner_reference: "drizzle.__drizzle_migrations",
        },
        {
          name: "__drizzle_migrations_id_seq",
          kind: "S",
          owner_reference: "drizzle.__drizzle_migrations.id",
        },
      );
      capturedSupplemental.namespaces.push(...installerSupplemental.namespaces);
      capturedSupplemental.relations.push(...installerSupplemental.relations);
      const supplementalRows: Record<string, Array<Record<string, unknown>>> = {
        target: [
          {
            database_oid: fixture.envelope.target.databaseOid,
            database_name: fixture.envelope.target.databaseName,
            session_user: fixture.envelope.target.sessionUser,
            role: fixture.envelope.target.role,
            database_owner: fixture.envelope.target.databaseOwner,
            server_address: fixture.envelope.target.serverAddress,
            server_port: fixture.envelope.target.serverPort,
            server_version_num: fixture.envelope.target.serverVersionNum,
          },
        ],
        ...Object.fromEntries(
          Object.entries(capturedSupplemental).filter(
            ([key]) => key !== "protocol" && key !== "target",
          ),
        ),
      };
      const p2Routes: Array<[string, string]> = [
        ["schemas", "SELECT n.nspname AS name, pg_get_userbyid"],
        [
          "drizzleInfrastructure",
          "SELECT c.relname AS name, c.relkind AS kind",
        ],
        ["tablesAndColumns", "a.attnum AS ordinal"],
        ["enums", "array_agg(e.enumlabel"],
        ["userTypes", "t.typtype AS kind"],
        ["constraints", "con.conname AS name"],
        ["indexes", "pg_get_indexdef(i.oid) AS definition"],
        ["sequences", "seq.seqstart AS start_value"],
        ["views", "pg_get_viewdef(c.oid, true) AS definition"],
        ["policies", "p.polname AS name"],
        ["triggers", "pg_get_triggerdef(t.oid, true) AS definition"],
        ["extensions", "e.extname AS name, e.extversion AS version"],
      ];
      const query = async (sql: string) => {
        const supplementalSection = Object.entries(
          SUPPLEMENTAL_CATALOG_SQL,
        ).find(([, queryText]) => queryText === sql)?.[0];
        if (supplementalSection)
          return supplementalRows[supplementalSection] ?? [];
        if (sql.includes("recovery:complete-catalog-v2:routines")) return [];
        if (sql.includes("recovery:complete-catalog-v2:extension-membership"))
          return [];
        if (sql.includes("recovery:complete-catalog-v2:triggers")) return [];
        const route = p2Routes.find(([, marker]) => sql.includes(marker));
        if (!route) throw new Error("Unknown synthetic P2 query");
        return capturedRows.sections[
          route[0] as keyof typeof capturedRows.sections
        ];
      };
      const captured = await binding.captureCompleteCatalog(query);
      binding.assertCompleteCatalogV2(captured);
      binding.assertInstallerInfrastructure(captured, true);
      binding.assertCanonicalPrefix(captured, -1);
      binding.assertFreshTargetEmpty(captured);
      binding.assertCanonicalFileAdmissible(captured, 0);
      expect(() =>
        binding.assertInstallerInfrastructure(captured, false),
      ).toThrow(/installer namespace exists before authorized bootstrap/);
      await writeFile(envelopePath, `${envelopeBytes} `, "utf8");
      await expect(validateRuntimePreflight(preflightInput)).rejects.toThrow(
        /runtime envelope bytes changed/,
      );
    } finally {
      await rm(preflightRoot, { recursive: true, force: true });
      await fixture.cleanup();
    }
  });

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
    const withInstaller = structuredClone(inventory);
    withInstaller.sections.schemas.push({
      name: "slowlane_install",
      owner: "owner",
    });
    withInstaller.sections.tablesAndColumns.push({
      schema: "slowlane_install",
      name: "installations",
      kind: "r",
      ordinal: 1,
      column_name: "id",
      type: "text",
    });
    const installerSupplemental = structuredClone(supplemental);
    installerSupplemental.namespaces.push({
      namespace_oid: "12",
      name: "slowlane_install",
      owner: "owner",
      acl: null,
    });
    installerSupplemental.relations.push({
      schema: "slowlane_install",
      object_oid: "102",
      name: "installations",
      kind: "r",
      persistence: "p",
      owner: "owner",
      acl: null,
      row_security: false,
      force_row_security: false,
      owner_reference: null,
    });
    assertExactCatalogProjection(
      applicationCatalogProjectionWithoutInstaller(
        withInstaller,
        installerSupplemental,
      ),
      projection,
    );
    const installerOnly = installerCatalogProjection(
      withInstaller,
      installerSupplemental,
    );
    const installerTables = (
      installerOnly.application as Record<
        string,
        Array<Record<string, unknown>>
      >
    ).tablesAndColumns;
    expect(installerTables).toHaveLength(1);
    expect(installerTables[0].schema).toBe("slowlane_install");
    expect(installerOnly.supplemental).not.toHaveProperty("protocol");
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
