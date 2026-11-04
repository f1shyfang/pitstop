import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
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

const time = (name: string) =>
  timestamp(name, { withTimezone: true }).defaultNow().notNull();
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
    origin: jsonb("origin")
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    version: version(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (table) => [
    unique("creative_creatives_workspace_id_uq").on(
      table.workspaceId,
      table.id,
    ),
  ],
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
    draftInput: jsonb("draft_input")
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    draftInputHash: varchar("draft_input_hash", { length: 64 })
      .default(sql`repeat('0', 64)`)
      .notNull(),
    submittedInput: jsonb("submitted_input").$type<Record<string, unknown>>(),
    inputHash: varchar("input_hash", { length: 64 }),
    resultManifest: jsonb("result_manifest").$type<Record<string, unknown>>(),
    version: version(),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (table) => [
    unique("creative_variants_workspace_id_uq").on(table.workspaceId, table.id),
    foreignKey({
      name: "creative_variants_creative_fk",
      columns: [table.workspaceId, table.creativeId],
      foreignColumns: [creativeCreatives.workspaceId, creativeCreatives.id],
    }),
    foreignKey({
      name: "creative_variants_parent_fk",
      columns: [table.workspaceId, table.parentVariantId],
      foreignColumns: [table.workspaceId, table.id],
    }),
    check(
      "creative_variants_snapshot_check",
      sql`(${table.submittedInput} IS NULL) = (${table.inputHash} IS NULL)`,
    ),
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
    unique("creative_scripts_workspace_creative_id_uq").on(
      table.workspaceId,
      table.creativeId,
      table.id,
    ),
    unique("creative_scripts_revision_uq").on(
      table.workspaceId,
      table.creativeId,
      table.revision,
    ),
    foreignKey({
      columns: [table.workspaceId, table.creativeId],
      foreignColumns: [creativeCreatives.workspaceId, creativeCreatives.id],
    }),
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
    unique("creative_annotation_revisions_workspace_id_uq").on(
      table.workspaceId,
      table.id,
    ),
    unique("creative_annotation_revisions_variant_revision_uq").on(
      table.workspaceId,
      table.variantId,
      table.revision,
    ),
    unique("creative_annotation_revisions_variant_id_uq").on(
      table.workspaceId,
      table.variantId,
      table.id,
    ),
    foreignKey({
      columns: [table.workspaceId, table.variantId],
      foreignColumns: [creativeVariants.workspaceId, creativeVariants.id],
    }),
    check(
      "creative_annotation_revisions_revision_check",
      sql`${table.revision} > 0`,
    ),
    check(
      "creative_annotation_revisions_feedback_check",
      sql`${table.feedback} IS NULL OR ${table.feedback} IN ('good', 'not_for_us')`,
    ),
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
    foreignKey({
      columns: [table.workspaceId, table.variantId],
      foreignColumns: [creativeVariants.workspaceId, creativeVariants.id],
    }),
    foreignKey({
      columns: [table.workspaceId, table.variantId, table.revisionId],
      foreignColumns: [
        creativeAnnotationRevisions.workspaceId,
        creativeAnnotationRevisions.variantId,
        creativeAnnotationRevisions.id,
      ],
    }),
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
    sourceJobId: uuid("source_job_id"),
    uploadTokenHash: varchar("upload_token_hash", { length: 64 }),
    multipartUploadId: text("multipart_upload_id"),
    multipartState: varchar("multipart_state", { length: 24 })
      .default("create_pending")
      .notNull(),
    partSize: integer("part_size").default(8388608).notNull(),
    expectedParts: integer("expected_parts").default(1).notNull(),
    reservationId: text("reservation_id"),
    quotaLedgerFamily: varchar("quota_ledger_family", { length: 16 }).$type<
      "legacy" | "pilot" | "generated" | null
    >(),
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
    uploadState: varchar("upload_state", { length: 24 })
      .default("initializing")
      .notNull(),
    quotaState: varchar("quota_state", { length: 24 })
      .default("reserve_pending")
      .notNull(),
    recoveryLeaseToken: uuid("recovery_lease_token"),
    recoveryLeaseUntil: timestamp("recovery_lease_until", {
      withTimezone: true,
    }),
    recoveryFence: bigint("recovery_fence", { mode: "number" })
      .default(0)
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    version: version(),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (table) => [
    unique("creative_media_workspace_id_uq").on(table.workspaceId, table.id),
    check(
      "creative_media_quota_ledger_family_check",
      sql`${table.quotaLedgerFamily} IS NULL OR ${table.quotaLedgerFamily} IN ('legacy', 'pilot', 'generated')`,
    ),
    check(
      "creative_media_context_check",
      sql`${table.context} IN ('library', 'composer', 'custom', 'ai_reference', 'persona_base', 'product_image', 'slideshow_member', 'demo_video', 'pronunciation_audio', 'generated_output')`,
    ),
    check(
      "creative_media_generated_output_check",
      sql`${table.context} <> 'generated_output' OR (${table.sourceJobId} IS NOT NULL AND ${table.reservationId} IS NOT NULL AND ((${table.quotaState} = 'committed' AND ${table.status} = 'ready') OR (${table.quotaState} = 'deleted' AND ${table.status} = 'archived')))`,
    ),
    check(
      "creative_media_byte_size_check",
      sql`${table.byteSize} IS NULL OR (${table.byteSize} >= 0 AND ${table.byteSize} <= 104857600)`,
    ),
    check(
      "creative_media_ready_check",
      sql`${table.status} <> 'ready' OR (${table.byteSize} IS NOT NULL AND ${table.mime} IS NOT NULL AND ${table.checksumSha256} IS NOT NULL AND ${table.storageVersion} IS NOT NULL AND ${table.quotaState} = 'committed' AND ${table.uploadState} = 'complete')`,
    ),
    check(
      "creative_media_recovery_lease_check",
      sql`(${table.recoveryLeaseToken} IS NULL) = (${table.recoveryLeaseUntil} IS NULL)`,
    ),
    check(
      "creative_media_recovery_fence_check",
      sql`${table.recoveryFence} >= 0`,
    ),
    check(
      "creative_media_upload_state_check",
      sql`${table.uploadState} IN ('initializing', 'staging', 'receiving', 'uploaded', 'multipart_creating', 'multipart_uploading', 'multipart_completing', 'validating', 'quota_commit_pending', 'cleanup_pending', 'complete')`,
    ),
    check(
      "creative_media_multipart_state_check",
      sql`${table.multipartState} IN ('create_pending', 'uploading', 'complete_pending', 'complete', 'abort_pending', 'aborted', 'unknown')`,
    ),
    check(
      "creative_media_part_size_check",
      sql`${table.partSize} BETWEEN 5242880 AND 16777216`,
    ),
    check(
      "creative_media_expected_parts_check",
      sql`${table.expectedParts} BETWEEN 1 AND 20`,
    ),
    check(
      "creative_media_quota_state_check",
      sql`${table.quotaState} IN ('reserve_pending', 'reserved', 'commit_pending', 'committed', 'release_pending', 'released', 'unknown', 'deleted')`,
    ),
    check(
      "creative_media_deleted_quota_check",
      sql`${table.quotaState} <> 'deleted' OR (${table.status} IN ('rejected','archived') AND ${table.uploadState} = 'complete')`,
    ),
    check(
      "creative_media_upload_token_hash_check",
      sql`${table.uploadTokenHash} IS NULL OR ${table.uploadTokenHash} ~ '^[0-9a-f]{64}$'`,
    ),
    index("creative_media_workspace_status_idx").on(
      table.workspaceId,
      table.status,
      table.createdAt,
      table.id,
    ),
    index("creative_media_recovery_idx").on(
      table.uploadState,
      table.quotaState,
      table.updatedAt,
    ),
    index("creative_media_expiry_idx").on(table.expiresAt),
  ],
);

export const creativeMediaEffects = pgTable(
  "creative_media_effects",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    mediaId: uuid("media_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    effectKind: varchar("effect_kind", { length: 24 }).notNull(),
    reservationKey: varchar("reservation_key", { length: 220 }).notNull(),
    objectKey: text("object_key").notNull(),
    multipartUploadId: text("multipart_upload_id"),
    objectVersion: text("object_version"),
    providerRequestId: varchar("provider_request_id", { length: 200 }),
    commandBindingSha256: varchar("command_binding_sha256", {
      length: 64,
    }).notNull(),
    outcome: varchar("outcome", { length: 16 }).default("intent").notNull(),
    recoveryLeaseToken: uuid("recovery_lease_token"),
    recoveryLeaseUntil: timestamp("recovery_lease_until", {
      withTimezone: true,
    }),
    recoveryFence: bigint("recovery_fence", { mode: "number" })
      .default(0)
      .notNull(),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  },
  (table) => [
    unique("creative_media_effects_workspace_id_uq").on(
      table.workspaceId,
      table.id,
    ),
    unique("creative_media_effects_media_kind_uq").on(
      table.workspaceId,
      table.mediaId,
      table.effectKind,
    ),
    foreignKey({
      columns: [table.workspaceId, table.mediaId],
      foreignColumns: [creativeMedia.workspaceId, creativeMedia.id],
    }),
    check(
      "creative_media_effects_kind_check",
      sql`${table.effectKind} IN ('reserve','multipart_create','complete','delete','release')`,
    ),
    check(
      "creative_media_effects_outcome_check",
      sql`${table.outcome} IN ('intent','confirmed','unknown','deleted','released')`,
    ),
    check(
      "creative_media_effects_reservation_key_check",
      sql`length(${table.reservationKey}) BETWEEN 16 AND 220`,
    ),
    check(
      "creative_media_effects_object_key_check",
      sql`length(${table.objectKey}) > 0`,
    ),
    check(
      "creative_media_effects_binding_check",
      sql`${table.commandBindingSha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "creative_media_effects_recovery_lease_check",
      sql`(${table.recoveryLeaseToken} IS NULL) = (${table.recoveryLeaseUntil} IS NULL)`,
    ),
    check(
      "creative_media_effects_recovery_fence_check",
      sql`${table.recoveryFence} >= 0`,
    ),
    index("creative_media_effects_recovery_idx")
      .on(table.outcome, table.updatedAt)
      .where(sql`${table.outcome} IN ('intent','unknown')`),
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
  (table) => [
    unique("creative_sets_workspace_id_uq").on(table.workspaceId, table.id),
  ],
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
    unique("creative_set_members_position_uq").on(
      table.workspaceId,
      table.setId,
      table.position,
    ),
    foreignKey({
      columns: [table.workspaceId, table.setId],
      foreignColumns: [creativeSets.workspaceId, creativeSets.id],
    }),
    foreignKey({
      columns: [table.workspaceId, table.mediaId],
      foreignColumns: [creativeMedia.workspaceId, creativeMedia.id],
    }),
    check(
      "creative_set_members_position_check",
      sql`${table.position} >= 0 AND ${table.position} < 100`,
    ),
    check(
      "creative_set_members_media_version_check",
      sql`${table.mediaVersion} > 0`,
    ),
  ],
);

export const creativePersonas = pgTable(
  "creative_personas",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    createdBy: uuid("created_by").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    attributes: jsonb("attributes")
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    baseMediaId: uuid("base_media_id"),
    baseMediaVersion: integer("base_media_version"),
    baseReviewedAt: timestamp("base_reviewed_at", { withTimezone: true }),
    trainingArtifact: jsonb("training_artifact"),
    trainingJobId: uuid("training_job_id"),
    trainingStatus: varchar("training_status", { length: 16 })
      .default("draft")
      .notNull(),
    version: version(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (table) => [
    unique("creative_personas_workspace_id_uq").on(table.workspaceId, table.id),
    foreignKey({
      columns: [table.workspaceId, table.baseMediaId],
      foreignColumns: [creativeMedia.workspaceId, creativeMedia.id],
    }),
    check(
      "creative_personas_base_check",
      sql`(${table.baseMediaId} IS NULL) = (${table.baseMediaVersion} IS NULL)`,
    ),
    check(
      "creative_personas_training_job_check",
      sql`${table.trainingStatus} NOT IN ('training', 'ready') OR (${table.trainingJobId} IS NOT NULL AND ${table.baseMediaId} IS NOT NULL AND ${table.baseReviewedAt} IS NOT NULL)`,
    ),
    check(
      "creative_personas_training_artifact_check",
      sql`${table.trainingStatus} <> 'ready' OR ${table.trainingArtifact} IS NOT NULL`,
    ),
  ],
);

export const creativeBrandPreparations = pgTable(
  "creative_brand_preparations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 200 }).notNull(),
    requestHash: varchar("request_hash", { length: 64 }).notNull(),
    operation: varchar("operation", { length: 40 }).notNull(),
    inputSnapshot: jsonb("input_snapshot")
      .$type<Record<string, unknown>>()
      .notNull(),
    inputHash: varchar("input_hash", { length: 64 }).notNull(),
    capabilityVersion: text("capability_version").notNull(),
    status: varchar("status", { length: 16 }).default("prepared").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    errorCode: varchar("error_code", { length: 80 }),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (table) => [
    unique("creative_brand_preparations_workspace_id_uq").on(
      table.workspaceId,
      table.id,
    ),
    unique("creative_brand_preparations_idempotency_uq").on(
      table.workspaceId,
      table.actorId,
      table.idempotencyKey,
    ),
    check(
      "creative_brand_preparations_status_check",
      sql`${table.status} IN ('prepared','quoted','failed','expired')`,
    ),
    check(
      "creative_brand_preparations_error_check",
      sql`${table.errorCode} IS NULL OR ${table.errorCode} IN ('billing_quote_failed','preparation_expired','quote_expired')`,
    ),
    check(
      "creative_brand_preparations_request_hash_check",
      sql`${table.requestHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "creative_brand_preparations_input_hash_check",
      sql`${table.inputHash} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export const creativeQuotes = pgTable(
  "creative_quotes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    brandPreparationId: uuid("brand_preparation_id"),
    operation: varchar("operation", { length: 40 }).notNull(),
    inputSnapshot: jsonb("input_snapshot")
      .$type<Record<string, unknown>>()
      .notNull(),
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
    unique("creative_quotes_consumed_job_uq").on(
      table.workspaceId,
      table.consumedByJobId,
    ),
    unique("creative_quotes_brand_preparation_uq").on(
      table.workspaceId,
      table.brandPreparationId,
    ),
    foreignKey({
      name: "creative_quotes_brand_preparation_fk",
      columns: [table.workspaceId, table.brandPreparationId],
      foreignColumns: [
        creativeBrandPreparations.workspaceId,
        creativeBrandPreparations.id,
      ],
    }),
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
    inputSnapshot: jsonb("input_snapshot")
      .$type<Record<string, unknown>>()
      .notNull(),
    inputHash: varchar("input_hash", { length: 64 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 200 }).notNull(),
    requestHash: varchar("request_hash", { length: 64 }).notNull(),
    executionState: varchar("execution_state", { length: 24 })
      .default("reservation_pending")
      .notNull(),
    settlementState: varchar("settlement_state", { length: 24 })
      .default("reserve_pending")
      .notNull(),
    providerKey: varchar("provider_key", { length: 80 }),
    providerClientRef: text("provider_client_ref").notNull(),
    providerExternalId: text("provider_external_id"),
    reservationId: text("reservation_id"),
    reserveIntentAt: timestamp("reserve_intent_at", { withTimezone: true }),
    outputQuotaReservationId: text("output_quota_reservation_id"),
    outputQuotaKey: varchar("output_quota_key", { length: 220 }),
    outputQuotaBytes: bigint("output_quota_bytes", { mode: "number" }),
    outputQuotaState: varchar("output_quota_state", { length: 24 })
      .default("none")
      .notNull(),
    outputQuotaIntentAt: timestamp("output_quota_intent_at", {
      withTimezone: true,
    }),
    cancellationRequestedAt: timestamp("cancellation_requested_at", {
      withTimezone: true,
    }),
    errorCode: varchar("error_code", { length: 80 }),
    errorDetail: varchar("error_detail", { length: 500 }),
    resultManifest: jsonb("result_manifest").$type<Record<string, unknown>>(),
    materializationIntents: jsonb("materialization_intents")
      .$type<Record<string, Record<string, unknown>>>()
      .default({})
      .notNull(),
    leaseToken: uuid("lease_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    /** Monotonic generation claim fence; never reset when the token is cleared. */
    claimFence: bigint("claim_fence", { mode: "number" }).default(0).notNull(),
    attempts: integer("attempts").default(0).notNull(),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    deadlineAt: timestamp("deadline_at", { withTimezone: true }),
    version: version(),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (table) => [
    unique("creative_jobs_workspace_id_uq").on(table.workspaceId, table.id),
    unique("creative_jobs_quote_uq").on(table.workspaceId, table.quoteId),
    unique("creative_jobs_idempotency_uq").on(
      table.workspaceId,
      table.actorId,
      table.operation,
      table.idempotencyKey,
    ),
    uniqueIndex("creative_jobs_provider_external_uq").on(
      table.providerKey,
      table.providerExternalId,
    ),
    foreignKey({
      columns: [table.workspaceId, table.quoteId],
      foreignColumns: [creativeQuotes.workspaceId, creativeQuotes.id],
    }),
    index("creative_jobs_due_idx").on(
      table.executionState,
      table.nextAttemptAt,
    ),
    check(
      "creative_jobs_result_check",
      sql`(${table.executionState} = 'output_verified') = (${table.resultManifest} IS NOT NULL)`,
    ),
    check("creative_jobs_claim_fence_check", sql`${table.claimFence} >= 0`),
    check(
      "creative_jobs_lease_pair_check",
      sql`(${table.leaseToken} IS NULL) = (${table.leaseUntil} IS NULL)`,
    ),
    check(
      "creative_jobs_materialization_intents_check",
      sql`jsonb_typeof(${table.materializationIntents}) = 'object'`,
    ),
    check(
      "creative_jobs_output_quota_state_check",
      sql`${table.outputQuotaState} IN ('none','reserve_pending','reserved','commit_pending','committed','release_pending','released','unknown')`,
    ),
    check(
      "creative_jobs_output_quota_intent_check",
      sql`${table.outputQuotaState} = 'none' OR (${table.outputQuotaKey} IS NOT NULL AND ${table.outputQuotaBytes} IS NOT NULL AND ${table.outputQuotaBytes} > 0)`,
    ),
    check(
      "creative_jobs_output_quota_reservation_check",
      sql`${table.outputQuotaState} NOT IN ('reserved','commit_pending','committed') OR ${table.outputQuotaReservationId} IS NOT NULL`,
    ),
  ],
);

/** Append-only provider/storage observations used as terminal quota evidence. */
export const creativeGenerationReceipts = pgTable(
  "creative_generation_receipts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    jobId: uuid("job_id").notNull(),
    receiptType: varchar("receipt_type", { length: 32 }).notNull(),
    attemptKey: varchar("attempt_key", { length: 220 }),
    claimFence: bigint("claim_fence", { mode: "number" }).notNull(),
    claimToken: uuid("claim_token").notNull(),
    providerKey: varchar("provider_key", { length: 80 }),
    providerClientRef: text("provider_client_ref"),
    providerExternalId: text("provider_external_id"),
    objectKey: text("object_key"),
    objectVersion: text("object_version"),
    providerRequestId: varchar("provider_request_id", { length: 200 }),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    receiptHash: varchar("receipt_hash", { length: 64 }).notNull(),
    receiptSequence: bigserial("receipt_sequence", {
      mode: "number",
    }).notNull(),
    createdAt: time("created_at"),
  },
  (table) => [
    unique("creative_generation_receipts_workspace_id_uq").on(
      table.workspaceId,
      table.id,
    ),
    unique("creative_generation_receipts_scope_id_uq").on(
      table.workspaceId,
      table.jobId,
      table.id,
    ),
    unique("creative_generation_receipts_receipt_sequence_key").on(
      table.receiptSequence,
    ),
    foreignKey({
      name: "creative_generation_receipts_job_fk",
      columns: [table.workspaceId, table.jobId],
      foreignColumns: [creativeJobs.workspaceId, creativeJobs.id],
    }),
    index("creative_generation_receipts_job_type_idx").on(
      table.workspaceId,
      table.jobId,
      table.receiptType,
      table.createdAt,
    ),
    uniqueIndex("creative_generation_receipts_attempt_event_uq")
      .on(table.workspaceId, table.jobId, table.receiptType, table.attemptKey)
      .where(sql`${table.attemptKey} IS NOT NULL`),
    uniqueIndex("creative_generation_receipts_dispatch_exclusion_uq")
      .on(table.workspaceId, table.jobId, table.receiptType)
      .where(
        sql`${table.receiptType} IN ('dispatch_intent','never_dispatched')`,
      ),
    check(
      "creative_generation_receipts_type_check",
      sql`${table.receiptType} IN ('dispatch_intent','provider_observation','never_dispatched','output_rejected','output_put_intent','output_put_confirmed','output_put_failed','output_put_unknown','output_delete_intent','output_delete_confirmed','terminal_proof')`,
    ),
    check(
      "creative_generation_receipts_fence_check",
      sql`${table.claimFence} > 0`,
    ),
    check(
      "creative_generation_receipts_hash_check",
      sql`${table.receiptHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "creative_generation_receipts_payload_check",
      sql`jsonb_typeof(${table.payload}) = 'object'`,
    ),
    check(
      "creative_generation_receipts_never_dispatched_check",
      sql`${table.receiptType} <> 'never_dispatched' OR (${table.providerKey} IS NULL AND ${table.providerClientRef} IS NULL AND ${table.providerExternalId} IS NULL AND ${table.attemptKey} IS NULL)`,
    ),
    check(
      "creative_generation_receipts_attempt_check",
      sql`${table.receiptType} NOT IN ('output_rejected','output_put_intent','output_put_confirmed','output_put_failed','output_put_unknown','output_delete_intent','output_delete_confirmed','provider_observation') OR (${table.attemptKey} IS NOT NULL AND length(${table.attemptKey}) BETWEEN 1 AND 220)`,
    ),
    check(
      "creative_generation_receipts_provider_observation_check",
      sql`${table.receiptType} <> 'provider_observation' OR (${table.providerKey} IS NOT NULL AND ${table.providerClientRef} IS NOT NULL AND ${table.providerExternalId} IS NOT NULL)`,
    ),
    check(
      "creative_generation_receipts_output_rejected_check",
      sql`${table.receiptType} <> 'output_rejected' OR (${table.providerKey} IS NOT NULL AND ${table.providerClientRef} IS NOT NULL AND ${table.providerExternalId} IS NOT NULL AND ${table.attemptKey} IS NOT NULL)`,
    ),
    check(
      "creative_generation_receipts_terminal_attempt_check",
      sql`${table.receiptType} <> 'terminal_proof' OR ${table.attemptKey} IS NOT NULL`,
    ),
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
    payload: jsonb("payload")
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    status: varchar("status", { length: 16 }).default("pending").notNull(),
    leaseToken: uuid("lease_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    attempts: integer("attempts").default(0).notNull(),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastErrorCode: varchar("last_error_code", { length: 80 }),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.jobId],
      foreignColumns: [creativeJobs.workspaceId, creativeJobs.id],
    }),
    index("creative_outbox_due_idx").on(table.status, table.nextAttemptAt),
  ],
);

export const creativeJobEvents = pgTable(
  "creative_job_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    jobId: uuid("job_id").notNull(),
    eventType: varchar("event_type", { length: 80 }).notNull(),
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    createdAt: time("created_at"),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.jobId],
      foreignColumns: [creativeJobs.workspaceId, creativeJobs.id],
    }),
  ],
);

export const creativeProviderInbox = pgTable(
  "creative_provider_inbox",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    providerKey: varchar("provider_key", { length: 80 }).notNull(),
    eventId: varchar("event_id", { length: 200 }).notNull(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => creativeJobs.id),
    eventType: varchar("event_type", { length: 80 }).notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    payload: jsonb("payload")
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    receivedAt: time("received_at"),
  },
  (table) => [
    unique("creative_provider_inbox_event_uq").on(
      table.providerKey,
      table.eventId,
    ),
  ],
);

export const creativeDistributionRetentions = pgTable(
  "creative_distribution_retentions",
  {
    workspaceId: uuid("workspace_id").notNull(),
    placementId: uuid("placement_id").notNull(),
    placementRevision: integer("placement_revision").notNull(),
    mediaId: uuid("media_id").notNull(),
    creativeVersionId: uuid("creative_version_id").notNull(),
    mediaVersion: integer("media_version").notNull(),
    sourceJobId: uuid("source_job_id").notNull(),
    executionApprovalId: uuid("execution_approval_id").notNull(),
    sourceRevision: integer("source_revision").notNull(),
    disclosurePolicyRevision: integer("disclosure_policy_revision").notNull(),
    mandatoryDisclosures: jsonb("mandatory_disclosures")
      .$type<unknown[]>()
      .notNull(),
    objectKey: text("object_key").notNull(),
    objectVersion: text("object_version").notNull(),
    checksumSha256: varchar("checksum_sha256", { length: 64 }).notNull(),
    byteSize: bigint("byte_size", { mode: "number" }).notNull(),
    contentType: varchar("content_type", { length: 100 }).notNull(),
    createdAt: time("created_at"),
    releasedAt: timestamp("released_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      columns: [
        table.workspaceId,
        table.placementId,
        table.placementRevision,
        table.mediaId,
      ],
    }),
    foreignKey({
      columns: [table.workspaceId, table.mediaId],
      foreignColumns: [creativeMedia.workspaceId, creativeMedia.id],
    }),
    foreignKey({
      columns: [table.workspaceId, table.creativeVersionId],
      foreignColumns: [creativeVariants.workspaceId, creativeVariants.id],
    }),
    foreignKey({
      columns: [table.workspaceId, table.sourceJobId],
      foreignColumns: [creativeJobs.workspaceId, creativeJobs.id],
    }),
    foreignKey({
      columns: [table.workspaceId, table.executionApprovalId],
      foreignColumns: [creativeQuotes.workspaceId, creativeQuotes.id],
    }),
    check(
      "creative_distribution_retentions_media_version_check",
      sql`${table.mediaVersion} > 0`,
    ),
    check(
      "creative_distribution_retentions_placement_revision_check",
      sql`${table.placementRevision} > 0`,
    ),
    check(
      "creative_distribution_retentions_source_revision_check",
      sql`${table.sourceRevision} > 0`,
    ),
    check(
      "creative_distribution_retentions_policy_revision_check",
      sql`${table.disclosurePolicyRevision} > 0`,
    ),
    check(
      "creative_distribution_retentions_disclosures_check",
      sql`jsonb_typeof(${table.mandatoryDisclosures}) = 'array'`,
    ),
    check(
      "creative_distribution_retentions_object_key_check",
      sql`length(${table.objectKey}) > 0 AND length(${table.objectVersion}) > 0`,
    ),
    check(
      "creative_distribution_retentions_checksum_check",
      sql`${table.checksumSha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "creative_distribution_retentions_byte_size_check",
      sql`${table.byteSize} BETWEEN 1 AND 52428800`,
    ),
    check(
      "creative_distribution_retentions_content_type_check",
      sql`${table.contentType} = 'video/mp4'`,
    ),
    index("creative_distribution_retentions_media_active_idx")
      .on(table.workspaceId, table.mediaId)
      .where(sql`${table.releasedAt} IS NULL`),
    index("creative_distribution_retentions_placement_active_idx")
      .on(table.workspaceId, table.placementId, table.placementRevision)
      .where(sql`${table.releasedAt} IS NULL`),
  ],
);
