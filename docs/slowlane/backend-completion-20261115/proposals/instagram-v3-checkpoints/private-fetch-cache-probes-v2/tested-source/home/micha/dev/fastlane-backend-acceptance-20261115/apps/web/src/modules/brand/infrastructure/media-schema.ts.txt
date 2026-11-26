import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { brandProducts, brandProfiles } from "./schema";

/** Creative owns asset rows and bytes. This table stores only Brand's tenant-scoped association. */
export const brandMediaLinks = pgTable(
  "brand_media_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    profileId: uuid("profile_id").notNull(),
    assetId: uuid("asset_id").notNull(),
    assetVersion: varchar("asset_version", { length: 160 }).notNull(),
    usage: varchar("usage", { length: 32 }).notNull(),
    productId: uuid("product_id"),
    ordinal: integer("ordinal").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("brand_media_links_workspace_profile_idx").on(
      table.workspaceId,
      table.profileId,
    ),
    index("brand_media_links_product_idx").on(
      table.workspaceId,
      table.profileId,
      table.productId,
      table.usage,
      table.ordinal,
    ),
    uniqueIndex("brand_media_links_collection_asset_no_product_uq")
      .on(table.workspaceId, table.profileId, table.usage, table.assetId)
      .where(sql`${table.productId} is null`),
    uniqueIndex("brand_media_links_collection_asset_product_uq")
      .on(
        table.workspaceId,
        table.profileId,
        table.productId,
        table.usage,
        table.assetId,
      )
      .where(sql`${table.productId} is not null`),
    uniqueIndex("brand_media_links_collection_order_no_product_uq")
      .on(table.workspaceId, table.profileId, table.usage, table.ordinal)
      .where(sql`${table.productId} is null`),
    uniqueIndex("brand_media_links_collection_order_product_uq")
      .on(
        table.workspaceId,
        table.profileId,
        table.productId,
        table.usage,
        table.ordinal,
      )
      .where(sql`${table.productId} is not null`),
    uniqueIndex("brand_media_links_product_demo_one_uq")
      .on(table.workspaceId, table.profileId, table.productId)
      .where(sql`${table.usage} = 'demo' and ${table.productId} is not null`),
    uniqueIndex("brand_media_links_pronunciation_one_uq")
      .on(table.workspaceId, table.profileId)
      .where(sql`${table.usage} = 'pronunciation'`),
    foreignKey({
      name: "brand_media_links_profile_fk",
      columns: [table.workspaceId, table.profileId],
      foreignColumns: [brandProfiles.workspaceId, brandProfiles.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "brand_media_links_product_fk",
      columns: [table.workspaceId, table.profileId, table.productId],
      foreignColumns: [
        brandProducts.workspaceId,
        brandProducts.profileId,
        brandProducts.id,
      ],
    }).onDelete("cascade"),
    check(
      "brand_media_links_usage_check",
      sql`${table.usage} in ('logo','product_image','general_photo','general_footage','past_ad','demo','pronunciation')`,
    ),
    check(
      "brand_media_links_collection_valid",
      sql`(${table.usage} = 'product_image' and ${table.productId} is not null) or (${table.usage} = 'demo') or (${table.usage} not in ('product_image','demo') and ${table.productId} is null)`,
    ),
    check("brand_media_links_ordinal_check", sql`${table.ordinal} >= 0`),
  ],
);
