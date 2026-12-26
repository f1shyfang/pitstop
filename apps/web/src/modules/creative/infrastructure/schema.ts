import { sql as paritySql, sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  integer,
  jsonb,
  type PgTableExtraConfigValue as ParityExtraConfig,
  check as parityCheck,
  foreignKey as parityForeignKey,
  index as parityIndex,
  primaryKey as parityPrimaryKey,
  unique as parityUnique,
  uniqueIndex as parityUniqueIndex,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import {
  billingPilotCreativeOperations,
  billingPilotGrants,
  billingPilotReservations,
} from "@/modules/billing/infrastructure/pilot-schema";

import {
  identityAuditEvents,
  identityWorkspaces,
} from "@/modules/identity/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";

const time = (name: string) =>
  timestamp(name, { withTimezone: true }).defaultNow().notNull();
const version = () => integer("version").default(1).notNull();

export const creativeCreatives = pgTable(
  "creative_creatives",
  {
    id: uuid("id").defaultRandom().notNull(),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "creative_creatives_mode_key_check",
      paritySql.raw(
        "mode_key::text = ANY (ARRAY['slideshow'::character varying, 'ai:image'::character varying, 'ai:video'::character varying, 'video'::character varying, 'image'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({ name: "creative_creatives_pkey", columns: [t.id] }),
    parityCheck(
      "creative_creatives_version_check",
      paritySql.raw("version > 0"),
    ),
    parityUnique("creative_creatives_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityIndex("creative_creatives_workspace_created_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("created_at DESC"),
      paritySql.raw("id DESC"),
    ),
  ],
);

export const creativeVariants = pgTable(
  "creative_variants",
  {
    id: uuid("id").defaultRandom().notNull(),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "creative_variants_check",
      paritySql.raw("(submitted_input IS NULL) = (input_hash IS NULL)"),
    ),
    parityForeignKey({
      name: "creative_variants_creative_fk",
      columns: [t.workspaceId, t.creativeId],
      foreignColumns: [creativeCreatives.workspaceId, creativeCreatives.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "creative_variants_lifecycle_check",
      paritySql.raw(
        "lifecycle::text = ANY (ARRAY['draft'::character varying, 'queued'::character varying, 'running'::character varying, 'ready'::character varying, 'failed'::character varying, 'archived'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "creative_variants_parent_fk",
      columns: [t.workspaceId, t.parentVariantId],
      foreignColumns: [creativeVariants.workspaceId, creativeVariants.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({ name: "creative_variants_pkey", columns: [t.id] }),
    parityForeignKey({
      name: "creative_variants_script_revision_fk",
      columns: [t.workspaceId, t.creativeId, t.scriptRevisionId],
      foreignColumns: [
        creativeScripts.workspaceId,
        creativeScripts.creativeId,
        creativeScripts.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "creative_variants_version_check",
      paritySql.raw("version > 0"),
    ),
    parityUnique("creative_variants_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityUnique("creative_variants_custom_parent_uq").on(
      t.workspaceId,
      t.creativeId,
      t.id,
    ),
    parityIndex("creative_variants_workspace_created_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("created_at DESC"),
      paritySql.raw("id DESC"),
    ),
  ],
);

export const creativeScripts = pgTable(
  "creative_scripts",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    creativeId: uuid("creative_id").notNull(),
    revision: integer("revision").notNull(),
    language: varchar("language", { length: 8 }).notNull(),
    body: jsonb("body").notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt: time("created_at"),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({ name: "creative_scripts_pkey", columns: [t.id] }),
    parityCheck(
      "creative_scripts_revision_check",
      paritySql.raw("revision > 0"),
    ),
    parityForeignKey({
      name: "creative_scripts_workspace_id_creative_id_fkey",
      columns: [t.workspaceId, t.creativeId],
      foreignColumns: [creativeCreatives.workspaceId, creativeCreatives.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique("creative_scripts_workspace_id_creative_id_id_key").on(
      t.workspaceId,
      t.creativeId,
      t.id,
    ),
    parityUnique("creative_scripts_workspace_id_creative_id_revision_key").on(
      t.workspaceId,
      t.creativeId,
      t.revision,
    ),
    parityUnique("creative_scripts_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
  ],
);

export const creativeAnnotationRevisions = pgTable(
  "creative_annotation_revisions",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    variantId: uuid("variant_id").notNull(),
    revision: integer("revision").notNull(),
    caption: varchar("caption", { length: 5000 }).default("").notNull(),
    feedback: varchar("feedback", { length: 20 }),
    editedBy: uuid("edited_by").notNull(),
    createdAt: time("created_at"),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "creative_annotation_revisions_feedback_check",
      paritySql.raw(
        "(feedback::text = ANY (ARRAY['good'::character varying, 'not_for_us'::character varying]::text[])) OR feedback IS NULL",
      ),
    ),
    parityPrimaryKey({
      name: "creative_annotation_revisions_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "creative_annotation_revisions_revision_check",
      paritySql.raw("revision > 0"),
    ),
    parityUnique("creative_annotation_revisions_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityForeignKey({
      name: "creative_annotation_revisions_workspace_id_variant_id_fkey",
      columns: [t.workspaceId, t.variantId],
      foreignColumns: [creativeVariants.workspaceId, creativeVariants.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique(
      "creative_annotation_revisions_workspace_id_variant_id_id_key",
    ).on(t.workspaceId, t.variantId, t.id),
    parityUnique(
      "creative_annotation_revisions_workspace_id_variant_id_revis_key",
    ).on(t.workspaceId, t.variantId, t.revision),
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
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "creative_annotation_heads_pkey",
      columns: [t.workspaceId, t.variantId],
    }),
    parityCheck(
      "creative_annotation_heads_version_check",
      paritySql.raw("version > 0"),
    ),
    parityForeignKey({
      name: "creative_annotation_heads_workspace_id_variant_id_fkey",
      columns: [t.workspaceId, t.variantId],
      foreignColumns: [creativeVariants.workspaceId, creativeVariants.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_annotation_heads_workspace_id_variant_id_revision_fkey",
      columns: [t.workspaceId, t.variantId, t.revisionId],
      foreignColumns: [
        creativeAnnotationRevisions.workspaceId,
        creativeAnnotationRevisions.variantId,
        creativeAnnotationRevisions.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
  ],
);

export const creativeMedia = pgTable(
  "creative_media",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    createdBy: uuid("created_by").notNull(),
    objectKey: text("object_key").notNull(),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "creative_media_byte_size_check",
      paritySql.raw("byte_size >= 0"),
    ),
    parityCheck(
      "creative_media_byte_size_check1",
      paritySql.raw("byte_size IS NULL OR byte_size <= 104857600"),
    ),
    parityCheck(
      "creative_media_check1",
      paritySql.raw(
        "(recovery_lease_token IS NULL) = (recovery_lease_until IS NULL)",
      ),
    ),
    parityCheck(
      "creative_media_check2",
      paritySql.raw(
        "status::text <> 'ready'::text OR byte_size IS NOT NULL AND mime IS NOT NULL AND checksum_sha256 IS NOT NULL AND storage_version IS NOT NULL AND quota_state::text = 'committed'::text AND upload_state::text = 'complete'::text",
      ),
    ),
    parityCheck(
      "creative_media_check3",
      paritySql.raw(
        "quota_state::text <> 'deleted'::text OR (status::text = ANY (ARRAY['rejected'::character varying, 'archived'::character varying]::text[])) AND upload_state::text = 'complete'::text",
      ),
    ),
    parityCheck(
      "creative_media_context_check",
      paritySql.raw(
        "context::text = ANY (ARRAY['library'::character varying, 'composer'::character varying, 'custom'::character varying, 'ai_reference'::character varying, 'persona_base'::character varying, 'product_image'::character varying, 'slideshow_member'::character varying, 'demo_video'::character varying, 'pronunciation_audio'::character varying, 'generated_output'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "creative_media_declared_bytes_check",
      paritySql.raw("declared_bytes >= 0"),
    ),
    parityCheck(
      "creative_media_expected_parts_check",
      paritySql.raw("expected_parts >= 1 AND expected_parts <= 20"),
    ),
    parityCheck(
      "creative_media_generated_output_check",
      paritySql.raw(
        "context::text <> 'generated_output'::text OR source_job_id IS NOT NULL AND reservation_id IS NOT NULL AND (quota_state::text = 'committed'::text AND status::text = ANY (ARRAY['ready'::text, 'archived'::text]) OR quota_state::text = 'deleted'::text AND status::text = 'archived'::text)",
      ),
    ),
    parityCheck(
      "creative_media_multipart_state_check",
      paritySql.raw(
        "multipart_state::text = ANY (ARRAY['create_pending'::character varying, 'uploading'::character varying, 'complete_pending'::character varying, 'complete'::character varying, 'abort_pending'::character varying, 'aborted'::character varying, 'unknown'::character varying]::text[])",
      ),
    ),
    parityUnique("creative_media_object_key_key").on(t.objectKey),
    parityCheck(
      "creative_media_part_size_check",
      paritySql.raw("part_size >= 5242880 AND part_size <= 16777216"),
    ),
    parityPrimaryKey({ name: "creative_media_pkey", columns: [t.id] }),
    parityCheck(
      "creative_media_quota_ledger_family_check",
      paritySql.raw(
        "quota_ledger_family IS NULL OR (quota_ledger_family::text = ANY (ARRAY['legacy'::character varying, 'pilot'::character varying, 'generated'::character varying]::text[]))",
      ),
    ),
    parityCheck(
      "creative_media_quota_state_check",
      paritySql.raw(
        "quota_state::text = ANY (ARRAY['reserve_pending'::character varying, 'reserved'::character varying, 'commit_pending'::character varying, 'committed'::character varying, 'release_pending'::character varying, 'released'::character varying, 'unknown'::character varying, 'deleted'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "creative_media_recovery_fence_check",
      paritySql.raw("recovery_fence >= 0"),
    ),
    parityForeignKey({
      name: "creative_media_source_job_fk",
      columns: [t.workspaceId, t.sourceJobId],
      foreignColumns: [creativeJobs.workspaceId, creativeJobs.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "creative_media_status_check",
      paritySql.raw(
        "status::text = ANY (ARRAY['staging'::character varying, 'validating'::character varying, 'ready'::character varying, 'rejected'::character varying, 'archived'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "creative_media_upload_state_check",
      paritySql.raw(
        "upload_state::text = ANY (ARRAY['initializing'::character varying, 'staging'::character varying, 'receiving'::character varying, 'uploaded'::character varying, 'multipart_creating'::character varying, 'multipart_uploading'::character varying, 'multipart_completing'::character varying, 'validating'::character varying, 'quota_commit_pending'::character varying, 'cleanup_pending'::character varying, 'complete'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "creative_media_upload_token_hash_check",
      paritySql.raw(
        "upload_token_hash IS NULL OR upload_token_hash::text ~ '^[0-9a-f]{64}$'::text",
      ),
    ),
    parityCheck("creative_media_version_check", paritySql.raw("version > 0")),
    parityUnique("creative_media_workspace_id_id_key").on(t.workspaceId, t.id),
    parityIndex("creative_media_expiry_idx")
      .using("btree", paritySql.raw("expires_at"))
      .where(paritySql.raw("upload_state::text <> 'complete'::text")),
    parityIndex("creative_media_recovery_idx")
      .using(
        "btree",
        paritySql.raw("upload_state"),
        paritySql.raw("quota_state"),
        paritySql.raw("updated_at"),
      )
      .where(paritySql.raw("upload_state::text <> 'complete'::text")),
    parityIndex("creative_media_workspace_status_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("status"),
      paritySql.raw("created_at DESC"),
      paritySql.raw("id DESC"),
    ),
  ],
);

export const creativeMediaEffects = pgTable(
  "creative_media_effects",
  {
    id: uuid("id").defaultRandom().notNull(),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "creative_media_effects_check",
      paritySql.raw(
        "(recovery_lease_token IS NULL) = (recovery_lease_until IS NULL)",
      ),
    ),
    parityCheck(
      "creative_media_effects_command_binding_sha256_check",
      paritySql.raw("command_binding_sha256::text ~ '^[0-9a-f]{64}$'::text"),
    ),
    parityCheck(
      "creative_media_effects_effect_kind_check",
      paritySql.raw(
        "effect_kind::text = ANY (ARRAY['reserve'::character varying, 'multipart_create'::character varying, 'complete'::character varying, 'delete'::character varying, 'release'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "creative_media_effects_object_key_check",
      paritySql.raw("length(object_key) > 0"),
    ),
    parityCheck(
      "creative_media_effects_outcome_check",
      paritySql.raw(
        "outcome::text = ANY (ARRAY['intent'::character varying, 'confirmed'::character varying, 'unknown'::character varying, 'deleted'::character varying, 'released'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({ name: "creative_media_effects_pkey", columns: [t.id] }),
    parityCheck(
      "creative_media_effects_recovery_fence_check",
      paritySql.raw("recovery_fence >= 0"),
    ),
    parityCheck(
      "creative_media_effects_reservation_key_check",
      paritySql.raw(
        "length(reservation_key::text) >= 16 AND length(reservation_key::text) <= 220",
      ),
    ),
    parityUnique("creative_media_effects_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityUnique(
      "creative_media_effects_workspace_id_media_id_effect_kind_key",
    ).on(t.workspaceId, t.mediaId, t.effectKind),
    parityForeignKey({
      name: "creative_media_effects_workspace_id_media_id_fkey",
      columns: [t.workspaceId, t.mediaId],
      foreignColumns: [creativeMedia.workspaceId, creativeMedia.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityIndex("creative_media_effects_recovery_idx")
      .using("btree", paritySql.raw("outcome"), paritySql.raw("updated_at"))
      .where(
        paritySql.raw(
          "outcome::text = ANY (ARRAY['intent'::character varying, 'unknown'::character varying]::text[])",
        ),
      ),
  ],
);

export const creativeSets = pgTable(
  "creative_sets",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    createdBy: uuid("created_by").notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    mediaType: varchar("media_type", { length: 16 }).notNull(),
    version: version(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "creative_sets_media_type_check",
      paritySql.raw(
        "media_type::text = ANY (ARRAY['image'::character varying, 'video'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({ name: "creative_sets_pkey", columns: [t.id] }),
    parityCheck("creative_sets_version_check", paritySql.raw("version > 0")),
    parityUnique("creative_sets_workspace_id_id_key").on(t.workspaceId, t.id),
    parityIndex("creative_sets_workspace_created_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("created_at DESC"),
      paritySql.raw("id DESC"),
    ),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "creative_set_members_media_version_check",
      paritySql.raw("media_version > 0"),
    ),
    parityPrimaryKey({
      name: "creative_set_members_pkey",
      columns: [t.workspaceId, t.setId, t.mediaId],
    }),
    parityCheck(
      "creative_set_members_position_check",
      paritySql.raw('"position" >= 0 AND "position" < 100'),
    ),
    parityForeignKey({
      name: "creative_set_members_workspace_id_media_id_fkey",
      columns: [t.workspaceId, t.mediaId],
      foreignColumns: [creativeMedia.workspaceId, creativeMedia.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_set_members_workspace_id_set_id_fkey",
      columns: [t.workspaceId, t.setId],
      foreignColumns: [creativeSets.workspaceId, creativeSets.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique("creative_set_members_workspace_id_set_id_position_key").on(
      t.workspaceId,
      t.setId,
      t.position,
    ),
  ],
);

export const creativePersonas = pgTable(
  "creative_personas",
  {
    id: uuid("id").defaultRandom().notNull(),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "creative_personas_check",
      paritySql.raw("(base_media_id IS NULL) = (base_media_version IS NULL)"),
    ),
    parityCheck(
      "creative_personas_check1",
      paritySql.raw(
        "(training_status::text <> ALL (ARRAY['training'::character varying, 'ready'::character varying]::text[])) OR training_job_id IS NOT NULL AND base_media_id IS NOT NULL AND base_reviewed_at IS NOT NULL",
      ),
    ),
    parityCheck(
      "creative_personas_check2",
      paritySql.raw(
        "training_status::text <> 'ready'::text OR training_artifact IS NOT NULL",
      ),
    ),
    parityPrimaryKey({ name: "creative_personas_pkey", columns: [t.id] }),
    parityForeignKey({
      name: "creative_personas_training_job_fk",
      columns: [t.workspaceId, t.trainingJobId],
      foreignColumns: [creativeJobs.workspaceId, creativeJobs.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "creative_personas_training_status_check",
      paritySql.raw(
        "training_status::text = ANY (ARRAY['draft'::character varying, 'quoted'::character varying, 'training'::character varying, 'ready'::character varying, 'failed'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "creative_personas_version_check",
      paritySql.raw("version > 0"),
    ),
    parityForeignKey({
      name: "creative_personas_workspace_id_base_media_id_fkey",
      columns: [t.workspaceId, t.baseMediaId],
      foreignColumns: [creativeMedia.workspaceId, creativeMedia.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique("creative_personas_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityIndex("creative_personas_workspace_created_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("created_at DESC"),
      paritySql.raw("id DESC"),
    ),
  ],
);

export const creativeBrandPreparations = pgTable(
  "creative_brand_preparations",
  {
    id: uuid("id").defaultRandom().notNull(),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "creative_brand_preparations_error_check",
      paritySql.raw(
        "error_code IS NULL OR (error_code::text = ANY (ARRAY['billing_quote_failed'::character varying, 'preparation_expired'::character varying, 'quote_expired'::character varying]::text[]))",
      ),
    ),
    parityUnique("creative_brand_preparations_idempotency_uq").on(
      t.workspaceId,
      t.actorId,
      t.idempotencyKey,
    ),
    parityCheck(
      "creative_brand_preparations_input_hash_check",
      paritySql.raw("input_hash::text ~ '^[0-9a-f]{64}$'::text"),
    ),
    parityPrimaryKey({
      name: "creative_brand_preparations_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "creative_brand_preparations_request_hash_check",
      paritySql.raw("request_hash::text ~ '^[0-9a-f]{64}$'::text"),
    ),
    parityCheck(
      "creative_brand_preparations_status_check",
      paritySql.raw(
        "status::text = ANY (ARRAY['prepared'::character varying, 'quoted'::character varying, 'failed'::character varying, 'expired'::character varying]::text[])",
      ),
    ),
    parityUnique("creative_brand_preparations_workspace_id_uq").on(
      t.workspaceId,
      t.id,
    ),
  ],
);

export const creativeQuotes = pgTable(
  "creative_quotes",
  {
    id: uuid("id").defaultRandom().notNull(),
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
    generationFundingProtocol: text("generation_funding_protocol"),
    pilotGrantId: uuid("pilot_grant_id"),
    pilotPolicyVersion: varchar("pilot_policy_version", { length: 80 }),
    pilotPolicyHash: varchar("pilot_policy_hash", { length: 64 }),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "creative_quotes_pilot_funding_ck",
      paritySql.raw(
        "((((generation_funding_protocol IS NULL) AND (pilot_grant_id IS NULL) AND (pilot_policy_version IS NULL) AND (pilot_policy_hash IS NULL)) OR ((generation_funding_protocol = 'pilot_creative_v1'::text) AND (billing_quote_id IS NULL) AND (pilot_grant_id IS NOT NULL) AND ((pilot_policy_version)::text = 'mvp-free-pilot-v1'::text) AND ((pilot_policy_hash)::text ~ '^[a-f0-9]{64}$'::text) AND ((operation)::text = ANY ((ARRAY['image'::character varying, 'persona_base'::character varying, 'video'::character varying])::text[])) AND (capability_version IS NOT NULL) AND (length(capability_version) > 0))) IS TRUE)",
      ),
    ),
    parityForeignKey({
      name: "creative_quotes_pilot_grant_fk",
      columns: [
        t.pilotGrantId,
        t.workspaceId,
        t.pilotPolicyVersion,
        t.pilotPolicyHash,
      ],
      foreignColumns: [
        billingPilotGrants.id,
        billingPilotGrants.workspaceId,
        billingPilotGrants.policyVersion,
        billingPilotGrants.policyHash,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_quotes_brand_preparation_fk",
      columns: [t.workspaceId, t.brandPreparationId],
      foreignColumns: [
        creativeBrandPreparations.workspaceId,
        creativeBrandPreparations.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique("creative_quotes_brand_preparation_uq").on(
      t.workspaceId,
      t.brandPreparationId,
    ),
    parityForeignKey({
      name: "creative_quotes_job_fk",
      columns: [t.workspaceId, t.consumedByJobId],
      foreignColumns: [creativeJobs.workspaceId, creativeJobs.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({ name: "creative_quotes_pkey", columns: [t.id] }),
    parityUnique("creative_quotes_workspace_id_consumed_by_job_id_key").on(
      t.workspaceId,
      t.consumedByJobId,
    ),
    parityUnique("creative_quotes_workspace_id_id_key").on(t.workspaceId, t.id),
  ],
);

export const creativeJobs = pgTable(
  "creative_jobs",
  {
    id: uuid("id").defaultRandom().notNull(),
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
    pilotActionOperationId: uuid("pilot_action_operation_id"),
  },
  (t): ParityExtraConfig[] => [
    // The registered SQL defers the cyclic job/action link until commit.
    parityForeignKey({
      name: "creative_jobs_pilot_action_fk",
      columns: [t.workspaceId, t.id, t.pilotActionOperationId],
      foreignColumns: [
        billingPilotCreativeOperations.workspaceId,
        billingPilotCreativeOperations.jobId,
        billingPilotCreativeOperations.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck("creative_jobs_attempts_check", paritySql.raw("attempts >= 0")),
    parityCheck(
      "creative_jobs_check",
      paritySql.raw(
        "(execution_state::text = 'output_verified'::text) = (result_manifest IS NOT NULL)",
      ),
    ),
    parityCheck(
      "creative_jobs_check1",
      paritySql.raw(
        "output_quota_state::text = 'none'::text OR output_quota_key IS NOT NULL AND output_quota_bytes IS NOT NULL AND output_quota_bytes > 0",
      ),
    ),
    parityCheck(
      "creative_jobs_check2",
      paritySql.raw(
        "(output_quota_state::text <> ALL (ARRAY['reserved'::character varying, 'commit_pending'::character varying, 'committed'::character varying]::text[])) OR output_quota_reservation_id IS NOT NULL",
      ),
    ),
    parityCheck(
      "creative_jobs_claim_fence_check",
      paritySql.raw("claim_fence >= 0"),
    ),
    parityCheck(
      "creative_jobs_execution_state_check",
      paritySql.raw(
        "execution_state::text = ANY (ARRAY['reservation_pending'::character varying, 'queued'::character varying, 'submitting'::character varying, 'running'::character varying, 'materializing'::character varying, 'output_verified'::character varying, 'failed_definitive'::character varying, 'cancelled_confirmed'::character varying, 'reconciling'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "creative_jobs_lease_pair_check",
      paritySql.raw("(lease_token IS NULL) = (lease_until IS NULL)"),
    ),
    parityCheck(
      "creative_jobs_materialization_intents_check",
      paritySql.raw("jsonb_typeof(materialization_intents) = 'object'::text"),
    ),
    parityCheck(
      "creative_jobs_output_quota_state_check",
      paritySql.raw(
        "output_quota_state::text = ANY (ARRAY['none'::character varying, 'reserve_pending'::character varying, 'reserved'::character varying, 'commit_pending'::character varying, 'committed'::character varying, 'release_pending'::character varying, 'released'::character varying, 'unknown'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({ name: "creative_jobs_pkey", columns: [t.id] }),
    parityUnique("creative_jobs_provider_key_provider_external_id_key").on(
      t.providerKey,
      t.providerExternalId,
    ),
    parityUnique("creative_jobs_quote_uq").on(t.workspaceId, t.quoteId),
    parityCheck(
      "creative_jobs_settlement_state_check",
      paritySql.raw(
        "settlement_state::text = ANY (ARRAY['none'::character varying, 'reserve_pending'::character varying, 'reserved'::character varying, 'capture_pending'::character varying, 'captured'::character varying, 'release_pending'::character varying, 'released'::character varying, 'reconciling'::character varying]::text[])",
      ),
    ),
    parityCheck("creative_jobs_version_check", paritySql.raw("version > 0")),
    parityUnique(
      "creative_jobs_workspace_id_actor_id_operation_idempotency_k_key",
    ).on(t.workspaceId, t.actorId, t.operation, t.idempotencyKey),
    parityUnique("creative_jobs_workspace_id_id_key").on(t.workspaceId, t.id),
    parityForeignKey({
      name: "creative_jobs_workspace_id_quote_id_fkey",
      columns: [t.workspaceId, t.quoteId],
      foreignColumns: [creativeQuotes.workspaceId, creativeQuotes.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityIndex("creative_jobs_due_idx")
      .using(
        "btree",
        paritySql.raw("execution_state"),
        paritySql.raw("next_attempt_at"),
      )
      .where(
        paritySql.raw(
          "execution_state::text <> ALL (ARRAY['output_verified'::character varying, 'failed_definitive'::character varying, 'cancelled_confirmed'::character varying]::text[])",
        ),
      ),
  ],
);

/** Append-only provider/storage observations used as terminal quota evidence. */
export const creativeGenerationReceipts = pgTable(
  "creative_generation_receipts",
  {
    id: uuid("id").defaultRandom().notNull(),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "creative_generation_receipts_attempt_check",
      paritySql.raw(
        "(receipt_type::text <> ALL (ARRAY['output_rejected'::character varying, 'output_put_intent'::character varying, 'output_put_confirmed'::character varying, 'output_put_failed'::character varying, 'output_put_unknown'::character varying, 'output_delete_intent'::character varying, 'output_delete_confirmed'::character varying, 'provider_observation'::character varying]::text[])) OR attempt_key IS NOT NULL AND length(attempt_key::text) >= 1 AND length(attempt_key::text) <= 220",
      ),
    ),
    parityCheck(
      "creative_generation_receipts_fence_check",
      paritySql.raw("claim_fence > 0"),
    ),
    parityCheck(
      "creative_generation_receipts_hash_check",
      paritySql.raw("receipt_hash::text ~ '^[0-9a-f]{64}$'::text"),
    ),
    parityForeignKey({
      name: "creative_generation_receipts_job_fk",
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [creativeJobs.workspaceId, creativeJobs.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "creative_generation_receipts_never_dispatched_check",
      paritySql.raw(
        "receipt_type::text <> 'never_dispatched'::text OR provider_key IS NULL AND provider_client_ref IS NULL AND provider_external_id IS NULL AND attempt_key IS NULL",
      ),
    ),
    parityCheck(
      "creative_generation_receipts_output_rejected_check",
      paritySql.raw(
        "receipt_type::text <> 'output_rejected'::text OR provider_key IS NOT NULL AND provider_client_ref IS NOT NULL AND provider_external_id IS NOT NULL AND attempt_key IS NOT NULL",
      ),
    ),
    parityCheck(
      "creative_generation_receipts_payload_check",
      paritySql.raw("jsonb_typeof(payload) = 'object'::text"),
    ),
    parityPrimaryKey({
      name: "creative_generation_receipts_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "creative_generation_receipts_provider_observation_check",
      paritySql.raw(
        "receipt_type::text <> 'provider_observation'::text OR provider_key IS NOT NULL AND provider_client_ref IS NOT NULL AND provider_external_id IS NOT NULL",
      ),
    ),
    parityUnique("creative_generation_receipts_receipt_sequence_key").on(
      t.receiptSequence,
    ),
    parityUnique("creative_generation_receipts_scope_id_uq").on(
      t.workspaceId,
      t.jobId,
      t.id,
    ),
    parityCheck(
      "creative_generation_receipts_terminal_attempt_check",
      paritySql.raw(
        "receipt_type::text <> 'terminal_proof'::text OR attempt_key IS NOT NULL",
      ),
    ),
    parityCheck(
      "creative_generation_receipts_type_check",
      paritySql.raw(
        "receipt_type::text = ANY (ARRAY['dispatch_intent'::character varying, 'provider_observation'::character varying, 'never_dispatched'::character varying, 'output_rejected'::character varying, 'output_put_intent'::character varying, 'output_put_confirmed'::character varying, 'output_put_failed'::character varying, 'output_put_unknown'::character varying, 'output_delete_intent'::character varying, 'output_delete_confirmed'::character varying, 'terminal_proof'::character varying]::text[])",
      ),
    ),
    parityUnique("creative_generation_receipts_workspace_id_uq").on(
      t.workspaceId,
      t.id,
    ),
    parityUniqueIndex("creative_generation_receipts_attempt_event_uq")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("job_id"),
        paritySql.raw("receipt_type"),
        paritySql.raw("attempt_key"),
      )
      .where(paritySql.raw("attempt_key IS NOT NULL")),
    parityUniqueIndex("creative_generation_receipts_dispatch_exclusion_uq")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("job_id"),
        paritySql.raw("receipt_type"),
      )
      .where(
        paritySql.raw(
          "receipt_type::text = ANY (ARRAY['dispatch_intent'::character varying, 'never_dispatched'::character varying]::text[])",
        ),
      ),
    parityIndex("creative_generation_receipts_job_type_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("job_id"),
      paritySql.raw("receipt_type"),
      paritySql.raw("created_at"),
    ),
  ],
);

export const creativeOutbox = pgTable(
  "creative_outbox",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    jobId: uuid("job_id"),
    kind: varchar("kind", { length: 40 }).notNull(),
    operationKey: varchar("operation_key", { length: 220 }).notNull(),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "creative_outbox_attempts_check",
      paritySql.raw("attempts >= 0"),
    ),
    parityCheck(
      "creative_outbox_kind_check",
      paritySql.raw(
        "kind::text = ANY (ARRAY['reserve'::character varying, 'dispatch'::character varying, 'materialize'::character varying, 'capture'::character varying, 'release'::character varying, 'reconcile'::character varying, 'cancel'::character varying, 'cleanup'::character varying]::text[])",
      ),
    ),
    parityUnique("creative_outbox_operation_key_key").on(t.operationKey),
    parityPrimaryKey({ name: "creative_outbox_pkey", columns: [t.id] }),
    parityCheck(
      "creative_outbox_status_check",
      paritySql.raw(
        "status::text = ANY (ARRAY['pending'::character varying, 'leased'::character varying, 'done'::character varying, 'dead'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "creative_outbox_workspace_id_job_id_fkey",
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [creativeJobs.workspaceId, creativeJobs.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityIndex("creative_outbox_due_idx")
      .using("btree", paritySql.raw("status"), paritySql.raw("next_attempt_at"))
      .where(
        paritySql.raw(
          "status::text = ANY (ARRAY['pending'::character varying, 'leased'::character varying]::text[])",
        ),
      ),
    parityIndex("creative_outbox_job_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("job_id"),
      paritySql.raw("kind"),
    ),
  ],
);

export const creativeJobEvents = pgTable(
  "creative_job_events",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    jobId: uuid("job_id").notNull(),
    eventType: varchar("event_type", { length: 80 }).notNull(),
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    createdAt: time("created_at"),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({ name: "creative_job_events_pkey", columns: [t.id] }),
    parityForeignKey({
      name: "creative_job_events_workspace_id_job_id_fkey",
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [creativeJobs.workspaceId, creativeJobs.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
  ],
);

export const creativeProviderInbox = pgTable(
  "creative_provider_inbox",
  {
    id: uuid("id").defaultRandom().notNull(),
    providerKey: varchar("provider_key", { length: 80 }).notNull(),
    eventId: varchar("event_id", { length: 200 }).notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    jobId: uuid("job_id").notNull(),
    eventType: varchar("event_type", { length: 80 }).notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    payload: jsonb("payload")
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    receivedAt: time("received_at"),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({ name: "creative_provider_inbox_pkey", columns: [t.id] }),
    parityUnique("creative_provider_inbox_provider_key_event_id_key").on(
      t.providerKey,
      t.eventId,
    ),
    parityForeignKey({
      name: "creative_provider_inbox_workspace_id_job_id_fkey",
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [creativeJobs.workspaceId, creativeJobs.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
  ],
);

export const creativeCustomSourceAttachments = pgTable(
  "creative_custom_source_attachments",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    creativeId: uuid("creative_id").notNull(),
    variantId: uuid("variant_id").notNull(),
    createdBy: uuid("created_by").notNull(),
    requestKey: uuid("request_key").notNull(),
    requestDigest: text("request_digest").notNull(),
    creativeVersion: integer("creative_version").notNull(),
    variantVersion: integer("variant_version").notNull(),
    draftInputHash: text("draft_input_hash").notNull(),
    mediaId: uuid("media_id").notNull(),
    mediaVersion: integer("media_version").notNull(),
    sourceUploaderId: uuid("source_uploader_id").notNull(),
    reservationId: uuid("reservation_id").notNull(),
    objectKey: text("object_key").notNull(),
    objectVersion: text("object_version").notNull(),
    checksumSha256: text("checksum_sha256").notNull(),
    byteSize: bigint("byte_size", { mode: "number" }).notNull(),
    mime: text("mime").notNull(),
    kind: text("kind").$type<"image" | "video">().notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    durationMs: integer("duration_ms"),
    rightsPolicyVersion: integer("rights_policy_version").notNull(),
    birthAuditId: uuid("birth_audit_id").notNull(),
    createdAt: time("created_at"),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "creative_csa_pkey",
      columns: [t.workspaceId, t.id],
    }),
    parityUnique("creative_csa_variant_uq").on(t.workspaceId, t.variantId),
    parityUnique("creative_csa_request_uq").on(
      t.workspaceId,
      t.createdBy,
      t.requestKey,
    ),
    parityUnique("creative_csa_audit_uq").on(t.birthAuditId),
    parityCheck(
      "creative_csa_versions_ck",
      paritySql.raw(
        "creative_version > 0 AND variant_version > 0 AND media_version > 0 AND rights_policy_version = 1",
      ),
    ),
    parityCheck(
      "creative_csa_digests_ck",
      paritySql.raw(
        "request_digest ~ '^[0-9a-f]{64}$' AND draft_input_hash ~ '^[0-9a-f]{64}$' AND checksum_sha256 ~ '^[0-9a-f]{64}$'",
      ),
    ),
    parityCheck(
      "creative_csa_object_ck",
      paritySql.raw(
        "length(object_key) BETWEEN 1 AND 2048 AND length(object_version) BETWEEN 1 AND 1024 AND byte_size BETWEEN 1 AND 104857600 AND width > 0 AND height > 0",
      ),
    ),
    parityCheck(
      "creative_csa_kind_ck",
      paritySql.raw(
        "(kind = 'image' AND mime IN ('image/jpeg', 'image/png', 'image/webp') AND duration_ms IS NULL) OR (kind = 'video' AND mime IN ('video/mp4', 'video/quicktime') AND duration_ms IS NOT NULL AND duration_ms > 0)",
      ),
    ),
    parityForeignKey({
      name: "creative_csa_variant_fk",
      columns: [t.workspaceId, t.creativeId, t.variantId],
      foreignColumns: [
        creativeVariants.workspaceId,
        creativeVariants.creativeId,
        creativeVariants.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_csa_media_fk",
      columns: [t.workspaceId, t.mediaId],
      foreignColumns: [creativeMedia.workspaceId, creativeMedia.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_csa_reservation_fk",
      columns: [t.reservationId, t.workspaceId],
      foreignColumns: [
        billingPilotReservations.id,
        billingPilotReservations.workspaceId,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_csa_actor_fk",
      columns: [t.createdBy],
      foreignColumns: [users.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_csa_uploader_fk",
      columns: [t.sourceUploaderId],
      foreignColumns: [users.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_csa_audit_fk",
      columns: [t.birthAuditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
  ],
);

export const creativeDistributionContentRevisions = pgTable(
  "creative_distribution_content_revisions",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    createdBy: uuid("created_by").notNull(),
    requestKey: uuid("request_key").notNull(),
    requestDigest: text("request_digest").notNull(),
    protocol: text("protocol")
      .default("creative_generated_content_v1")
      .notNull(),
    provenanceTag: text("provenance_tag").default("generated").notNull(),
    creativeVersionId: uuid("creative_version_id").notNull(),
    mediaId: uuid("media_id").notNull(),
    mediaVersion: integer("media_version").notNull(),
    annotationRevisionId: uuid("annotation_revision_id").notNull(),
    annotationRevision: integer("annotation_revision").notNull(),
    caption: text("caption").notNull(),
    sourceJobId: uuid("source_job_id").notNull(),
    executionApprovalId: uuid("execution_approval_id").notNull(),
    originalAnnotationRevisionId: uuid(
      "original_annotation_revision_id",
    ).notNull(),
    originalSourceRevision: integer("original_source_revision").notNull(),
    originalApprovalDigest: text("original_approval_digest").notNull(),
    objectKey: text("object_key").notNull(),
    objectVersion: text("object_version").notNull(),
    checksumSha256: text("checksum_sha256").notNull(),
    byteSize: bigint("byte_size", { mode: "number" }).notNull(),
    contentType: text("content_type").notNull(),
    mandatoryFacts: jsonb("mandatory_facts").notNull(),
    mandatoryDisclosures: jsonb("mandatory_disclosures").notNull(),
    policyRevision: integer("policy_revision").notNull(),
    contentDigest: text("content_digest").notNull(),
    birthAuditId: uuid("birth_audit_id").notNull(),
    createdAt: time("created_at"),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "creative_dcr_pkey",
      columns: [t.workspaceId, t.id],
    }),
    parityUnique("creative_dcr_request_uq").on(
      t.workspaceId,
      t.createdBy,
      t.requestKey,
    ),
    parityUnique("creative_dcr_audit_uq").on(t.birthAuditId),
    parityCheck(
      "creative_dcr_protocol_ck",
      paritySql.raw(
        "protocol = 'creative_generated_content_v1' AND provenance_tag = 'generated'",
      ),
    ),
    parityCheck(
      "creative_dcr_versions_ck",
      paritySql.raw(
        "media_version > 0 AND annotation_revision > 0 AND original_source_revision > 0",
      ),
    ),
    parityCheck(
      "creative_dcr_caption_ck",
      paritySql.raw("length(caption) <= 5000"),
    ),
    parityCheck(
      "creative_dcr_digests_ck",
      paritySql.raw(
        "request_digest ~ '^[0-9a-f]{64}$' AND original_approval_digest ~ '^[0-9a-f]{64}$' AND checksum_sha256 ~ '^[0-9a-f]{64}$' AND content_digest ~ '^[0-9a-f]{64}$'",
      ),
    ),
    parityCheck(
      "creative_dcr_object_ck",
      paritySql.raw(
        "length(object_key) BETWEEN 1 AND 2048 AND length(object_version) BETWEEN 1 AND 1024 AND byte_size BETWEEN 1 AND 52428800 AND content_type = 'video/mp4'",
      ),
    ),
    parityCheck(
      "creative_dcr_policy_ck",
      paritySql.raw(
        'policy_revision = 1 AND mandatory_disclosures = \'["synthetic_media"]\'::jsonb AND mandatory_facts = \'{"generated":true,"syntheticMedia":true}\'::jsonb',
      ),
    ),
    parityForeignKey({
      name: "creative_dcr_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_dcr_actor_fk",
      columns: [t.createdBy],
      foreignColumns: [users.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_dcr_audit_fk",
      columns: [t.birthAuditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_dcr_variant_fk",
      columns: [t.workspaceId, t.creativeVersionId],
      foreignColumns: [creativeVariants.workspaceId, creativeVariants.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_dcr_media_fk",
      columns: [t.workspaceId, t.mediaId],
      foreignColumns: [creativeMedia.workspaceId, creativeMedia.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_dcr_job_fk",
      columns: [t.workspaceId, t.sourceJobId],
      foreignColumns: [creativeJobs.workspaceId, creativeJobs.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_dcr_approval_fk",
      columns: [t.workspaceId, t.executionApprovalId],
      foreignColumns: [creativeQuotes.workspaceId, creativeQuotes.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_dcr_annotation_fk",
      columns: [t.workspaceId, t.creativeVersionId, t.annotationRevisionId],
      foreignColumns: [
        creativeAnnotationRevisions.workspaceId,
        creativeAnnotationRevisions.variantId,
        creativeAnnotationRevisions.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_dcr_original_annotation_fk",
      columns: [
        t.workspaceId,
        t.creativeVersionId,
        t.originalAnnotationRevisionId,
      ],
      foreignColumns: [
        creativeAnnotationRevisions.workspaceId,
        creativeAnnotationRevisions.variantId,
        creativeAnnotationRevisions.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
  ],
);

export const creativeDistributionRetentions = pgTable(
  "creative_distribution_retentions",
  {
    distributionRevisionId: uuid("distribution_revision_id"),
    distributionContentDigest: text("distribution_content_digest"),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "creative_retention_dcr_pair_ck",
      paritySql.raw(
        "(distribution_revision_id IS NULL AND distribution_content_digest IS NULL) OR (distribution_revision_id IS NOT NULL AND distribution_content_digest IS NOT NULL AND distribution_content_digest ~ '^[0-9a-f]{64}$')",
      ),
    ),
    parityForeignKey({
      name: "creative_retention_dcr_fk",
      columns: [t.workspaceId, t.distributionRevisionId],
      foreignColumns: [
        creativeDistributionContentRevisions.workspaceId,
        creativeDistributionContentRevisions.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_distribution_retenti_workspace_id_creative_versio_fkey",
      columns: [t.workspaceId, t.creativeVersionId],
      foreignColumns: [creativeVariants.workspaceId, creativeVariants.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_distribution_retenti_workspace_id_execution_appro_fkey",
      columns: [t.workspaceId, t.executionApprovalId],
      foreignColumns: [creativeQuotes.workspaceId, creativeQuotes.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "creative_distribution_retentio_disclosure_policy_revision_check",
      paritySql.raw("disclosure_policy_revision > 0"),
    ),
    parityForeignKey({
      name: "creative_distribution_retention_workspace_id_source_job_id_fkey",
      columns: [t.workspaceId, t.sourceJobId],
      foreignColumns: [creativeJobs.workspaceId, creativeJobs.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "creative_distribution_retentions_byte_size_check",
      paritySql.raw("byte_size >= 1 AND byte_size <= 52428800"),
    ),
    parityCheck(
      "creative_distribution_retentions_checksum_sha256_check",
      paritySql.raw("checksum_sha256::text ~ '^[0-9a-f]{64}$'::text"),
    ),
    parityCheck(
      "creative_distribution_retentions_content_type_check",
      paritySql.raw("content_type::text = 'video/mp4'::text"),
    ),
    parityCheck(
      "creative_distribution_retentions_mandatory_disclosures_check",
      paritySql.raw("jsonb_typeof(mandatory_disclosures) = 'array'::text"),
    ),
    parityCheck(
      "creative_distribution_retentions_media_version_check",
      paritySql.raw("media_version > 0"),
    ),
    parityCheck(
      "creative_distribution_retentions_object_key_check",
      paritySql.raw("length(object_key) > 0"),
    ),
    parityCheck(
      "creative_distribution_retentions_object_version_check",
      paritySql.raw("length(object_version) > 0"),
    ),
    parityPrimaryKey({
      name: "creative_distribution_retentions_pkey",
      columns: [t.workspaceId, t.placementId, t.placementRevision, t.mediaId],
    }),
    parityCheck(
      "creative_distribution_retentions_placement_revision_check",
      paritySql.raw("placement_revision > 0"),
    ),
    parityCheck(
      "creative_distribution_retentions_source_revision_check",
      paritySql.raw("source_revision > 0"),
    ),
    parityForeignKey({
      name: "creative_distribution_retentions_workspace_id_media_id_fkey",
      columns: [t.workspaceId, t.mediaId],
      foreignColumns: [creativeMedia.workspaceId, creativeMedia.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityIndex("creative_distribution_retentions_media_active_idx")
      .using("btree", paritySql.raw("workspace_id"), paritySql.raw("media_id"))
      .where(paritySql.raw("released_at IS NULL")),
    parityIndex("creative_distribution_retentions_placement_active_idx")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("placement_id"),
        paritySql.raw("placement_revision"),
      )
      .where(paritySql.raw("released_at IS NULL")),
  ],
);

export const creativeSocialTextOperations = pgTable(
  "creative_social_text_operations",
  {
    workspaceId: uuid("workspace_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    operationId: varchar("operation_id", { length: 200 }).notNull(),
    request: jsonb("request").$type<Record<string, unknown>>().notNull(),
    reservationId: text("reservation_id").notNull(),
    setId: text("set_id"),
    state: jsonb("state").$type<Record<string, unknown>>().notNull(),
    leaseUntil: bigint("lease_until", { mode: "number" }),
    result: jsonb("result").$type<Record<string, unknown>>(),
    observations: jsonb("observations")
      .$type<unknown[]>()
      .default([])
      .notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "creative_social_text_operations_pkey",
      columns: [t.workspaceId, t.actorId, t.operationId],
    }),
    parityUnique(
      "creative_social_text_operations_workspace_id_reservation_id_key",
    ).on(t.workspaceId, t.reservationId),
    parityForeignKey({
      name: "creative_social_text_operations_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "creative_social_text_operations_actor_id_fkey",
      columns: [t.actorId],
      foreignColumns: [users.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "creative_social_text_operations_operation_id_check",
      paritySql.raw("length(operation_id::text) > 0"),
    ),
    parityCheck(
      "creative_social_text_operations_reservation_id_check",
      paritySql.raw("length(reservation_id) > 0"),
    ),
    parityCheck(
      "creative_social_text_operations_request_check",
      paritySql.raw("(request ->> 'inputHash'::text) ~ '^[0-9a-f]{64}$'::text"),
    ),
    parityCheck(
      "creative_social_text_operations_check",
      paritySql.raw(
        "(state ->> 'id'::text) = operation_id::text AND (state ->> 'purpose'::text) = (request ->> 'purpose'::text)",
      ),
    ),
    parityCheck(
      "creative_social_text_operations_state_check",
      paritySql.raw("((state ->> 'version'::text)::integer) > 0"),
    ),
    parityCheck(
      "creative_social_text_operations_state_check1",
      paritySql.raw(
        "(state ->> 'phase'::text) IN ('queued', 'generating', 'validating', 'reconciliation_pending', 'completed', 'failed', 'expired', 'cancelled')",
      ),
    ),
    parityCheck(
      "creative_social_text_operations_check1",
      paritySql.raw(
        "(state ->> 'phase'::text) <> 'completed'::text OR result IS NOT NULL",
      ),
    ),
    parityCheck(
      "creative_social_text_operations_check2",
      paritySql.raw(`result IS NULL OR CASE request->>'purpose'
        WHEN 'full' THEN jsonb_array_length(result->'variants') IS NOT DISTINCT FROM 3
        WHEN 'refine' THEN jsonb_array_length(result->'variants') IS NOT DISTINCT FROM 1
        WHEN 'validate' THEN result ? 'validation'
        WHEN 'prepare' THEN result ? 'preparation'
        WHEN 'recovery_prepare' THEN result ? 'preparation'
        ELSE false END`),
    ),
    parityUniqueIndex("creative_social_text_active_set")
      .using("btree", paritySql.raw("workspace_id"), paritySql.raw("set_id"))
      .where(
        paritySql.raw(
          "set_id IS NOT NULL AND (state ->> 'phase'::text) IN ('queued', 'generating', 'validating', 'reconciliation_pending')",
        ),
      ),
    parityIndex("creative_social_text_leases")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("lease_until"),
      )
      .where(paritySql.raw("lease_until IS NOT NULL")),
  ],
);

export * from "./generated-output-deletion-schema";
export * from "./instagram-schema";
