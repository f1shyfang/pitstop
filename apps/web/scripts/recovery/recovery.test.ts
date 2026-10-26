import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertCatalogMatchesUnion,
  assertCredentialFkSemantics,
  assertDrizzleInfrastructure,
  assertIdentityOwnerMembershipFkSemantics,
  assertUnsupportedSemanticsThrough,
  type CatalogInventory,
  catalogsMatchApplicationObjects,
  UNSUPPORTED_SEMANTICS,
} from "./catalog";
import {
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
import {
  assertRegisteredAdmission,
  createRegisteredConfig,
} from "./registered";
import { assertExpectedUnion, collectSchemaUnion } from "./schema-union";
import { assertAdditiveSmokeSnapshot } from "./smoke";
import { assertToolchain } from "./toolchain";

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
    ).toThrow(/local/);
    expect(() =>
      assertLocalConnectionUrl("postgres://u:p@localhost:5432/production"),
    ).toThrow(/reservation set/);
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
      canonicalMigrations: Object.fromEntries(CANONICAL_MIGRATIONS),
      allowedModes: ["prefix-replay" as const],
      database: {
        host: "127.0.0.1" as const,
        port: 5432,
        name: "slowlane_metadata_prefix_20261026" as const,
        expectedOid: "4321",
        role: "recovery",
      },
      issuedAt: new Date().toISOString(),
    };
    expect(validateGrantShape(grant, "prefix-replay")).toBe(grant);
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
    ).toThrow(/does not match/);
    expect(() =>
      validateGrantShape(
        { ...grant, sourceCommit: "0".repeat(40) },
        "prefix-replay",
      ),
    ).toThrow(/source commit/);
    expect(() =>
      validateGrantShape(
        { ...grant, canonicalMigrations: {} },
        "prefix-replay",
      ),
    ).toThrow(/hash inventory/);
  });

  it("preflights both replay and pull modes against one exact grant identity", () => {
    const base = {
      version: 1 as const,
      purpose: "metadata-recovery" as const,
      sourceCommit: RECOVERY_SOURCE,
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
    const replayGrant = { ...base, allowedModes: ["prefix-replay"] as const };
    const pullGrant = { ...base, allowedModes: ["drizzle-pull"] as const };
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
