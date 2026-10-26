import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { SQL } from "drizzle-orm";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { brandMediaLinks } from "./media-schema";
import * as schema from "./schema";

const canonicalMigrationSha256 =
  "0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea";
const brandKitMigrationSha256 =
  "5ad9ef814520f3991d43546bf42dc8e4618d1a0a98461e48cfd285ef01618825";
const canonicalMigrationUrl = new URL(
  "../../../../drizzle/0003_brand.sql",
  import.meta.url,
);
const brandKitMigrationUrl = new URL(
  "../../../../drizzle/0013_brand_demo_refresh_admission.sql",
  import.meta.url,
);
const dialect = new PgDialect();

const tables = [
  schema.brandProfiles,
  schema.brandRules,
  schema.brandPromotions,
  schema.brandProducts,
  schema.brandCommandReceipts,
  schema.brandRefreshJobs,
  brandMediaLinks,
] as const;

function getSchemaName(schemaName: string | undefined) {
  return schemaName === undefined ? "public" : schemaName;
}

function sqlText(value: Parameters<typeof dialect.sqlToQuery>[0]) {
  return dialect.sqlToQuery(value).sql;
}

type ColumnDefault =
  | { kind: "absent" }
  | { kind: "sql"; expression: string }
  | { kind: "value"; value: unknown };

function columnDefault(
  column: ReturnType<typeof getTableConfig>["columns"][number],
): ColumnDefault {
  if (!column.hasDefault) return { kind: "absent" };
  if (column.default instanceof SQL) {
    return { kind: "sql", expression: sqlText(column.default) };
  }
  return { kind: "value", value: column.default };
}

function indexColumnName(column: object) {
  return "name" in column && typeof column.name === "string"
    ? column.name
    : "<expression>";
}

describe("Brand typed metadata against canonical 0003 plus additive 0013", () => {
  it("matches the pinned seven-table schema inventory", async () => {
    const migration = await readFile(canonicalMigrationUrl);
    expect(createHash("sha256").update(migration).digest("hex")).toBe(
      canonicalMigrationSha256,
    );

    const configs = tables.map((table) => getTableConfig(table));
    expect(
      configs.map((config) => ({
        schema: getSchemaName(config.schema),
        table: config.name,
      })),
    ).toEqual([
      { schema: "public", table: "brand_profiles" },
      { schema: "public", table: "brand_rules" },
      { schema: "public", table: "brand_promotions" },
      { schema: "public", table: "brand_products" },
      { schema: "public", table: "brand_command_receipts" },
      { schema: "public", table: "brand_refresh_jobs" },
      { schema: "public", table: "brand_media_links" },
    ]);

    expect(
      configs.reduce((count, config) => count + config.columns.length, 0),
    ).toBe(66);
    expect(
      configs.map((config) => [
        config.name,
        config.columns.map((column) => column.name),
      ]),
    ).toEqual([
      [
        "brand_profiles",
        [
          "id",
          "workspace_id",
          "revision",
          "website",
          "fields",
          "selling_mode",
          "service_description",
          "pronunciation",
          "created_at",
          "updated_at",
        ],
      ],
      [
        "brand_rules",
        [
          "id",
          "workspace_id",
          "profile_id",
          "kind",
          "text",
          "normalized_text",
          "ordinal",
          "created_at",
        ],
      ],
      [
        "brand_promotions",
        ["workspace_id", "profile_id", "text", "last_day", "updated_at"],
      ],
      [
        "brand_products",
        [
          "id",
          "workspace_id",
          "profile_id",
          "name",
          "description",
          "price_display",
          "archived_at",
          "revision",
          "created_at",
          "updated_at",
        ],
      ],
      [
        "brand_command_receipts",
        [
          "id",
          "workspace_id",
          "actor_id",
          "idempotency_key",
          "operation",
          "payload_hash",
          "response",
          "created_at",
        ],
      ],
      [
        "brand_refresh_jobs",
        [
          "id",
          "workspace_id",
          "profile_id",
          "initiated_by",
          "website_snapshot",
          "base_knowledge_revision",
          "job_revision",
          "status",
          "suggestions",
          "adapter_version",
          "attempt_count",
          "lease_expires_at",
          "claim_token",
          "error_code",
          "created_at",
          "updated_at",
        ],
      ],
      [
        "brand_media_links",
        [
          "id",
          "workspace_id",
          "profile_id",
          "asset_id",
          "asset_version",
          "usage",
          "product_id",
          "ordinal",
          "created_at",
        ],
      ],
    ]);

    expect(
      configs.map((config) => [
        config.name,
        config.columns.map((column) => {
          const defaultValue = columnDefault(column);
          const defaultText =
            defaultValue.kind === "absent"
              ? "absent"
              : defaultValue.kind === "sql"
                ? `sql:${defaultValue.expression}`
                : `value:${JSON.stringify(defaultValue.value)}`;
          return [
            column.name,
            column.getSQLType(),
            column.notNull ? "not-null" : "nullable",
            defaultText,
            column.primary ? "primary" : "not-primary",
          ].join("|");
        }),
      ]),
    ).toEqual([
      [
        "brand_profiles",
        [
          "id|uuid|not-null|sql:gen_random_uuid()|primary",
          "workspace_id|uuid|not-null|absent|not-primary",
          "revision|integer|not-null|value:0|not-primary",
          "website|jsonb|nullable|absent|not-primary",
          "fields|jsonb|not-null|value:{}|not-primary",
          'selling_mode|varchar(16)|not-null|value:"products"|not-primary',
          "service_description|jsonb|nullable|absent|not-primary",
          "pronunciation|jsonb|not-null|value:{}|not-primary",
          "created_at|timestamp with time zone|not-null|sql:now()|not-primary",
          "updated_at|timestamp with time zone|not-null|sql:now()|not-primary",
        ],
      ],
      [
        "brand_rules",
        [
          "id|uuid|not-null|sql:gen_random_uuid()|primary",
          "workspace_id|uuid|not-null|absent|not-primary",
          "profile_id|uuid|not-null|absent|not-primary",
          "kind|varchar(8)|not-null|absent|not-primary",
          "text|varchar(500)|not-null|absent|not-primary",
          "normalized_text|varchar(500)|not-null|absent|not-primary",
          "ordinal|integer|not-null|absent|not-primary",
          "created_at|timestamp with time zone|not-null|sql:now()|not-primary",
        ],
      ],
      [
        "brand_promotions",
        [
          "workspace_id|uuid|not-null|absent|not-primary",
          "profile_id|uuid|not-null|absent|not-primary",
          "text|varchar(2000)|not-null|absent|not-primary",
          "last_day|date|nullable|absent|not-primary",
          "updated_at|timestamp with time zone|not-null|sql:now()|not-primary",
        ],
      ],
      [
        "brand_products",
        [
          "id|uuid|not-null|sql:gen_random_uuid()|primary",
          "workspace_id|uuid|not-null|absent|not-primary",
          "profile_id|uuid|not-null|absent|not-primary",
          "name|varchar(200)|not-null|absent|not-primary",
          'description|varchar(4000)|not-null|value:""|not-primary',
          'price_display|varchar(200)|not-null|value:""|not-primary',
          "archived_at|timestamp with time zone|nullable|absent|not-primary",
          "revision|integer|not-null|value:1|not-primary",
          "created_at|timestamp with time zone|not-null|sql:now()|not-primary",
          "updated_at|timestamp with time zone|not-null|sql:now()|not-primary",
        ],
      ],
      [
        "brand_command_receipts",
        [
          "id|uuid|not-null|sql:gen_random_uuid()|primary",
          "workspace_id|uuid|not-null|absent|not-primary",
          "actor_id|uuid|not-null|absent|not-primary",
          "idempotency_key|uuid|not-null|absent|not-primary",
          "operation|varchar(80)|not-null|absent|not-primary",
          "payload_hash|varchar(64)|not-null|absent|not-primary",
          "response|jsonb|not-null|absent|not-primary",
          "created_at|timestamp with time zone|not-null|sql:now()|not-primary",
        ],
      ],
      [
        "brand_refresh_jobs",
        [
          "id|uuid|not-null|sql:gen_random_uuid()|primary",
          "workspace_id|uuid|not-null|absent|not-primary",
          "profile_id|uuid|not-null|absent|not-primary",
          "initiated_by|uuid|not-null|absent|not-primary",
          "website_snapshot|varchar(2048)|not-null|absent|not-primary",
          "base_knowledge_revision|integer|not-null|absent|not-primary",
          "job_revision|integer|not-null|value:1|not-primary",
          'status|varchar(16)|not-null|value:"queued"|not-primary',
          "suggestions|jsonb|not-null|value:[]|not-primary",
          "adapter_version|varchar(100)|nullable|absent|not-primary",
          "attempt_count|integer|not-null|value:0|not-primary",
          "lease_expires_at|timestamp with time zone|nullable|absent|not-primary",
          "claim_token|uuid|nullable|absent|not-primary",
          "error_code|varchar(80)|nullable|absent|not-primary",
          "created_at|timestamp with time zone|not-null|sql:now()|not-primary",
          "updated_at|timestamp with time zone|not-null|sql:now()|not-primary",
        ],
      ],
      [
        "brand_media_links",
        [
          "id|uuid|not-null|sql:gen_random_uuid()|primary",
          "workspace_id|uuid|not-null|absent|not-primary",
          "profile_id|uuid|not-null|absent|not-primary",
          "asset_id|uuid|not-null|absent|not-primary",
          "asset_version|varchar(160)|not-null|absent|not-primary",
          "usage|varchar(32)|not-null|absent|not-primary",
          "product_id|uuid|nullable|absent|not-primary",
          "ordinal|integer|not-null|absent|not-primary",
          "created_at|timestamp with time zone|not-null|sql:now()|not-primary",
        ],
      ],
    ]);

    expect(
      configs.flatMap((config) =>
        config.columns
          .filter(
            (column) =>
              column.generatedIdentity !== undefined ||
              column.generated !== undefined,
          )
          .map((column) => [config.name, column.name]),
      ),
    ).toEqual([]);

    const inlinePrimaryKeys = configs.flatMap((config) =>
      config.columns
        .filter((column) => column.primary)
        .map((column) => ({ table: config.name, column: column.name })),
    );
    expect(inlinePrimaryKeys).toEqual([
      { table: "brand_profiles", column: "id" },
      { table: "brand_rules", column: "id" },
      { table: "brand_products", column: "id" },
      { table: "brand_command_receipts", column: "id" },
      { table: "brand_refresh_jobs", column: "id" },
      { table: "brand_media_links", column: "id" },
    ]);
    expect(configs.flatMap((config) => config.primaryKeys)).toHaveLength(0);
  });

  it("retains the eight 0003 unique constraints and models additive 0013 unique indexes", async () => {
    const uniqueConstraints = tables.flatMap((table) => {
      const config = getTableConfig(table);
      return config.uniqueConstraints.map((constraint) => ({
        table: config.name,
        name: constraint.name,
        columns: constraint.columns.map((column) => column.name),
        nullsNotDistinct: constraint.nullsNotDistinct,
      }));
    });

    expect(uniqueConstraints).toEqual([
      {
        table: "brand_profiles",
        name: "brand_profiles_workspace_id_key",
        columns: ["workspace_id"],
        nullsNotDistinct: false,
      },
      {
        table: "brand_profiles",
        name: "brand_profiles_workspace_id_uq",
        columns: ["workspace_id", "id"],
        nullsNotDistinct: false,
      },
      {
        table: "brand_rules",
        name: "brand_rules_profile_kind_normalized_uq",
        columns: ["profile_id", "kind", "normalized_text"],
        nullsNotDistinct: false,
      },
      {
        table: "brand_rules",
        name: "brand_rules_profile_kind_ordinal_uq",
        columns: ["profile_id", "kind", "ordinal"],
        nullsNotDistinct: false,
      },
      {
        table: "brand_promotions",
        name: "brand_promotions_profile_uq",
        columns: ["profile_id"],
        nullsNotDistinct: false,
      },
      {
        table: "brand_products",
        name: "brand_products_workspace_id_uq",
        columns: ["workspace_id", "id"],
        nullsNotDistinct: false,
      },
      {
        table: "brand_products",
        name: "brand_products_workspace_profile_id_uq",
        columns: ["workspace_id", "profile_id", "id"],
        nullsNotDistinct: false,
      },
      {
        table: "brand_command_receipts",
        name: "brand_command_receipts_scope_key_uq",
        columns: ["workspace_id", "actor_id", "idempotency_key"],
        nullsNotDistinct: false,
      },
    ]);

    const standaloneIndexes = tables.flatMap((table) =>
      getTableConfig(table).indexes.map((index) => ({
        name: index.config.name,
        unique: index.config.unique,
      })),
    );
    expect(standaloneIndexes.filter((index) => index.unique)).toEqual([
      {
        name: "brand_refresh_jobs_one_active_workspace_uq",
        unique: true,
      },
      {
        name: "brand_media_links_collection_asset_no_product_uq",
        unique: true,
      },
      {
        name: "brand_media_links_collection_asset_product_uq",
        unique: true,
      },
      {
        name: "brand_media_links_collection_order_no_product_uq",
        unique: true,
      },
      {
        name: "brand_media_links_collection_order_product_uq",
        unique: true,
      },
      {
        name: "brand_media_links_product_demo_one_uq",
        unique: true,
      },
      { name: "brand_media_links_pronunciation_one_uq", unique: true },
    ]);
    const migration = await readFile(brandKitMigrationUrl, "utf8");
    expect(createHash("sha256").update(migration).digest("hex")).toBe(
      brandKitMigrationSha256,
    );
    expect(migration).toContain(
      "CREATE UNIQUE INDEX brand_media_links_product_demo_one_uq",
    );
    expect(migration).toContain(
      "CREATE UNIQUE INDEX brand_refresh_jobs_one_active_workspace_uq",
    );
  });

  it("retains canonical checks and foreign keys while matching 0013 index deltas", async () => {
    const checks = tables.flatMap((table) => {
      const config = getTableConfig(table);
      return config.checks.map((constraint) => ({
        table: config.name,
        name: constraint.name,
        expression: sqlText(constraint.value),
      }));
    });
    expect(checks).toEqual([
      {
        table: "brand_profiles",
        name: "brand_profiles_revision_check",
        expression: '"brand_profiles"."revision" >= 0',
      },
      {
        table: "brand_profiles",
        name: "brand_profiles_selling_mode_check",
        expression:
          "\"brand_profiles\".\"selling_mode\" in ('products', 'service')",
      },
      {
        table: "brand_rules",
        name: "brand_rules_kind_check",
        expression: "\"brand_rules\".\"kind\" in ('do', 'dont')",
      },
      {
        table: "brand_rules",
        name: "brand_rules_ordinal_check",
        expression: '"brand_rules"."ordinal" >= 0',
      },
      {
        table: "brand_products",
        name: "brand_products_revision_check",
        expression: '"brand_products"."revision" > 0',
      },
      {
        table: "brand_refresh_jobs",
        name: "brand_refresh_jobs_base_knowledge_revision_check",
        expression: '"brand_refresh_jobs"."base_knowledge_revision" >= 0',
      },
      {
        table: "brand_refresh_jobs",
        name: "brand_refresh_jobs_job_revision_check",
        expression: '"brand_refresh_jobs"."job_revision" > 0',
      },
      {
        table: "brand_refresh_jobs",
        name: "brand_refresh_jobs_attempt_count_check",
        expression: '"brand_refresh_jobs"."attempt_count" between 0 and 2',
      },
      {
        table: "brand_refresh_jobs",
        name: "brand_refresh_jobs_status_check",
        expression:
          "\"brand_refresh_jobs\".\"status\" in ('queued','running','succeeded','failed','dismissed','applied')",
      },
      {
        table: "brand_media_links",
        name: "brand_media_links_usage_check",
        expression:
          "\"brand_media_links\".\"usage\" in ('logo','product_image','general_photo','general_footage','past_ad','demo','pronunciation')",
      },
      {
        table: "brand_media_links",
        name: "brand_media_links_collection_valid",
        expression:
          '("brand_media_links"."usage" = \'product_image\' and "brand_media_links"."product_id" is not null) or ("brand_media_links"."usage" = \'demo\') or ("brand_media_links"."usage" not in (\'product_image\',\'demo\') and "brand_media_links"."product_id" is null)',
      },
      {
        table: "brand_media_links",
        name: "brand_media_links_ordinal_check",
        expression: '"brand_media_links"."ordinal" >= 0',
      },
    ]);

    const foreignKeys = tables.flatMap((table) => {
      const config = getTableConfig(table);
      return config.foreignKeys.map((foreignKey) => {
        const reference = foreignKey.reference();
        const target = getTableConfig(reference.foreignTable);
        return {
          name: foreignKey.getName(),
          fromTable: config.name,
          fromSchema: getSchemaName(config.schema),
          from: reference.columns.map((column) => column.name),
          toTable: target.name,
          toSchema: getSchemaName(target.schema),
          to: reference.foreignColumns.map((column) => column.name),
          onDelete: foreignKey.onDelete,
          onUpdate: foreignKey.onUpdate,
        };
      });
    });
    expect(foreignKeys).toEqual([
      {
        name: "brand_profiles_identity_workspace_fk",
        fromTable: "brand_profiles",
        fromSchema: "public",
        from: ["workspace_id"],
        toTable: "identity_workspaces",
        toSchema: "public",
        to: ["id"],
        onDelete: "cascade",
        onUpdate: "no action",
      },
      {
        name: "brand_rules_profile_fk",
        fromTable: "brand_rules",
        fromSchema: "public",
        from: ["workspace_id", "profile_id"],
        toTable: "brand_profiles",
        toSchema: "public",
        to: ["workspace_id", "id"],
        onDelete: "cascade",
        onUpdate: "no action",
      },
      {
        name: "brand_promotions_profile_fk",
        fromTable: "brand_promotions",
        fromSchema: "public",
        from: ["workspace_id", "profile_id"],
        toTable: "brand_profiles",
        toSchema: "public",
        to: ["workspace_id", "id"],
        onDelete: "cascade",
        onUpdate: "no action",
      },
      {
        name: "brand_products_profile_fk",
        fromTable: "brand_products",
        fromSchema: "public",
        from: ["workspace_id", "profile_id"],
        toTable: "brand_profiles",
        toSchema: "public",
        to: ["workspace_id", "id"],
        onDelete: "cascade",
        onUpdate: "no action",
      },
      {
        name: "brand_command_receipts_identity_workspace_fk",
        fromTable: "brand_command_receipts",
        fromSchema: "public",
        from: ["workspace_id"],
        toTable: "identity_workspaces",
        toSchema: "public",
        to: ["id"],
        onDelete: "cascade",
        onUpdate: "no action",
      },
      {
        name: "brand_refresh_jobs_profile_fk",
        fromTable: "brand_refresh_jobs",
        fromSchema: "public",
        from: ["workspace_id", "profile_id"],
        toTable: "brand_profiles",
        toSchema: "public",
        to: ["workspace_id", "id"],
        onDelete: "cascade",
        onUpdate: "no action",
      },
      {
        name: "brand_media_links_profile_fk",
        fromTable: "brand_media_links",
        fromSchema: "public",
        from: ["workspace_id", "profile_id"],
        toTable: "brand_profiles",
        toSchema: "public",
        to: ["workspace_id", "id"],
        onDelete: "cascade",
        onUpdate: "no action",
      },
      {
        name: "brand_media_links_product_fk",
        fromTable: "brand_media_links",
        fromSchema: "public",
        from: ["workspace_id", "profile_id", "product_id"],
        toTable: "brand_products",
        toSchema: "public",
        to: ["workspace_id", "profile_id", "id"],
        onDelete: "cascade",
        onUpdate: "no action",
      },
    ]);

    const indexes = tables.flatMap((table) => {
      const config = getTableConfig(table);
      return config.indexes.map((index) => ({
        table: config.name,
        name: index.config.name,
        columns: index.config.columns.map(indexColumnName),
        unique: index.config.unique,
        method: index.config.method,
        predicate: index.config.where ? sqlText(index.config.where) : null,
      }));
    });
    expect(indexes).toEqual([
      {
        table: "brand_rules",
        name: "brand_rules_workspace_profile_idx",
        columns: ["workspace_id", "profile_id"],
        unique: false,
        method: "btree",
        predicate: null,
      },
      {
        table: "brand_promotions",
        name: "brand_promotions_workspace_profile_idx",
        columns: ["workspace_id", "profile_id"],
        unique: false,
        method: "btree",
        predicate: null,
      },
      {
        table: "brand_products",
        name: "brand_products_workspace_profile_active_idx",
        columns: ["workspace_id", "profile_id", "archived_at"],
        unique: false,
        method: "btree",
        predicate: null,
      },
      {
        table: "brand_command_receipts",
        name: "brand_command_receipts_created_idx",
        columns: ["created_at"],
        unique: false,
        method: "btree",
        predicate: null,
      },
      {
        table: "brand_refresh_jobs",
        name: "brand_refresh_jobs_workspace_profile_idx",
        columns: ["workspace_id", "profile_id", "created_at"],
        unique: false,
        method: "btree",
        predicate: null,
      },
      {
        table: "brand_refresh_jobs",
        name: "brand_refresh_jobs_workspace_created_idx",
        columns: ["workspace_id", "created_at"],
        unique: false,
        method: "btree",
        predicate: null,
      },
      {
        table: "brand_refresh_jobs",
        name: "brand_refresh_jobs_one_active_workspace_uq",
        columns: ["workspace_id"],
        unique: true,
        method: "btree",
        predicate: "\"brand_refresh_jobs\".\"status\" in ('queued', 'running')",
      },
      {
        table: "brand_media_links",
        name: "brand_media_links_workspace_profile_idx",
        columns: ["workspace_id", "profile_id"],
        unique: false,
        method: "btree",
        predicate: null,
      },
      {
        table: "brand_media_links",
        name: "brand_media_links_product_idx",
        columns: [
          "workspace_id",
          "profile_id",
          "product_id",
          "usage",
          "ordinal",
        ],
        unique: false,
        method: "btree",
        predicate: null,
      },
      {
        table: "brand_media_links",
        name: "brand_media_links_collection_asset_no_product_uq",
        columns: ["workspace_id", "profile_id", "usage", "asset_id"],
        unique: true,
        method: "btree",
        predicate: '"brand_media_links"."product_id" is null',
      },
      {
        table: "brand_media_links",
        name: "brand_media_links_collection_asset_product_uq",
        columns: [
          "workspace_id",
          "profile_id",
          "product_id",
          "usage",
          "asset_id",
        ],
        unique: true,
        method: "btree",
        predicate: '"brand_media_links"."product_id" is not null',
      },
      {
        table: "brand_media_links",
        name: "brand_media_links_collection_order_no_product_uq",
        columns: ["workspace_id", "profile_id", "usage", "ordinal"],
        unique: true,
        method: "btree",
        predicate: '"brand_media_links"."product_id" is null',
      },
      {
        table: "brand_media_links",
        name: "brand_media_links_collection_order_product_uq",
        columns: [
          "workspace_id",
          "profile_id",
          "product_id",
          "usage",
          "ordinal",
        ],
        unique: true,
        method: "btree",
        predicate: '"brand_media_links"."product_id" is not null',
      },
      {
        table: "brand_media_links",
        name: "brand_media_links_product_demo_one_uq",
        columns: ["workspace_id", "profile_id", "product_id"],
        unique: true,
        method: "btree",
        predicate:
          '"brand_media_links"."usage" = \'demo\' and "brand_media_links"."product_id" is not null',
      },
      {
        table: "brand_media_links",
        name: "brand_media_links_pronunciation_one_uq",
        columns: ["workspace_id", "profile_id"],
        unique: true,
        method: "btree",
        predicate: '"brand_media_links"."usage" = \'pronunciation\'',
      },
    ]);
    const migration = await readFile(brandKitMigrationUrl, "utf8");
    expect(migration).toContain("brand_refresh_jobs_workspace_created_idx");
    expect(migration).toContain("brand_refresh_jobs_one_active_workspace_uq");
    expect(migration).toContain("brand_media_links_collection_valid");
    expect(migration).toContain("active_ordinal > 1");
  });
});
