// Native-derived declarations for the registered Instagram V3 protocol. Deferred semantics remain explicit in the per-object ledger.
import { sql as paritySql } from "drizzle-orm";
import {
  bigint,
  boolean,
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
} from "drizzle-orm/pg-core";
import {
  creativeInstagramCopyApprovals,
  creativeInstagramTechnicalReceipts,
} from "@/modules/creative/infrastructure/instagram-schema";
import { creativeVariants } from "@/modules/creative/infrastructure/schema";
import {
  identityAuditEvents,
  identityWorkspaces,
} from "@/modules/identity/infrastructure/schema";
import {
  planningBriefs,
  planningCampaigns,
} from "@/modules/planning/infrastructure/schema";
import {
  publishingAccounts,
  publishingCredentialVault,
  publishingPilotPostOperations,
  publishingPilotPostPhases,
  publishingPlacements,
} from "@/modules/publishing/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";

export const publishingInstagramDeploymentPins = pgTable(
  "publishing_instagram_deployment_pins",
  {
    product: text("product").notNull(),
    appId: text("app_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .default(paritySql.raw("clock_timestamp()"))
      .notNull(),
    createdTransactionId: bigint("created_transaction_id", { mode: "bigint" })
      .default(paritySql.raw("txid_current()"))
      .notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "publishing_instagram_deployment_pins_bounds_ck",
      paritySql.raw(
        "(product = 'instagram_facebook_login_page_linked'::text AND app_id ~ '^[1-9][0-9]{0,63}$'::text) IS TRUE",
      ),
    ),
    parityPrimaryKey({
      name: "publishing_instagram_deployment_pins_pk",
      columns: [t.product],
    }),
  ],
);

export const publishingInstagramHashtagAttempts = pgTable(
  "publishing_instagram_hashtag_attempts",
  {
    id: uuid("id").notNull(),
    bucketId: uuid("bucket_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    originKind: text("origin_kind").notNull(),
    reviewRequestId: uuid("review_request_id"),
    operationId: uuid("operation_id"),
    phaseId: uuid("phase_id"),
    jobFence: bigint("job_fence", { mode: "bigint" }),
    approvedHashtag: text("approved_hashtag").notNull(),
    unresolvedQueryHash: text("unresolved_query_hash").notNull(),
    knownHashtagId: text("known_hashtag_id"),
    requestDigest: text("request_digest").notNull(),
    credentialFingerprint: text("credential_fingerprint").notNull(),
    useManifestHash: text("use_manifest_hash").notNull(),
    preparedAt: timestamp("prepared_at", { withTimezone: true }).notNull(),
    originalDeadlineAt: timestamp("original_deadline_at", {
      withTimezone: true,
    }).notNull(),
    countUntil: timestamp("count_until", { withTimezone: true }).notNull(),
    createdTransactionId: bigint("created_transaction_id", { mode: "bigint" })
      .default(paritySql.raw("txid_current()"))
      .notNull(),
    auditId: uuid("audit_id").notNull(),
    intentHash: text("intent_hash").notNull(),
    windowId: uuid("window_id").notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "publishing_instagram_hashtag_attempts_audit_id_fk",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "publishing_instagram_hashtag_attempts_bounds_ck",
      paritySql.raw(
        "((job_fence IS NULL OR job_fence > 0) AND approved_hashtag ~ '^#[A-Za-z0-9_]{1,100}$'::text AND unresolved_query_hash ~ '^[a-f0-9]{64}$'::text AND (known_hashtag_id IS NULL OR known_hashtag_id ~ '^[1-9][0-9]{0,63}$'::text) AND request_digest ~ '^[a-f0-9]{64}$'::text AND credential_fingerprint ~ '^[a-f0-9]{64}$'::text AND use_manifest_hash ~ '^[a-f0-9]{64}$'::text AND intent_hash ~ '^[a-f0-9]{64}$'::text AND (origin_kind = 'review'::text AND review_request_id IS NOT NULL AND operation_id IS NULL AND phase_id IS NULL AND job_fence IS NULL OR origin_kind = 'phase'::text AND review_request_id IS NULL AND operation_id IS NOT NULL AND phase_id IS NOT NULL AND job_fence IS NOT NULL) AND original_deadline_at > prepared_at AND original_deadline_at <= (prepared_at + '00:00:25'::interval) AND count_until > prepared_at AND count_until <= (original_deadline_at + '168:00:00'::interval) AND unresolved_query_hash = encode(digest(convert_to(approved_hashtag, 'UTF8'::name), 'sha256'::text), 'hex'::text)) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "publishing_instagram_hashtag_attempts_bucket_fk",
      columns: [t.bucketId],
      foreignColumns: [publishingInstagramHashtagBuckets.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_instagram_hashtag_attempts_bucket_id_uq").on(
      t.bucketId,
      t.id,
    ),
    parityForeignKey({
      name: "publishing_instagram_hashtag_attempts_operation_id_fk",
      columns: [t.workspaceId, t.operationId],
      foreignColumns: [
        publishingPilotPostOperations.workspaceId,
        publishingPilotPostOperations.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_hashtag_attempts_phase_id_fk",
      columns: [t.workspaceId, t.phaseId],
      foreignColumns: [
        publishingPilotPostPhases.workspaceId,
        publishingPilotPostPhases.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "publishing_instagram_hashtag_attempts_pk",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "publishing_instagram_hashtag_attempts_review_request_id_fk",
      columns: [t.workspaceId, t.reviewRequestId],
      foreignColumns: [
        publishingInstagramReviewRequests.workspaceId,
        publishingInstagramReviewRequests.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_instagram_hashtag_attempts_tenant_uq").on(
      t.workspaceId,
      t.id,
    ),
    parityForeignKey({
      name: "publishing_instagram_hashtag_attempts_window_fk",
      columns: [t.bucketId, t.windowId],
      foreignColumns: [
        publishingInstagramHashtagWindows.bucketId,
        publishingInstagramHashtagWindows.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_hashtag_attempts_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityIndex("publishing_instagram_attempt_active_idx").using(
      "btree",
      paritySql.raw("bucket_id"),
      paritySql.raw("count_until"),
      paritySql.raw("unresolved_query_hash"),
    ),
    parityIndex("publishing_instagram_attempt_known_idx")
      .using(
        "btree",
        paritySql.raw("bucket_id"),
        paritySql.raw("known_hashtag_id"),
        paritySql.raw("count_until"),
      )
      .where(paritySql.raw("known_hashtag_id IS NOT NULL")),
    parityUniqueIndex("publishing_instagram_attempt_phase_uq")
      .using("btree", paritySql.raw("workspace_id"), paritySql.raw("phase_id"))
      .where(paritySql.raw("origin_kind = 'phase'::text")),
    parityUniqueIndex("publishing_instagram_attempt_review_uq")
      .using("btree", paritySql.raw("review_request_id"))
      .where(paritySql.raw("origin_kind = 'review'::text")),
  ],
);

export const publishingInstagramHashtagBuckets = pgTable(
  "publishing_instagram_hashtag_buckets",
  {
    id: uuid("id").notNull(),
    product: text("product").notNull(),
    appId: text("app_id").notNull(),
    professionalSubject: text("professional_subject").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .default(paritySql.raw("clock_timestamp()"))
      .notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(paritySql.raw("0"))
      .notNull(),
    lastMutationTransactionId: bigint("last_mutation_transaction_id", {
      mode: "bigint",
    }),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "publishing_instagram_hashtag_buckets_bounds_ck",
      paritySql.raw(
        "(product = 'instagram_facebook_login_page_linked'::text AND app_id ~ '^[1-9][0-9]{0,63}$'::text AND professional_subject ~ '^[1-9][0-9]{0,63}$'::text AND version >= 0 AND version <= '9000000000000000'::bigint AND (version = 0 AND last_mutation_transaction_id IS NULL OR version > 0 AND last_mutation_transaction_id IS NOT NULL)) IS TRUE",
      ),
    ),
    parityUnique("publishing_instagram_hashtag_buckets_identity_uq").on(
      t.product,
      t.professionalSubject,
    ),
    parityPrimaryKey({
      name: "publishing_instagram_hashtag_buckets_pk",
      columns: [t.id],
    }),
  ],
);

export const publishingInstagramHashtagResolutions = pgTable(
  "publishing_instagram_hashtag_resolutions",
  {
    id: uuid("id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    attemptId: uuid("attempt_id").notNull(),
    protocol: text("protocol").notNull(),
    approvedHashtag: text("approved_hashtag").notNull(),
    hashtagId: text("hashtag_id").notNull(),
    appId: text("app_id").notNull(),
    professionalSubject: text("professional_subject").notNull(),
    graphVersion: text("graph_version").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    auditId: uuid("audit_id").notNull(),
    createdTransactionId: bigint("created_transaction_id", { mode: "bigint" })
      .default(paritySql.raw("txid_current()"))
      .notNull(),
    resultHash: text("result_hash").notNull(),
    bucketId: uuid("bucket_id").notNull(),
    canonicalWindowId: uuid("canonical_window_id").notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "publishing_instagram_hashtag_resolutions_attempt_id_fk",
      columns: [t.workspaceId, t.attemptId],
      foreignColumns: [
        publishingInstagramHashtagAttempts.workspaceId,
        publishingInstagramHashtagAttempts.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_hashtag_resolutions_audit_id_fk",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "publishing_instagram_hashtag_resolutions_bounds_ck",
      paritySql.raw(
        "(approved_hashtag ~ '^#[A-Za-z0-9_]{1,100}$'::text AND hashtag_id ~ '^[1-9][0-9]{0,63}$'::text AND app_id ~ '^[1-9][0-9]{0,63}$'::text AND professional_subject ~ '^[1-9][0-9]{0,63}$'::text AND graph_version = 'v27.0'::text AND result_hash ~ '^[a-f0-9]{64}$'::text AND protocol = 'instagram_hashtag_resolution_v1'::text) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "publishing_instagram_hashtag_resolutions_bucket_fk",
      columns: [t.bucketId],
      foreignColumns: [publishingInstagramHashtagBuckets.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_hashtag_resolutions_canonical_window_fk",
      columns: [t.bucketId, t.canonicalWindowId],
      foreignColumns: [
        publishingInstagramHashtagWindows.bucketId,
        publishingInstagramHashtagWindows.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_instagram_hashtag_resolutions_identity_uq").on(
      t.workspaceId,
      t.attemptId,
    ),
    parityPrimaryKey({
      name: "publishing_instagram_hashtag_resolutions_pk",
      columns: [t.id],
    }),
    parityUnique("publishing_instagram_hashtag_resolutions_tenant_uq").on(
      t.workspaceId,
      t.id,
    ),
    parityForeignKey({
      name: "publishing_instagram_hashtag_resolutions_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityIndex("publishing_instagram_resolution_subject_idx").using(
      "btree",
      paritySql.raw("app_id"),
      paritySql.raw("professional_subject"),
      paritySql.raw("approved_hashtag"),
      paritySql.raw("hashtag_id"),
      paritySql.raw("observed_at"),
    ),
    parityIndex("publishing_instagram_resolution_window_idx").using(
      "btree",
      paritySql.raw("bucket_id"),
      paritySql.raw("canonical_window_id"),
    ),
  ],
);

export const publishingInstagramHashtagWindows = pgTable(
  "publishing_instagram_hashtag_windows",
  {
    id: uuid("id").notNull(),
    bucketId: uuid("bucket_id").notNull(),
    keyKind: text("key_kind").notNull(),
    keyValue: text("key_value").notNull(),
    generation: bigint("generation", { mode: "bigint" }).notNull(),
    firstAttemptId: uuid("first_attempt_id").notNull(),
    anchorDeadlineAt: timestamp("anchor_deadline_at", {
      withTimezone: true,
    }).notNull(),
    countUntil: timestamp("count_until", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .default(paritySql.raw("clock_timestamp()"))
      .notNull(),
    createdTransactionId: bigint("created_transaction_id", { mode: "bigint" })
      .default(paritySql.raw("txid_current()"))
      .notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "publishing_instagram_hashtag_windows_bounds_ck",
      paritySql.raw(
        "(generation >= 1 AND generation <= '9000000000000000'::bigint AND (key_kind = 'query'::text AND key_value ~ '^[a-f0-9]{64}$'::text OR key_kind = 'id'::text AND key_value ~ '^[1-9][0-9]{0,63}$'::text) AND count_until = (anchor_deadline_at + '168:00:00'::interval)) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "publishing_instagram_hashtag_windows_bucket_fk",
      columns: [t.bucketId],
      foreignColumns: [publishingInstagramHashtagBuckets.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_instagram_hashtag_windows_bucket_id_uq").on(
      t.bucketId,
      t.id,
    ),
    parityForeignKey({
      name: "publishing_instagram_hashtag_windows_first_attempt_fk",
      columns: [t.bucketId, t.firstAttemptId],
      foreignColumns: [
        publishingInstagramHashtagAttempts.bucketId,
        publishingInstagramHashtagAttempts.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_instagram_hashtag_windows_identity_uq").on(
      t.bucketId,
      t.keyKind,
      t.keyValue,
      t.generation,
    ),
    parityPrimaryKey({
      name: "publishing_instagram_hashtag_windows_pk",
      columns: [t.id],
    }),
    parityIndex("publishing_instagram_window_active_idx").using(
      "btree",
      paritySql.raw("bucket_id"),
      paritySql.raw("count_until"),
      paritySql.raw("key_kind"),
      paritySql.raw("key_value"),
    ),
    parityIndex("publishing_instagram_window_first_attempt_idx").using(
      "btree",
      paritySql.raw("first_attempt_id"),
    ),
  ],
);

export const publishingInstagramPublicReceipts = pgTable(
  "publishing_instagram_public_receipts",
  {
    id: uuid("id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    operationId: uuid("operation_id").notNull(),
    phaseId: uuid("phase_id").notNull(),
    jobFence: bigint("job_fence", { mode: "bigint" }).notNull(),
    protocol: text("protocol").notNull(),
    requestDigest: text("request_digest").notNull(),
    reviewReceiptId: uuid("review_receipt_id").notNull(),
    tagAttemptId: uuid("tag_attempt_id").notNull(),
    hashtagResolutionId: uuid("hashtag_resolution_id").notNull(),
    originalContainerId: text("original_container_id").notNull(),
    originalMediaId: text("original_media_id").notNull(),
    originalOwnerId: text("original_owner_id").notNull(),
    appId: text("app_id").notNull(),
    graphVersion: text("graph_version").notNull(),
    hashtagId: text("hashtag_id").notNull(),
    mediaType: text("media_type").notNull(),
    mediaProductType: text("media_product_type").notNull(),
    requiredDisclosures: text("required_disclosures").array().notNull(),
    isAiGenerated: boolean("is_ai_generated").notNull(),
    sourceEdge: text("source_edge").notNull(),
    matchedMediaId: text("matched_media_id").notNull(),
    pageOrdinal: integer("page_ordinal").notNull(),
    identityFactHash: text("identity_fact_hash").notNull(),
    originalPublicFactHash: text("original_public_fact_hash").notNull(),
    credentialFingerprint: text("credential_fingerprint").notNull(),
    useManifestHash: text("use_manifest_hash").notNull(),
    contractRevision: text("contract_revision").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    auditId: uuid("audit_id").notNull(),
    createdTransactionId: bigint("created_transaction_id", { mode: "bigint" })
      .default(paritySql.raw("txid_current()"))
      .notNull(),
    resultHash: text("result_hash").notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "publishing_instagram_public_receipts_audit_id_fk",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "publishing_instagram_public_receipts_bounds_ck",
      paritySql.raw(
        "(job_fence > 0 AND request_digest ~ '^[a-f0-9]{64}$'::text AND original_container_id ~ '^[1-9][0-9]{0,63}$'::text AND original_media_id ~ '^[1-9][0-9]{0,63}$'::text AND original_owner_id ~ '^[1-9][0-9]{0,63}$'::text AND app_id ~ '^[1-9][0-9]{0,63}$'::text AND graph_version = 'v27.0'::text AND hashtag_id ~ '^[1-9][0-9]{0,63}$'::text AND required_disclosures = ARRAY['synthetic_media'::text] AND matched_media_id ~ '^[1-9][0-9]{0,63}$'::text AND identity_fact_hash ~ '^[a-f0-9]{64}$'::text AND original_public_fact_hash ~ '^[a-f0-9]{64}$'::text AND credential_fingerprint ~ '^[a-f0-9]{64}$'::text AND use_manifest_hash ~ '^[a-f0-9]{64}$'::text AND contract_revision ~ '^[a-f0-9]{64}$'::text AND result_hash ~ '^[a-f0-9]{64}$'::text AND protocol = 'instagram_original_top_media_public_v1'::text AND media_type = 'VIDEO'::text AND media_product_type = 'REELS'::text AND is_ai_generated IS TRUE AND source_edge = 'ig_hashtag.top_media'::text AND matched_media_id = original_media_id AND page_ordinal >= 1 AND page_ordinal <= 3) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "publishing_instagram_public_receipts_hashtag_resolution_id_fk",
      columns: [t.workspaceId, t.hashtagResolutionId],
      foreignColumns: [
        publishingInstagramHashtagResolutions.workspaceId,
        publishingInstagramHashtagResolutions.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_instagram_public_receipts_identity_uq").on(
      t.workspaceId,
      t.phaseId,
    ),
    parityForeignKey({
      name: "publishing_instagram_public_receipts_operation_id_fk",
      columns: [t.workspaceId, t.operationId],
      foreignColumns: [
        publishingPilotPostOperations.workspaceId,
        publishingPilotPostOperations.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_public_receipts_phase_id_fk",
      columns: [t.workspaceId, t.phaseId],
      foreignColumns: [
        publishingPilotPostPhases.workspaceId,
        publishingPilotPostPhases.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "publishing_instagram_public_receipts_pk",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "publishing_instagram_public_receipts_review_receipt_id_fk",
      columns: [t.workspaceId, t.reviewReceiptId],
      foreignColumns: [
        publishingInstagramReviewReceipts.workspaceId,
        publishingInstagramReviewReceipts.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_public_receipts_tag_attempt_id_fk",
      columns: [t.workspaceId, t.tagAttemptId],
      foreignColumns: [
        publishingInstagramHashtagAttempts.workspaceId,
        publishingInstagramHashtagAttempts.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_instagram_public_receipts_tenant_uq").on(
      t.workspaceId,
      t.id,
    ),
    parityForeignKey({
      name: "publishing_instagram_public_receipts_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityIndex("publishing_instagram_public_operation_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("operation_id"),
      paritySql.raw("observed_at"),
      paritySql.raw("id"),
    ),
  ],
);

export const publishingInstagramReviewReceipts = pgTable(
  "publishing_instagram_review_receipts",
  {
    id: uuid("id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    requestId: uuid("request_id").notNull(),
    protocol: text("protocol").notNull(),
    actorUserId: uuid("actor_user_id").notNull(),
    actorSessionHash: text("actor_session_hash").notNull(),
    sessionKeyId: text("session_key_id").notNull(),
    accountId: uuid("account_id").notNull(),
    accountRevision: bigint("account_revision", { mode: "bigint" }).notNull(),
    accountSourceVersion: text("account_source_version").notNull(),
    credentialId: uuid("credential_id").notNull(),
    credentialRevision: bigint("credential_revision", {
      mode: "bigint",
    }).notNull(),
    credentialFingerprint: text("credential_fingerprint").notNull(),
    appId: text("app_id").notNull(),
    graphVersion: text("graph_version").notNull(),
    facebookUserId: text("facebook_user_id").notNull(),
    pageId: text("page_id").notNull(),
    professionalSubject: text("professional_subject").notNull(),
    pageTasks: text("page_tasks").array().notNull(),
    grantedScopes: text("granted_scopes").array().notNull(),
    userExpiresAt: timestamp("user_expires_at", {
      withTimezone: true,
    }).notNull(),
    campaignId: uuid("campaign_id").notNull(),
    campaignVersion: integer("campaign_version").notNull(),
    campaignBriefId: uuid("campaign_brief_id").notNull(),
    materialDigest: text("material_digest").notNull(),
    approvedHashtag: text("approved_hashtag").notNull(),
    hashtagId: text("hashtag_id").notNull(),
    requiredDisclosures: text("required_disclosures").array().notNull(),
    tagAttemptId: uuid("tag_attempt_id").notNull(),
    resolutionId: uuid("resolution_id").notNull(),
    accessProbeHash: text("access_probe_hash").notNull(),
    useManifestHash: text("use_manifest_hash").notNull(),
    contractRevision: text("contract_revision").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    auditId: uuid("audit_id").notNull(),
    createdTransactionId: bigint("created_transaction_id", { mode: "bigint" })
      .default(paritySql.raw("txid_current()"))
      .notNull(),
    resultHash: text("result_hash").notNull(),
    technicalReceiptId: uuid("technical_receipt_id").notNull(),
    technicalDigest: text("technical_digest").notNull(),
    derivedApprovalId: uuid("derived_approval_id").notNull(),
    quotaUsage: bigint("quota_usage", { mode: "bigint" }).notNull(),
    quotaTotal: bigint("quota_total", { mode: "bigint" }).notNull(),
    quotaDuration: integer("quota_duration").notNull(),
    quotaObservedAt: timestamp("quota_observed_at", {
      withTimezone: true,
    }).notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "publishing_instagram_review_receipts_account_id_fk",
      columns: [t.workspaceId, t.accountId],
      foreignColumns: [publishingAccounts.workspaceId, publishingAccounts.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_review_receipts_actor_user_id_fk",
      columns: [t.actorUserId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_review_receipts_audit_id_fk",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "publishing_instagram_review_receipts_bounds_ck",
      paritySql.raw(
        "(actor_session_hash ~ '^[a-f0-9]{64}$'::text AND session_key_id ~ '^[A-Za-z0-9._-]{1,64}$'::text AND account_revision >= 1 AND account_revision <= '9000000000000000'::bigint AND octet_length(account_source_version) >= 1 AND octet_length(account_source_version) <= 120 AND credential_revision >= 1 AND credential_revision <= '9000000000000000'::bigint AND credential_fingerprint ~ '^[a-f0-9]{64}$'::text AND app_id ~ '^[1-9][0-9]{0,63}$'::text AND graph_version = 'v27.0'::text AND facebook_user_id ~ '^[1-9][0-9]{0,63}$'::text AND page_id ~ '^[1-9][0-9]{0,63}$'::text AND professional_subject ~ '^[1-9][0-9]{0,63}$'::text AND campaign_version > 0 AND material_digest ~ '^[a-f0-9]{64}$'::text AND approved_hashtag ~ '^#[A-Za-z0-9_]{1,100}$'::text AND hashtag_id ~ '^[1-9][0-9]{0,63}$'::text AND required_disclosures = ARRAY['synthetic_media'::text] AND access_probe_hash ~ '^[a-f0-9]{64}$'::text AND use_manifest_hash ~ '^[a-f0-9]{64}$'::text AND contract_revision ~ '^[a-f0-9]{64}$'::text AND result_hash ~ '^[a-f0-9]{64}$'::text AND technical_digest ~ '^[a-f0-9]{64}$'::text AND quota_total >= 1 AND quota_total <= '9000000000000000'::bigint AND protocol = 'instagram_reels_review_v1'::text AND expires_at = (observed_at + '00:05:00'::interval) AND user_expires_at > observed_at AND quota_usage >= 0 AND quota_usage <= '9000000000000000'::bigint AND quota_usage < quota_total AND quota_duration = 86400 AND quota_observed_at <= observed_at AND publishing_instagram_string_set(page_tasks, 64, 64) AND page_tasks && ARRAY['MANAGE'::text, 'CREATE_CONTENT'::text] AND publishing_instagram_string_set(granted_scopes, 64, 256) AND granted_scopes @> ARRAY['instagram_basic'::text, 'instagram_content_publish'::text, 'pages_show_list'::text, 'pages_read_engagement'::text] AND granted_scopes && ARRAY['ads_read'::text, 'ads_management'::text]) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "publishing_instagram_review_receipts_brief_fk",
      columns: [t.campaignBriefId, t.workspaceId, t.campaignId],
      foreignColumns: [
        planningBriefs.id,
        planningBriefs.workspaceId,
        planningBriefs.campaignId,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_review_receipts_campaign_fk",
      columns: [t.campaignId, t.workspaceId],
      foreignColumns: [planningCampaigns.id, planningCampaigns.workspaceId],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_review_receipts_credential_id_fk",
      columns: [t.workspaceId, t.credentialId],
      foreignColumns: [
        publishingCredentialVault.workspaceId,
        publishingCredentialVault.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_review_receipts_derived_approval_id_fk",
      columns: [t.workspaceId, t.derivedApprovalId],
      foreignColumns: [
        creativeInstagramCopyApprovals.workspaceId,
        creativeInstagramCopyApprovals.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_instagram_review_receipts_identity_uq").on(
      t.workspaceId,
      t.requestId,
    ),
    parityPrimaryKey({
      name: "publishing_instagram_review_receipts_pk",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "publishing_instagram_review_receipts_request_id_fk",
      columns: [t.workspaceId, t.requestId],
      foreignColumns: [
        publishingInstagramReviewRequests.workspaceId,
        publishingInstagramReviewRequests.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_review_receipts_resolution_id_fk",
      columns: [t.workspaceId, t.resolutionId],
      foreignColumns: [
        publishingInstagramHashtagResolutions.workspaceId,
        publishingInstagramHashtagResolutions.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_review_receipts_tag_attempt_id_fk",
      columns: [t.workspaceId, t.tagAttemptId],
      foreignColumns: [
        publishingInstagramHashtagAttempts.workspaceId,
        publishingInstagramHashtagAttempts.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_review_receipts_technical_receipt_id_fk",
      columns: [t.workspaceId, t.technicalReceiptId],
      foreignColumns: [
        creativeInstagramTechnicalReceipts.workspaceId,
        creativeInstagramTechnicalReceipts.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_instagram_review_receipts_tenant_uq").on(
      t.workspaceId,
      t.id,
    ),
    parityForeignKey({
      name: "publishing_instagram_review_receipts_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityIndex("publishing_instagram_review_receipt_account_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("account_id"),
      paritySql.raw("observed_at"),
      paritySql.raw("id"),
    ),
  ],
);

export const publishingInstagramReviewRequests = pgTable(
  "publishing_instagram_review_requests",
  {
    id: uuid("id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    requestKey: uuid("request_key").notNull(),
    protocol: text("protocol").notNull(),
    actorUserId: uuid("actor_user_id").notNull(),
    actorSessionHash: text("actor_session_hash").notNull(),
    sessionKeyId: text("session_key_id").notNull(),
    commandDigest: text("command_digest").notNull(),
    schedulingIntentDigest: text("scheduling_intent_digest").notNull(),
    kind: text("kind").notNull(),
    placementId: uuid("placement_id"),
    expectedPlacementRevision: integer("expected_placement_revision"),
    accountId: uuid("account_id").notNull(),
    accountRevision: bigint("account_revision", { mode: "bigint" }).notNull(),
    accountSourceVersion: text("account_source_version").notNull(),
    credentialId: uuid("credential_id").notNull(),
    credentialRevision: bigint("credential_revision", {
      mode: "bigint",
    }).notNull(),
    credentialFingerprint: text("credential_fingerprint").notNull(),
    appId: text("app_id").notNull(),
    graphVersion: text("graph_version").notNull(),
    product: text("product").notNull(),
    facebookUserId: text("facebook_user_id").notNull(),
    pageId: text("page_id").notNull(),
    professionalSubject: text("professional_subject").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    campaignVersion: integer("campaign_version").notNull(),
    campaignBriefId: uuid("campaign_brief_id").notNull(),
    materialDigest: text("material_digest").notNull(),
    approvedHashtag: text("approved_hashtag").notNull(),
    requiredDisclosures: text("required_disclosures").array().notNull(),
    useManifestHash: text("use_manifest_hash").notNull(),
    contractRevision: text("contract_revision").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    deadlineAt: timestamp("deadline_at", { withTimezone: true }).notNull(),
    maxGets: integer("max_gets").notNull(),
    executionState: text("execution_state")
      .default(paritySql.raw("'prepared'::text"))
      .notNull(),
    dispatchGeneration: integer("dispatch_generation").notNull(),
    createdTransactionId: bigint("created_transaction_id", { mode: "bigint" })
      .default(paritySql.raw("txid_current()"))
      .notNull(),
    auditId: uuid("audit_id").notNull(),
    requestHash: text("request_hash").notNull(),
    operatorUseManifest: jsonb("operator_use_manifest").notNull(),
    materialCanonical: text("material_canonical").notNull(),
    mediaId: uuid("media_id").notNull(),
    mediaVersion: integer("media_version").notNull(),
    mediaObjectVersionDigest: text("media_object_version_digest").notNull(),
    mediaChecksumSha256: text("media_checksum_sha256").notNull(),
    mediaBytes: bigint("media_bytes", { mode: "bigint" }).notNull(),
    technicalReceiptId: uuid("technical_receipt_id").notNull(),
    technicalDigest: text("technical_digest").notNull(),
    derivedApprovalId: uuid("derived_approval_id").notNull(),
    creativeVersionId: uuid("creative_version_id").notNull(),
    sourceRevision: integer("source_revision").notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "publishing_instagram_review_requests_account_id_fk",
      columns: [t.workspaceId, t.accountId],
      foreignColumns: [publishingAccounts.workspaceId, publishingAccounts.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_review_requests_actor_user_id_fk",
      columns: [t.actorUserId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_review_requests_audit_id_fk",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "publishing_instagram_review_requests_bounds_ck",
      paritySql.raw(
        "(actor_session_hash ~ '^[a-f0-9]{64}$'::text AND session_key_id ~ '^[A-Za-z0-9._-]{1,64}$'::text AND command_digest ~ '^[a-f0-9]{64}$'::text AND scheduling_intent_digest ~ '^[a-f0-9]{64}$'::text AND (expected_placement_revision IS NULL OR expected_placement_revision > 0) AND account_revision >= 1 AND account_revision <= '9000000000000000'::bigint AND account_source_version ~ '^[a-f0-9]{64}$'::text AND octet_length(account_source_version) >= 1 AND octet_length(account_source_version) <= 120 AND credential_revision >= 1 AND credential_revision <= '9000000000000000'::bigint AND credential_fingerprint ~ '^[a-f0-9]{64}$'::text AND app_id ~ '^[1-9][0-9]{0,63}$'::text AND graph_version = 'v27.0'::text AND product = 'instagram_facebook_login_page_linked'::text AND facebook_user_id ~ '^[1-9][0-9]{0,63}$'::text AND page_id ~ '^[1-9][0-9]{0,63}$'::text AND professional_subject ~ '^[1-9][0-9]{0,63}$'::text AND campaign_version > 0 AND material_digest ~ '^[a-f0-9]{64}$'::text AND approved_hashtag ~ '^#[A-Za-z0-9_]{1,100}$'::text AND required_disclosures = ARRAY['synthetic_media'::text] AND use_manifest_hash ~ '^[a-f0-9]{64}$'::text AND contract_revision ~ '^[a-f0-9]{64}$'::text AND request_hash ~ '^[a-f0-9]{64}$'::text AND media_version > 0 AND media_object_version_digest ~ '^[a-f0-9]{64}$'::text AND media_checksum_sha256 ~ '^[a-f0-9]{64}$'::text AND media_bytes >= 1 AND media_bytes <= '9000000000000000'::bigint AND technical_digest ~ '^[a-f0-9]{64}$'::text AND source_revision > 0 AND protocol = 'instagram_review_request_v1'::text AND (kind = 'create'::text AND placement_id IS NULL AND expected_placement_revision IS NULL OR kind = 'reschedule'::text AND placement_id IS NOT NULL AND expected_placement_revision IS NOT NULL) AND deadline_at > started_at AND deadline_at <= (started_at + '00:00:10'::interval) AND max_gets = 7 AND dispatch_generation = 1 AND (execution_state = ANY (ARRAY['prepared'::text, 'complete'::text, 'abandoned'::text])) AND octet_length(operator_use_manifest::text) <= 8192 AND octet_length(material_canonical) >= 2 AND octet_length(material_canonical) <= 32768 AND material_digest = encode(digest(convert_to(material_canonical, 'UTF8'::name), 'sha256'::text), 'hex'::text)) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "publishing_instagram_review_requests_brief_fk",
      columns: [t.campaignBriefId, t.workspaceId, t.campaignId],
      foreignColumns: [
        planningBriefs.id,
        planningBriefs.workspaceId,
        planningBriefs.campaignId,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_review_requests_campaign_fk",
      columns: [t.campaignId, t.workspaceId],
      foreignColumns: [planningCampaigns.id, planningCampaigns.workspaceId],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_review_requests_creative_version_id_fk",
      columns: [t.workspaceId, t.creativeVersionId],
      foreignColumns: [creativeVariants.workspaceId, creativeVariants.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_review_requests_credential_id_fk",
      columns: [t.workspaceId, t.credentialId],
      foreignColumns: [
        publishingCredentialVault.workspaceId,
        publishingCredentialVault.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_review_requests_derived_approval_id_fk",
      columns: [t.workspaceId, t.derivedApprovalId],
      foreignColumns: [
        creativeInstagramCopyApprovals.workspaceId,
        creativeInstagramCopyApprovals.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_instagram_review_requests_identity_uq").on(
      t.workspaceId,
      t.requestKey,
    ),
    parityPrimaryKey({
      name: "publishing_instagram_review_requests_pk",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "publishing_instagram_review_requests_placement_fk",
      columns: [t.workspaceId, t.placementId],
      foreignColumns: [
        publishingPlacements.workspaceId,
        publishingPlacements.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_instagram_review_requests_technical_receipt_id_fk",
      columns: [t.workspaceId, t.technicalReceiptId],
      foreignColumns: [
        creativeInstagramTechnicalReceipts.workspaceId,
        creativeInstagramTechnicalReceipts.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_instagram_review_requests_tenant_uq").on(
      t.workspaceId,
      t.id,
    ),
    parityForeignKey({
      name: "publishing_instagram_review_requests_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityIndex("publishing_instagram_review_request_account_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("account_id"),
      paritySql.raw("started_at"),
      paritySql.raw("id"),
    ),
    parityIndex("publishing_instagram_review_request_deadline_idx").using(
      "btree",
      paritySql.raw("deadline_at"),
      paritySql.raw("id"),
    ),
  ],
);
