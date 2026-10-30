import { sql } from "drizzle-orm";
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { identityWorkspaces } from "@/lib/db/schema";

export const brandProfiles = pgTable(
  "brand_profiles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    revision: integer("revision").notNull().default(0),
    website: jsonb("website"),
    fields: jsonb("fields").notNull().default({}),
    sellingMode: varchar("selling_mode", { length: 16 })
      .notNull()
      .default("products"),
    serviceDescription: jsonb("service_description"),
    pronunciation: jsonb("pronunciation").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("brand_profiles_workspace_id_key").on(table.workspaceId),
    unique("brand_profiles_workspace_id_uq").on(table.workspaceId, table.id),
    foreignKey({
      name: "brand_profiles_identity_workspace_fk",
      columns: [table.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    }).onDelete("cascade"),
    check("brand_profiles_revision_check", sql`${table.revision} >= 0`),
    check(
      "brand_profiles_selling_mode_check",
      sql`${table.sellingMode} in ('products', 'service')`,
    ),
  ],
);

export const brandRules = pgTable(
  "brand_rules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    profileId: uuid("profile_id").notNull(),
    kind: varchar("kind", { length: 8 }).notNull(),
    text: varchar("text", { length: 500 }).notNull(),
    normalizedText: varchar("normalized_text", { length: 500 }).notNull(),
    ordinal: integer("ordinal").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("brand_rules_profile_kind_normalized_uq").on(
      table.profileId,
      table.kind,
      table.normalizedText,
    ),
    unique("brand_rules_profile_kind_ordinal_uq").on(
      table.profileId,
      table.kind,
      table.ordinal,
    ),
    index("brand_rules_workspace_profile_idx").on(
      table.workspaceId,
      table.profileId,
    ),
    foreignKey({
      name: "brand_rules_profile_fk",
      columns: [table.workspaceId, table.profileId],
      foreignColumns: [brandProfiles.workspaceId, brandProfiles.id],
    }).onDelete("cascade"),
    check("brand_rules_kind_check", sql`${table.kind} in ('do', 'dont')`),
    check("brand_rules_ordinal_check", sql`${table.ordinal} >= 0`),
  ],
);

export const brandPromotions = pgTable(
  "brand_promotions",
  {
    workspaceId: uuid("workspace_id").notNull(),
    profileId: uuid("profile_id").notNull(),
    text: varchar("text", { length: 2000 }).notNull(),
    lastDay: date("last_day"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("brand_promotions_profile_uq").on(table.profileId),
    index("brand_promotions_workspace_profile_idx").on(
      table.workspaceId,
      table.profileId,
    ),
    foreignKey({
      name: "brand_promotions_profile_fk",
      columns: [table.workspaceId, table.profileId],
      foreignColumns: [brandProfiles.workspaceId, brandProfiles.id],
    }).onDelete("cascade"),
  ],
);

export const brandProducts = pgTable(
  "brand_products",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    profileId: uuid("profile_id").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    description: varchar("description", { length: 4000 }).notNull().default(""),
    priceDisplay: varchar("price_display", { length: 200 })
      .notNull()
      .default(""),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    revision: integer("revision").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("brand_products_workspace_profile_active_idx").on(
      table.workspaceId,
      table.profileId,
      table.archivedAt,
    ),
    unique("brand_products_workspace_id_uq").on(table.workspaceId, table.id),
    unique("brand_products_workspace_profile_id_uq").on(
      table.workspaceId,
      table.profileId,
      table.id,
    ),
    foreignKey({
      name: "brand_products_profile_fk",
      columns: [table.workspaceId, table.profileId],
      foreignColumns: [brandProfiles.workspaceId, brandProfiles.id],
    }).onDelete("cascade"),
    check("brand_products_revision_check", sql`${table.revision} > 0`),
  ],
);

export const brandCommandReceipts = pgTable(
  "brand_command_receipts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    key: uuid("idempotency_key").notNull(),
    operation: varchar("operation", { length: 80 }).notNull(),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
    response: jsonb("response").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("brand_command_receipts_scope_key_uq").on(
      table.workspaceId,
      table.actorId,
      table.key,
    ),
    index("brand_command_receipts_created_idx").on(table.createdAt),
    foreignKey({
      name: "brand_command_receipts_identity_workspace_fk",
      columns: [table.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    }).onDelete("cascade"),
  ],
);

export const brandRefreshJobs = pgTable(
  "brand_refresh_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    profileId: uuid("profile_id").notNull(),
    initiatedBy: uuid("initiated_by").notNull(),
    websiteSnapshot: varchar("website_snapshot", { length: 2048 }).notNull(),
    baseKnowledgeRevision: integer("base_knowledge_revision").notNull(),
    jobRevision: integer("job_revision").notNull().default(1),
    status: varchar("status", { length: 16 }).notNull().default("queued"),
    suggestions: jsonb("suggestions").notNull().default([]),
    adapterVersion: varchar("adapter_version", { length: 100 }),
    attemptCount: integer("attempt_count").notNull().default(0),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    claimToken: uuid("claim_token"),
    errorCode: varchar("error_code", { length: 80 }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("brand_refresh_jobs_workspace_profile_idx").on(
      table.workspaceId,
      table.profileId,
      table.createdAt,
    ),
    index("brand_refresh_jobs_workspace_created_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    uniqueIndex("brand_refresh_jobs_one_active_workspace_uq")
      .on(table.workspaceId)
      .where(sql`${table.status} in ('queued', 'running')`),
    foreignKey({
      name: "brand_refresh_jobs_profile_fk",
      columns: [table.workspaceId, table.profileId],
      foreignColumns: [brandProfiles.workspaceId, brandProfiles.id],
    }).onDelete("cascade"),
    check(
      "brand_refresh_jobs_base_knowledge_revision_check",
      sql`${table.baseKnowledgeRevision} >= 0`,
    ),
    check(
      "brand_refresh_jobs_job_revision_check",
      sql`${table.jobRevision} > 0`,
    ),
    check(
      "brand_refresh_jobs_attempt_count_check",
      sql`${table.attemptCount} between 0 and 2`,
    ),
    check(
      "brand_refresh_jobs_status_check",
      sql`${table.status} in ('queued','running','succeeded','failed','dismissed','applied')`,
    ),
  ],
);
