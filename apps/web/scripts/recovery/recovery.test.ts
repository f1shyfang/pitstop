import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertCatalogMatchesUnion,
  assertCredentialFkSemantics,
  type CatalogInventory,
  UNSUPPORTED_SEMANTICS,
} from "./catalog";
import { assertUrlMatchesGrant, validateGrantShape } from "./grant";
import { verifyInheritedHistory } from "./history";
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
import { assertExpectedUnion, collectSchemaUnion } from "./schema-union";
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
    expect(UNSUPPORTED_SEMANTICS).toHaveLength(1);
    expect(UNSUPPORTED_SEMANTICS[0].migration).toBe("0007_publishing.sql");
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
});
