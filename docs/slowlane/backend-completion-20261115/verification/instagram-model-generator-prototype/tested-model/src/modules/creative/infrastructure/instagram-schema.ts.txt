import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  type PgTableExtraConfigValue,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import {
  creativeAnnotationRevisions,
  creativeJobs,
  creativeMedia,
  creativeQuotes,
  creativeVariants,
} from "@/modules/creative/infrastructure/schema";
import {
  identityAuditEvents,
  identityWorkspaces,
} from "@/modules/identity/infrastructure/schema";
import { publishingPlacements } from "@/modules/publishing/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";

export const creativeInstagramCopyPreparations = pgTable(
  "creative_instagram_copy_preparations",
  {
    id: uuid("id").default(sql.raw("gen_random_uuid()")).notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    requestKey: uuid("request_key").notNull(),
    sourceMediaId: uuid("source_media_id").notNull(),
    sourceMediaVersion: integer("source_media_version").notNull(),
    sourceObjectVersion: text("source_object_version").notNull(),
    sourceChecksumSha256: text("source_checksum_sha256").notNull(),
    sourceBytes: bigint("source_bytes", { mode: "bigint" }).notNull(),
    outputMediaId: uuid("output_media_id").notNull(),
    state: text("state").notNull(),
    leaseToken: uuid("lease_token").notNull(),
    fence: bigint("fence", { mode: "bigint" }).notNull(),
    leaseUntil: timestamp("lease_until", { withTimezone: true }).notNull(),
    normalizedChecksumSha256: text("normalized_checksum_sha256"),
    normalizedBytes: bigint("normalized_bytes", { mode: "bigint" }),
    technicalFacts: jsonb("technical_facts"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .default(sql.raw("clock_timestamp()"))
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .default(sql.raw("clock_timestamp()"))
      .notNull(),
    creationTransactionId: bigint("creation_transaction_id", { mode: "bigint" })
      .default(sql.raw("txid_current()"))
      .notNull(),
    sourceKind: text("source_kind")
      .default(sql.raw("'uploaded'::text"))
      .notNull(),
    parentCreativeVersionId: uuid("parent_creative_version_id"),
    parentSourceJobId: uuid("parent_source_job_id"),
    parentQuoteId: uuid("parent_quote_id"),
    parentAnnotationRevisionId: uuid("parent_annotation_revision_id"),
    parentProvenance: jsonb("parent_provenance"),
    parentProvenanceDigest: text("parent_provenance_digest"),
  },
  (t): PgTableExtraConfigValue[] => [
    unique(
      "creative_instagram_copy_prepa_workspace_id_actor_id_request_key",
    ).on(t.workspaceId, t.actorId, t.requestKey),
    foreignKey({
      name: "creative_instagram_copy_prepa_workspace_id_source_media_id_fkey",
      columns: [t.workspaceId, t.sourceMediaId],
      foreignColumns: [creativeMedia.workspaceId, creativeMedia.id],
    }),
    unique(
      "creative_instagram_copy_prepar_workspace_id_output_media_id_key",
    ).on(t.workspaceId, t.outputMediaId),
    check(
      "creative_instagram_copy_preparatio_source_checksum_sha256_check",
      sql.raw("source_checksum_sha256 ~ '^[0-9a-f]{64}$'::text"),
    ),
    foreignKey({
      name: "creative_instagram_copy_preparations_actor_id_fkey",
      columns: [t.actorId],
      foreignColumns: [users.id],
    }),
    check(
      "creative_instagram_copy_preparations_check",
      sql.raw("source_media_id <> output_media_id"),
    ),
    check(
      "creative_instagram_copy_preparations_check1",
      sql.raw(
        "((state = ANY (ARRAY['encoding'::text, 'failed'::text])) AND normalized_checksum_sha256 IS NULL AND normalized_bytes IS NULL AND technical_facts IS NULL OR (state = ANY (ARRAY['uploading'::text, 'ready'::text, 'unknown'::text, 'capacity_denied'::text])) AND normalized_checksum_sha256 ~ '^[0-9a-f]{64}$'::text AND normalized_bytes >= 1 AND normalized_bytes <= 52428800 AND jsonb_typeof(technical_facts) = 'object'::text) IS TRUE",
      ),
    ),
    check(
      "creative_instagram_copy_preparations_fence_check",
      sql.raw("fence > 0"),
    ),
    primaryKey({
      name: "creative_instagram_copy_preparations_pkey",
      columns: [t.id],
    }),
    check(
      "creative_instagram_copy_preparations_source_bytes_check",
      sql.raw("source_bytes >= 1 AND source_bytes <= 52428800"),
    ),
    check(
      "creative_instagram_copy_preparations_source_kind_check",
      sql.raw("source_kind = ANY (ARRAY['uploaded'::text, 'generated'::text])"),
    ),
    check(
      "creative_instagram_copy_preparations_source_media_version_check",
      sql.raw("source_media_version > 0"),
    ),
    check(
      "creative_instagram_copy_preparations_state_check",
      sql.raw(
        "state = ANY (ARRAY['encoding'::text, 'uploading'::text, 'ready'::text, 'unknown'::text, 'failed'::text, 'capacity_denied'::text])",
      ),
    ),
    foreignKey({
      name: "creative_instagram_copy_preparations_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    }),
    unique("creative_instagram_copy_preparations_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    foreignKey({
      name: "creative_instagram_parent_annotation_fk",
      columns: [t.workspaceId, t.parentAnnotationRevisionId],
      foreignColumns: [
        creativeAnnotationRevisions.workspaceId,
        creativeAnnotationRevisions.id,
      ],
    }),
    check(
      "creative_instagram_parent_closed_ck",
      sql.raw(
        "(source_kind = 'uploaded'::text AND parent_creative_version_id IS NULL AND parent_source_job_id IS NULL AND parent_quote_id IS NULL AND parent_annotation_revision_id IS NULL AND parent_provenance IS NULL AND parent_provenance_digest IS NULL OR source_kind = 'generated'::text AND parent_creative_version_id IS NOT NULL AND parent_source_job_id IS NOT NULL AND parent_quote_id IS NOT NULL AND parent_annotation_revision_id IS NOT NULL AND jsonb_typeof(parent_provenance) = 'object'::text AND parent_provenance_digest ~ '^[0-9a-f]{64}$'::text) IS TRUE",
      ),
    ),
    foreignKey({
      name: "creative_instagram_parent_job_fk",
      columns: [t.workspaceId, t.parentSourceJobId],
      foreignColumns: [creativeJobs.workspaceId, creativeJobs.id],
    }),
    foreignKey({
      name: "creative_instagram_parent_quote_fk",
      columns: [t.workspaceId, t.parentQuoteId],
      foreignColumns: [creativeQuotes.workspaceId, creativeQuotes.id],
    }),
    foreignKey({
      name: "creative_instagram_parent_variant_fk",
      columns: [t.workspaceId, t.parentCreativeVersionId],
      foreignColumns: [creativeVariants.workspaceId, creativeVariants.id],
    }),
    index("creative_instagram_parent_annotation_idx").using(
      "btree",
      sql.raw("workspace_id"),
      sql.raw("parent_annotation_revision_id"),
    ),
    index("creative_instagram_parent_job_idx").using(
      "btree",
      sql.raw("workspace_id"),
      sql.raw("parent_source_job_id"),
    ),
    index("creative_instagram_parent_quote_idx").using(
      "btree",
      sql.raw("workspace_id"),
      sql.raw("parent_quote_id"),
    ),
    index("creative_instagram_parent_variant_idx").using(
      "btree",
      sql.raw("workspace_id"),
      sql.raw("parent_creative_version_id"),
    ),
    index("creative_instagram_preparation_actor_idx").using(
      "btree",
      sql.raw("actor_id"),
    ),
    index("creative_instagram_preparation_source_idx").using(
      "btree",
      sql.raw("workspace_id"),
      sql.raw("source_media_id"),
    ),
  ],
);

export const creativeInstagramTechnicalReceipts = pgTable(
  "creative_instagram_technical_receipts",
  {
    id: uuid("id").default(sql.raw("gen_random_uuid()")).notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    preparationId: uuid("preparation_id").notNull(),
    mediaId: uuid("media_id").notNull(),
    mediaVersion: integer("media_version").notNull(),
    objectVersionDigest: text("object_version_digest").notNull(),
    checksumSha256: text("checksum_sha256").notNull(),
    byteSize: bigint("byte_size", { mode: "bigint" }).notNull(),
    sourceMediaId: uuid("source_media_id").notNull(),
    sourceMediaVersion: integer("source_media_version").notNull(),
    sourceChecksumSha256: text("source_checksum_sha256").notNull(),
    encoderPolicy: text("encoder_policy").notNull(),
    technicalFacts: jsonb("technical_facts").notNull(),
    technicalDigest: text("technical_digest").notNull(),
    auditEventId: uuid("audit_event_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .default(sql.raw("clock_timestamp()"))
      .notNull(),
    creationTransactionId: bigint("creation_transaction_id", { mode: "bigint" })
      .default(sql.raw("txid_current()"))
      .notNull(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique(
      "creative_instagram_technical__workspace_id_media_id_media_v_key",
    ).on(t.workspaceId, t.mediaId, t.mediaVersion),
    foreignKey({
      name: "creative_instagram_technical__workspace_id_source_media_id_fkey",
      columns: [t.workspaceId, t.sourceMediaId],
      foreignColumns: [creativeMedia.workspaceId, creativeMedia.id],
    }),
    foreignKey({
      name: "creative_instagram_technical_r_workspace_id_preparation_id_fkey",
      columns: [t.workspaceId, t.preparationId],
      foreignColumns: [
        creativeInstagramCopyPreparations.workspaceId,
        creativeInstagramCopyPreparations.id,
      ],
    }),
    check(
      "creative_instagram_technical_recei_source_checksum_sha256_check",
      sql.raw("source_checksum_sha256 ~ '^[0-9a-f]{64}$'::text"),
    ),
    check(
      "creative_instagram_technical_receip_object_version_digest_check",
      sql.raw("object_version_digest ~ '^[0-9a-f]{64}$'::text"),
    ),
    check(
      "creative_instagram_technical_receipt_source_media_version_check",
      sql.raw("source_media_version > 0"),
    ),
    foreignKey({
      name: "creative_instagram_technical_receipt_workspace_id_media_id_fkey",
      columns: [t.workspaceId, t.mediaId],
      foreignColumns: [creativeMedia.workspaceId, creativeMedia.id],
    }),
    foreignKey({
      name: "creative_instagram_technical_receipts_audit_event_id_fkey",
      columns: [t.auditEventId],
      foreignColumns: [identityAuditEvents.id],
    }),
    check(
      "creative_instagram_technical_receipts_byte_size_check",
      sql.raw("byte_size >= 1 AND byte_size <= 52428800"),
    ),
    check(
      "creative_instagram_technical_receipts_check",
      sql.raw("media_id <> source_media_id"),
    ),
    check(
      "creative_instagram_technical_receipts_checksum_sha256_check",
      sql.raw("checksum_sha256 ~ '^[0-9a-f]{64}$'::text"),
    ),
    check(
      "creative_instagram_technical_receipts_encoder_policy_check",
      sql.raw("encoder_policy = 'creative-instagram-h264-copy-v1'::text"),
    ),
    check(
      "creative_instagram_technical_receipts_media_version_check",
      sql.raw("media_version > 0"),
    ),
    primaryKey({
      name: "creative_instagram_technical_receipts_pkey",
      columns: [t.id],
    }),
    unique("creative_instagram_technical_receipts_preparation_id_key").on(
      t.preparationId,
    ),
    check(
      "creative_instagram_technical_receipts_technical_digest_check",
      sql.raw("technical_digest ~ '^[0-9a-f]{64}$'::text"),
    ),
    unique("creative_instagram_technical_receipts_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    index("creative_instagram_receipt_audit_idx").using(
      "btree",
      sql.raw("audit_event_id"),
    ),
    index("creative_instagram_receipt_source_idx").using(
      "btree",
      sql.raw("workspace_id"),
      sql.raw("source_media_id"),
    ),
  ],
);

export const creativeInstagramCopyApprovals = pgTable(
  "creative_instagram_copy_approvals",
  {
    id: uuid("id").default(sql.raw("gen_random_uuid()")).notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    protocol: text("protocol").notNull(),
    preparationId: uuid("preparation_id").notNull(),
    mediaId: uuid("media_id").notNull(),
    mediaVersion: integer("media_version").notNull(),
    technicalReceiptId: uuid("technical_receipt_id").notNull(),
    technicalDigest: text("technical_digest").notNull(),
    parentProvenanceDigest: text("parent_provenance_digest").notNull(),
    creativeVersionId: uuid("creative_version_id").notNull(),
    variantVersion: integer("variant_version").notNull(),
    annotationRevisionId: uuid("annotation_revision_id").notNull(),
    annotationRevision: integer("annotation_revision").notNull(),
    annotationHeadVersion: integer("annotation_head_version").notNull(),
    actorUserId: uuid("actor_user_id").notNull(),
    actorSessionHash: text("actor_session_hash").notNull(),
    sessionKeyId: text("session_key_id").notNull(),
    requestKey: uuid("request_key").notNull(),
    requestDigest: text("request_digest").notNull(),
    sourceVersion: text("source_version").notNull(),
    approvalDigest: text("approval_digest").notNull(),
    disclosurePolicyRevision: integer("disclosure_policy_revision").notNull(),
    mandatoryDisclosures: jsonb("mandatory_disclosures").notNull(),
    auditEventId: uuid("audit_event_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .default(sql.raw("clock_timestamp()"))
      .notNull(),
    creationTransactionId: bigint("creation_transaction_id", { mode: "bigint" })
      .default(sql.raw("txid_current()"))
      .notNull(),
  },
  (t): PgTableExtraConfigValue[] => [
    foreignKey({
      name: "creative_instagram_copy_appr_workspace_id_creative_versio_fkey1",
      columns: [t.workspaceId, t.creativeVersionId, t.annotationRevisionId],
      foreignColumns: [
        creativeAnnotationRevisions.workspaceId,
        creativeAnnotationRevisions.variantId,
        creativeAnnotationRevisions.id,
      ],
    }),
    unique(
      "creative_instagram_copy_appro_workspace_id_actor_user_id_re_key",
    ).on(t.workspaceId, t.actorUserId, t.requestKey),
    foreignKey({
      name: "creative_instagram_copy_appro_workspace_id_creative_versio_fkey",
      columns: [t.workspaceId, t.creativeVersionId],
      foreignColumns: [creativeVariants.workspaceId, creativeVariants.id],
    }),
    foreignKey({
      name: "creative_instagram_copy_appro_workspace_id_technical_recei_fkey",
      columns: [t.workspaceId, t.technicalReceiptId],
      foreignColumns: [
        creativeInstagramTechnicalReceipts.workspaceId,
        creativeInstagramTechnicalReceipts.id,
      ],
    }),
    check(
      "creative_instagram_copy_approv_disclosure_policy_revision_check",
      sql.raw("disclosure_policy_revision > 0"),
    ),
    foreignKey({
      name: "creative_instagram_copy_approv_workspace_id_preparation_id_fkey",
      columns: [t.workspaceId, t.preparationId],
      foreignColumns: [
        creativeInstagramCopyPreparations.workspaceId,
        creativeInstagramCopyPreparations.id,
      ],
    }),
    check(
      "creative_instagram_copy_approval_parent_provenance_digest_check",
      sql.raw("parent_provenance_digest ~ '^[0-9a-f]{64}$'::text"),
    ),
    check(
      "creative_instagram_copy_approvals_actor_session_hash_check",
      sql.raw("actor_session_hash ~ '^[0-9a-f]{64}$'::text"),
    ),
    foreignKey({
      name: "creative_instagram_copy_approvals_actor_user_id_fkey",
      columns: [t.actorUserId],
      foreignColumns: [users.id],
    }),
    check(
      "creative_instagram_copy_approvals_annotation_head_version_check",
      sql.raw("annotation_head_version > 0"),
    ),
    check(
      "creative_instagram_copy_approvals_annotation_revision_check",
      sql.raw("annotation_revision > 0"),
    ),
    check(
      "creative_instagram_copy_approvals_approval_digest_check",
      sql.raw("approval_digest ~ '^[0-9a-f]{64}$'::text"),
    ),
    foreignKey({
      name: "creative_instagram_copy_approvals_audit_event_id_fkey",
      columns: [t.auditEventId],
      foreignColumns: [identityAuditEvents.id],
    }),
    check(
      "creative_instagram_copy_approvals_mandatory_disclosures_check",
      sql.raw("jsonb_typeof(mandatory_disclosures) = 'array'::text"),
    ),
    check(
      "creative_instagram_copy_approvals_media_version_check",
      sql.raw("media_version > 0"),
    ),
    primaryKey({
      name: "creative_instagram_copy_approvals_pkey",
      columns: [t.id],
    }),
    check(
      "creative_instagram_copy_approvals_protocol_check",
      sql.raw("protocol = 'creative_instagram_derived_approval_v1'::text"),
    ),
    check(
      "creative_instagram_copy_approvals_request_digest_check",
      sql.raw("request_digest ~ '^[0-9a-f]{64}$'::text"),
    ),
    check(
      "creative_instagram_copy_approvals_session_key_id_check",
      sql.raw("session_key_id ~ '^[A-Za-z0-9._-]{1,64}$'::text"),
    ),
    check(
      "creative_instagram_copy_approvals_source_version_check",
      sql.raw("source_version ~ '^[0-9a-f]{64}$'::text"),
    ),
    check(
      "creative_instagram_copy_approvals_technical_digest_check",
      sql.raw("technical_digest ~ '^[0-9a-f]{64}$'::text"),
    ),
    check(
      "creative_instagram_copy_approvals_variant_version_check",
      sql.raw("variant_version > 0"),
    ),
    unique("creative_instagram_copy_approvals_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    foreignKey({
      name: "creative_instagram_copy_approvals_workspace_id_media_id_fkey",
      columns: [t.workspaceId, t.mediaId],
      foreignColumns: [creativeMedia.workspaceId, creativeMedia.id],
    }),
    index("creative_instagram_approval_actor_idx").using(
      "btree",
      sql.raw("actor_user_id"),
    ),
    index("creative_instagram_approval_annotation_idx").using(
      "btree",
      sql.raw("workspace_id"),
      sql.raw("creative_version_id"),
      sql.raw("annotation_revision_id"),
    ),
    index("creative_instagram_approval_audit_idx").using(
      "btree",
      sql.raw("audit_event_id"),
    ),
    index("creative_instagram_approval_material_idx").using(
      "btree",
      sql.raw("workspace_id"),
      sql.raw("creative_version_id"),
      sql.raw("media_id"),
      sql.raw("media_version"),
    ),
    index("creative_instagram_approval_preparation_idx").using(
      "btree",
      sql.raw("workspace_id"),
      sql.raw("preparation_id"),
    ),
    index("creative_instagram_approval_technical_idx").using(
      "btree",
      sql.raw("workspace_id"),
      sql.raw("technical_receipt_id"),
    ),
  ],
);

export const creativeInstagramCopyRetentions = pgTable(
  "creative_instagram_copy_retentions",
  {
    workspaceId: uuid("workspace_id").notNull(),
    placementId: uuid("placement_id").notNull(),
    placementRevision: integer("placement_revision").notNull(),
    mediaId: uuid("media_id").notNull(),
    mediaVersion: integer("media_version").notNull(),
    creativeVersionId: uuid("creative_version_id").notNull(),
    derivedApprovalId: uuid("derived_approval_id").notNull(),
    technicalReceiptId: uuid("technical_receipt_id").notNull(),
    technicalDigest: text("technical_digest").notNull(),
    snapshotDigest: text("snapshot_digest").notNull(),
    sourceRevision: integer("source_revision").notNull(),
    disclosurePolicyRevision: integer("disclosure_policy_revision").notNull(),
    mandatoryDisclosures: jsonb("mandatory_disclosures").notNull(),
    objectKey: text("object_key").notNull(),
    objectVersion: text("object_version").notNull(),
    checksumSha256: text("checksum_sha256").notNull(),
    byteSize: bigint("byte_size", { mode: "bigint" }).notNull(),
    contentType: text("content_type").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .default(sql.raw("clock_timestamp()"))
      .notNull(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
  },
  (t): PgTableExtraConfigValue[] => [
    foreignKey({
      name: "creative_instagram_copy_reten_workspace_id_creative_versio_fkey",
      columns: [t.workspaceId, t.creativeVersionId],
      foreignColumns: [creativeVariants.workspaceId, creativeVariants.id],
    }),
    foreignKey({
      name: "creative_instagram_copy_reten_workspace_id_derived_approva_fkey",
      columns: [t.workspaceId, t.derivedApprovalId],
      foreignColumns: [
        creativeInstagramCopyApprovals.workspaceId,
        creativeInstagramCopyApprovals.id,
      ],
    }),
    foreignKey({
      name: "creative_instagram_copy_reten_workspace_id_technical_recei_fkey",
      columns: [t.workspaceId, t.technicalReceiptId],
      foreignColumns: [
        creativeInstagramTechnicalReceipts.workspaceId,
        creativeInstagramTechnicalReceipts.id,
      ],
    }),
    check(
      "creative_instagram_copy_retent_disclosure_policy_revision_check",
      sql.raw("disclosure_policy_revision > 0"),
    ),
    foreignKey({
      name: "creative_instagram_copy_retentio_workspace_id_placement_id_fkey",
      columns: [t.workspaceId, t.placementId],
      foreignColumns: [
        publishingPlacements.workspaceId,
        publishingPlacements.id,
      ],
    }),
    check(
      "creative_instagram_copy_retentions_byte_size_check",
      sql.raw("byte_size >= 1 AND byte_size <= 52428800"),
    ),
    check(
      "creative_instagram_copy_retentions_check",
      sql.raw("released_at IS NULL OR released_at >= created_at"),
    ),
    check(
      "creative_instagram_copy_retentions_checksum_sha256_check",
      sql.raw("checksum_sha256 ~ '^[0-9a-f]{64}$'::text"),
    ),
    check(
      "creative_instagram_copy_retentions_content_type_check",
      sql.raw("content_type = 'video/mp4'::text"),
    ),
    check(
      "creative_instagram_copy_retentions_mandatory_disclosures_check",
      sql.raw("jsonb_typeof(mandatory_disclosures) = 'array'::text"),
    ),
    check(
      "creative_instagram_copy_retentions_media_version_check",
      sql.raw("media_version > 0"),
    ),
    check(
      "creative_instagram_copy_retentions_object_key_check",
      sql.raw("length(object_key) > 0"),
    ),
    check(
      "creative_instagram_copy_retentions_object_version_check",
      sql.raw("length(object_version) > 0"),
    ),
    primaryKey({
      name: "creative_instagram_copy_retentions_pkey",
      columns: [t.workspaceId, t.placementId, t.placementRevision, t.mediaId],
    }),
    check(
      "creative_instagram_copy_retentions_placement_revision_check",
      sql.raw("placement_revision > 0"),
    ),
    check(
      "creative_instagram_copy_retentions_snapshot_digest_check",
      sql.raw("snapshot_digest ~ '^[0-9a-f]{64}$'::text"),
    ),
    check(
      "creative_instagram_copy_retentions_source_revision_check",
      sql.raw("source_revision > 0"),
    ),
    check(
      "creative_instagram_copy_retentions_technical_digest_check",
      sql.raw("technical_digest ~ '^[0-9a-f]{64}$'::text"),
    ),
    foreignKey({
      name: "creative_instagram_copy_retentions_workspace_id_media_id_fkey",
      columns: [t.workspaceId, t.mediaId],
      foreignColumns: [creativeMedia.workspaceId, creativeMedia.id],
    }),
    index("creative_instagram_retention_active_media_idx")
      .using("btree", sql.raw("workspace_id"), sql.raw("media_id"))
      .where(sql.raw("(released_at IS NULL)")),
    index("creative_instagram_retention_approval_idx").using(
      "btree",
      sql.raw("workspace_id"),
      sql.raw("derived_approval_id"),
    ),
    index("creative_instagram_retention_technical_idx").using(
      "btree",
      sql.raw("workspace_id"),
      sql.raw("technical_receipt_id"),
    ),
    index("creative_instagram_retention_variant_idx").using(
      "btree",
      sql.raw("workspace_id"),
      sql.raw("creative_version_id"),
    ),
  ],
);
