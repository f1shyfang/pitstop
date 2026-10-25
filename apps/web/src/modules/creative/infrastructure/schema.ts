import {
  bigint,
  check,
  foreignKey,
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
import { sql } from "drizzle-orm";

const time = (name: string) => timestamp(name, { withTimezone: true }).defaultNow().notNull();
const version = () => integer("version").default(1).notNull();

export const creativeCreatives = pgTable(
  "creative_creatives",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    createdBy: uuid("created_by").notNull(),
    updatedBy: uuid("updated_by").notNull(),
    title: varchar("title", { length: 200 }).notNull(),
    formatKey: varchar("format_key", { length: 120 }).notNull(),
    modeKey: varchar("mode_key", { length: 40 }).notNull(),
    origin: jsonb("origin").$type<Record<string, unknown>>().default({}).notNull(),
    version: version(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (table) => [unique("creative_creatives_workspace_id_uq").on(table.workspaceId, table.id)],
);

export const creativeVariants = pgTable(
  "creative_variants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    creativeId: uuid("creative_id").notNull(),
    parentVariantId: uuid("parent_variant_id"),
    scriptRevisionId: uuid("script_revision_id"),
    createdBy: uuid("created_by").notNull(),
    lifecycle: varchar("lifecycle", { length: 24 }).default("draft").notNull(),
    draftInput: jsonb("draft_input").$type<Record<string, unknown>>().default({}).notNull(),
    draftInputHash: varchar("draft_input_hash", { length: 64 }).default(sql`repeat('0', 64)`).notNull(),
    submittedInput: jsonb("submitted_input").$type<Record<string, unknown>>(),
    inputHash: varchar("input_hash", { length: 64 }),
    resultManifest: jsonb("result_manifest").$type<Record<string, unknown>>(),
    version: version(),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (table) => [
    unique("creative_variants_workspace_id_uq").on(table.workspaceId, table.id),
    foreignKey({ name: "creative_variants_creative_fk", columns: [table.workspaceId, table.creativeId], foreignColumns: [creativeCreatives.workspaceId, creativeCreatives.id] }),
    foreignKey({ name: "creative_variants_parent_fk", columns: [table.workspaceId, table.parentVariantId], foreignColumns: [table.workspaceId, table.id] }),
    check("creative_variants_snapshot_check", sql`(${table.submittedInput} IS NULL) = (${table.inputHash} IS NULL)`),
  ],
);

export const creativeScripts = pgTable(
  "creative_scripts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    creativeId: uuid("creative_id").notNull(),
    revision: integer("revision").notNull(),
    language: varchar("language", { length: 8 }).notNull(),
    body: jsonb("body").notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt: time("created_at"),
  },
  (table) => [
    unique("creative_scripts_workspace_id_uq").on(table.workspaceId, table.id),
    unique("creative_scripts_workspace_creative_id_uq").on(table.workspaceId, table.creativeId, table.id),
    unique("creative_scripts_revision_uq").on(table.workspaceId, table.creativeId, table.revision),
    foreignKey({ columns: [table.workspaceId, table.creativeId], foreignColumns: [creativeCreatives.workspaceId, creativeCreatives.id] }),
    check("creative_scripts_revision_check", sql`${table.revision} > 0`),
  ],
);

export const creativeAnnotationRevisions = pgTable(
  "creative_annotation_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    variantId: uuid("variant_id").notNull(),
    revision: integer("revision").notNull(),
    caption: varchar("caption", { length: 5000 }).default("").notNull(),
    feedback: varchar("feedback", { length: 20 }),
    editedBy: uuid("edited_by").notNull(),
    createdAt: time("created_at"),
  },
  (table) => [
    unique("creative_annotation_revisions_workspace_id_uq").on(table.workspaceId, table.id),
    unique("creative_annotation_revisions_variant_revision_uq").on(table.workspaceId, table.variantId, table.revision),
    unique("creative_annotation_revisions_variant_id_uq").on(table.workspaceId, table.variantId, table.id),
    foreignKey({ columns: [table.workspaceId, table.variantId], foreignColumns: [creativeVariants.workspaceId, creativeVariants.id] }),
    check("creative_annotation_revisions_revision_check", sql`${table.revision} > 0`),
    check("creative_annotation_revisions_feedback_check", sql`${table.feedback} IS NULL OR ${table.feedback} IN ('good', 'not_for_us')`),
  ],
);

export const creativeAnnotationHeads = pgTable(
  "creative_annotation_heads",
  {
    workspaceId: uuid("workspace_id").notNull(),
    variantId: uuid("variant_id").notNull(),
    revisionId: uuid("revision_id").notNull(),
    version: version(),
    updatedAt: time("updated_at"),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.variantId] }),
    foreignKey({ columns: [table.workspaceId, table.variantId], foreignColumns: [creativeVariants.workspaceId, creativeVariants.id] }),
    foreignKey({ columns: [table.workspaceId, table.variantId, table.revisionId], foreignColumns: [creativeAnnotationRevisions.workspaceId, creativeAnnotationRevisions.variantId, creativeAnnotationRevisions.id] }),
  ],
);

export const creativeMedia = pgTable(
  "creative_media",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    createdBy: uuid("created_by").notNull(),
    objectKey: text("object_key").notNull().unique(),
    storageVersion: text("storage_version"),
    reservationId: text("reservation_id"),
    context: varchar("context", { length: 32 }).notNull(),
    originalName: varchar("original_name", { length: 255 }),
    declaredBytes: bigint("declared_bytes", { mode: "number" }).notNull(),
    byteSize: bigint("byte_size", { mode: "number" }),
    mime: varchar("mime", { length: 100 }),
    checksumSha256: varchar("checksum_sha256", { length: 64 }),
    width: integer("width"),
    height: integer("height"),
    durationMs: integer("duration_ms"),
    status: varchar("status", { length: 16 }).default("staging").notNull(),
    uploadState: varchar("upload_state", { length: 24 }).default("initializing").notNull(),
    quotaState: varchar("quota_state", { length: 24 }).default("reserve_pending").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    version: version(),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (table) => [
    unique("creative_media_workspace_id_uq").on(table.workspaceId, table.id),
    check("creative_media_context_check", sql`${table.context} IN ('library', 'composer', 'custom', 'ai_reference', 'persona_base', 'product_image', 'slideshow_member', 'demo_video', 'pronunciation_audio')`),
    check("creative_media_byte_size_check", sql`${table.byteSize} IS NULL OR (${table.byteSize} >= 0 AND ${table.byteSize} <= 104857600)`),
    check("creative_media_ready_check", sql`${table.status} <> 'ready' OR (${table.byteSize} IS NOT NULL AND ${table.mime} IS NOT NULL AND ${table.checksumSha256} IS NOT NULL AND ${table.storageVersion} IS NOT NULL AND ${table.quotaState} = 'committed' AND ${table.uploadState} = 'complete')`),
    check("creative_media_upload_state_check", sql`${table.uploadState} IN ('initializing', 'staging', 'validating', 'quota_commit_pending', 'cleanup_pending', 'complete')`),
    check("creative_media_quota_state_check", sql`${table.quotaState} IN ('reserve_pending', 'reserved', 'commit_pending', 'committed', 'release_pending', 'released', 'unknown')`),
    index("creative_media_workspace_status_idx").on(table.workspaceId, table.status, table.createdAt, table.id),
    index("creative_media_recovery_idx").on(table.uploadState, table.quotaState, table.updatedAt),
    index("creative_media_expiry_idx").on(table.expiresAt),
  ],
);

export const creativeSets = pgTable(
  "creative_sets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    createdBy: uuid("created_by").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    mediaType: varchar("media_type", { length: 16 }).notNull(),
    version: version(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (table) => [unique("creative_sets_workspace_id_uq").on(table.workspaceId, table.id)],
);

export const creativeSetMembers = pgTable(
  "creative_set_members",
  {
    workspaceId: uuid("workspace_id").notNull(),
    setId: uuid("set_id").notNull(),
    mediaId: uuid("media_id").notNull(),
    mediaVersion: integer("media_version").notNull(),
    position: integer("position").notNull(),
    createdAt: time("created_at"),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.setId, table.mediaId] }),
    unique("creative_set_members_position_uq").on(table.workspaceId, table.setId, table.position),
    foreignKey({ columns: [table.workspaceId, table.setId], foreignColumns: [creativeSets.workspaceId, creativeSets.id] }),
    foreignKey({ columns: [table.workspaceId, table.mediaId], foreignColumns: [creativeMedia.workspaceId, creativeMedia.id] }),
    check("creative_set_members_position_check", sql`${table.position} >= 0 AND ${table.position} < 100`),
    check("creative_set_members_media_version_check", sql`${table.mediaVersion} > 0`),
  ],
);

export const creativePersonas = pgTable(
  "creative_personas",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    createdBy: uuid("created_by").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    attributes: jsonb("attributes").$type<Record<string, unknown>>().default({}).notNull(),
    baseMediaId: uuid("base_media_id"),
    baseMediaVersion: integer("base_media_version"),
    baseReviewedAt: timestamp("base_reviewed_at", { withTimezone: true }),
    trainingArtifact: jsonb("training_artifact"),
    trainingStatus: varchar("training_status", { length: 16 }).default("draft").notNull(),
    version: version(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (table) => [
    unique("creative_personas_workspace_id_uq").on(table.workspaceId, table.id),
    foreignKey({ columns: [table.workspaceId, table.baseMediaId], foreignColumns: [creativeMedia.workspaceId, creativeMedia.id] }),
    check("creative_personas_base_check", sql`(${table.baseMediaId} IS NULL) = (${table.baseMediaVersion} IS NULL)`),
  ],
);

export const creativeQuotes = pgTable(
  "creative_quotes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    operation: varchar("operation", { length: 40 }).notNull(),
    inputSnapshot: jsonb("input_snapshot").$type<Record<string, unknown>>().notNull(),
    inputHash: varchar("input_hash", { length: 64 }).notNull(),
    billingQuoteId: text("billing_quote_id"),
    price: jsonb("price"),
    capabilityVersion: text("capability_version"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    consumedByJobId: uuid("consumed_by_job_id"),
    createdAt: time("created_at"),
  },
  (table) => [
    unique("creative_quotes_workspace_id_uq").on(table.workspaceId, table.id),
    unique("creative_quotes_consumed_job_uq").on(table.workspaceId, table.consumedByJobId),
  ],
);

export const creativeJobs = pgTable(
  "creative_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    quoteId: uuid("quote_id").notNull(),
    operation: varchar("operation", { length: 40 }).notNull(),
    inputSnapshot: jsonb("input_snapshot").$type<Record<string, unknown>>().notNull(),
    inputHash: varchar("input_hash", { length: 64 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 200 }).notNull(),
    requestHash: varchar("request_hash", { length: 64 }).notNull(),
    executionState: varchar("execution_state", { length: 24 }).default("reservation_pending").notNull(),
    settlementState: varchar("settlement_state", { length: 24 }).default("reserve_pending").notNull(),
    providerKey: varchar("provider_key", { length: 80 }),
    providerClientRef: text("provider_client_ref").notNull(),
    providerExternalId: text("provider_external_id"),
    reservationId: text("reservation_id"),
    cancellationRequestedAt: timestamp("cancellation_requested_at", { withTimezone: true }),
    errorCode: varchar("error_code", { length: 80 }),
    errorDetail: varchar("error_detail", { length: 500 }),
    resultManifest: jsonb("result_manifest").$type<Record<string, unknown>>(),
    leaseToken: uuid("lease_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    attempts: integer("attempts").default(0).notNull(),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow().notNull(),
    deadlineAt: timestamp("deadline_at", { withTimezone: true }),
    version: version(),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (table) => [
    unique("creative_jobs_workspace_id_uq").on(table.workspaceId, table.id),
    unique("creative_jobs_quote_uq").on(table.workspaceId, table.quoteId),
    unique("creative_jobs_idempotency_uq").on(table.workspaceId, table.actorId, table.operation, table.idempotencyKey),
    uniqueIndex("creative_jobs_provider_external_uq").on(table.providerKey, table.providerExternalId),
    foreignKey({ columns: [table.workspaceId, table.quoteId], foreignColumns: [creativeQuotes.workspaceId, creativeQuotes.id] }),
    index("creative_jobs_due_idx").on(table.executionState, table.nextAttemptAt),
    check("creative_jobs_result_check", sql`(${table.executionState} = 'output_verified') = (${table.resultManifest} IS NOT NULL)`),
  ],
);

export const creativeOutbox = pgTable(
  "creative_outbox",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    jobId: uuid("job_id"),
    kind: varchar("kind", { length: 40 }).notNull(),
    operationKey: varchar("operation_key", { length: 220 }).notNull().unique(),
    payload: jsonb("payload").$type<Record<string, unknown>>().default({}).notNull(),
    status: varchar("status", { length: 16 }).default("pending").notNull(),
    leaseToken: uuid("lease_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    attempts: integer("attempts").default(0).notNull(),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow().notNull(),
    lastErrorCode: varchar("last_error_code", { length: 80 }),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (table) => [
    foreignKey({ columns: [table.workspaceId, table.jobId], foreignColumns: [creativeJobs.workspaceId, creativeJobs.id] }),
    index("creative_outbox_due_idx").on(table.status, table.nextAttemptAt),
  ],
);

export const creativeProviderInbox = pgTable(
  "creative_provider_inbox",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    providerKey: varchar("provider_key", { length: 80 }).notNull(),
    eventId: varchar("event_id", { length: 200 }).notNull(),
    jobId: uuid("job_id").notNull().references(() => creativeJobs.id),
    eventType: varchar("event_type", { length: 80 }).notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().default({}).notNull(),
    receivedAt: time("received_at"),
  },
  (table) => [unique("creative_provider_inbox_event_uq").on(table.providerKey, table.eventId)],
);
