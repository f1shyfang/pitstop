import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { identityWorkspaces } from "@/modules/identity/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";

export const socialPostDrafts = pgTable(
  "social_post_drafts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    sourcePostId: uuid("source_post_id").notNull(),
    sourceRevisionId: uuid("source_revision_id").notNull(),
    sourceAnalysisId: uuid("source_analysis_id"),
    sourceAnalysisVersion: integer("source_analysis_version"),
    datasetWorkspaceId: uuid("dataset_workspace_id").notNull(),
    bindingVersion: integer("binding_version").notNull(),
    brandVersion: integer("brand_version").notNull(),
    mode: varchar("mode", { length: 32 })
      .notNull()
      .default("reference_adaptation"),
    state: varchar("state", { length: 24 }).notNull().default("draft"),
    reference: jsonb("reference").notNull(),
    context: jsonb("context").notNull(),
    brief: jsonb("brief").notNull(),
    voice: text("voice").notNull(),
    structure: jsonb("structure").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("social_post_drafts_workspace_created_idx").on(
      t.workspaceId,
      t.createdAt,
    ),
    unique("social_post_drafts_workspace_id_uq").on(t.workspaceId, t.id),
    check(
      "social_post_drafts_binding_version_check",
      sql`${t.bindingVersion}>0`,
    ),
    check("social_post_drafts_brand_version_check", sql`${t.brandVersion}>=0`),
    check(
      "social_post_drafts_mode_check",
      sql`${t.mode}='reference_adaptation'`,
    ),
    check(
      "social_post_drafts_state_check",
      sql`${t.state} IN ('draft','accepted')`,
    ),
  ],
);

export const socialPostDraftSlots = pgTable(
  "social_post_draft_slots",
  {
    draftId: uuid("draft_id")
      .notNull()
      .references(() => socialPostDrafts.id, { onDelete: "cascade" }),
    slot: integer("slot").notNull(),
    text: text("text").notNull().default(""),
    revision: integer("revision").notNull().default(1),
    validation: jsonb("validation"),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.draftId, t.slot] }),
    check("social_post_draft_slots_slot_check", sql`${t.slot} BETWEEN 1 AND 3`),
    check("social_post_draft_slots_revision_check", sql`${t.revision}>0`),
  ],
);
export const socialPostDraftJobs = pgTable(
  "social_post_draft_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    draftId: uuid("draft_id")
      .notNull()
      .references(() => socialPostDrafts.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    operation: varchar("operation", { length: 16 }).notNull(),
    slot: integer("slot"),
    instructions: text("instructions"),
    state: varchar("state", { length: 16 }).notNull().default("pending"),
    attempt: integer("attempt").notNull().default(0),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    error: text("error"),
    result: jsonb("result"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("social_post_draft_jobs_pending_idx").on(t.state, t.createdAt),
    uniqueIndex("social_post_draft_jobs_one_active_per_draft_uq")
      .on(t.draftId)
      .where(sql`${t.state} IN ('pending','running')`),
    check(
      "social_post_draft_jobs_operation_check",
      sql`${t.operation} IN ('generate','refine')`,
    ),
    check(
      "social_post_draft_jobs_state_check",
      sql`${t.state} IN ('pending','running','succeeded','failed','unknown')`,
    ),
  ],
);
export const socialPostDraftRevisions = pgTable(
  "social_post_draft_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    draftId: uuid("draft_id")
      .notNull()
      .references(() => socialPostDrafts.id, { onDelete: "cascade" }),
    slot: integer("slot").notNull(),
    revision: integer("revision").notNull(),
    text: text("text").notNull(),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("social_post_draft_revisions_unique").on(
      t.draftId,
      t.slot,
      t.revision,
    ),
  ],
);
export const socialPostDraftCommands = pgTable(
  "social_post_draft_commands",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id),
    key: uuid("command_key").notNull(),
    bodyHash: varchar("body_hash", { length: 64 }).notNull(),
    responseStatus: integer("response_status"),
    response: jsonb("response"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.actorId, t.key] }),
    index("social_post_draft_commands_created_idx").on(t.createdAt),
    check(
      "social_post_draft_commands_hash_check",
      sql`${t.bodyHash} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);
