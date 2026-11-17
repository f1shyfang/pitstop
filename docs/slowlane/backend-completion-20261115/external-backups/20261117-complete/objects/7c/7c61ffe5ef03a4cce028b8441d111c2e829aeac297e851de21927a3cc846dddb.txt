import { sql as paritySql, sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  customType,
  date,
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
import { identityWorkspaces } from "@/modules/identity/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";

const binary = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

export const publishingCredentialVault = pgTable(
  "publishing_credential_vault",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    provider: text("provider").notNull(),
    purpose: text("purpose").notNull(),
    subjectRef: text("subject_ref").notNull(),
    keyId: text("key_id").notNull(),
    payloadVersion: integer("payload_version").notNull().default(1),
    sealedPayload: binary("sealed_payload").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revision: integer("revision").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "publishing_credential_vault_key_id_check",
      paritySql.raw(
        "length(key_id) >= 1 AND length(key_id) <= 64 AND key_id !~ '[^A-Za-z0-9._-]'::text",
      ),
    ),
    parityCheck(
      "publishing_credential_vault_payload_version_check",
      paritySql.raw("payload_version = 1"),
    ),
    parityPrimaryKey({
      name: "publishing_credential_vault_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "publishing_credential_vault_provider_check",
      paritySql.raw(
        "length(provider) >= 1 AND length(provider) <= 64 AND provider !~ '[^A-Za-z0-9._-]'::text",
      ),
    ),
    parityCheck(
      "publishing_credential_vault_purpose_check",
      paritySql.raw(
        "purpose = ANY (ARRAY['publishing'::text, 'advertising'::text, 'performance'::text])",
      ),
    ),
    parityCheck(
      "publishing_credential_vault_revision_check",
      paritySql.raw("revision > 0"),
    ),
    parityCheck(
      "publishing_credential_vault_sealed_payload_check",
      paritySql.raw(
        "octet_length(sealed_payload) >= 29 AND octet_length(sealed_payload) <= 65536",
      ),
    ),
    parityCheck(
      "publishing_credential_vault_subject_ref_check",
      paritySql.raw(
        "length(subject_ref) >= 1 AND length(subject_ref) <= 256 AND subject_ref !~ '[^A-Za-z0-9._:-]'::text",
      ),
    ),
    parityForeignKey({
      name: "publishing_credential_vault_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityUnique("publishing_credential_vault_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityIndex("publishing_credential_vault_binding_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("provider"),
      paritySql.raw("purpose"),
      paritySql.raw("subject_ref"),
      paritySql.raw("revoked_at"),
    ),
  ],
);

export const publishingAccounts = pgTable(
  "publishing_accounts",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    provider: text("provider").notNull(),
    providerSubject: text("provider_subject").notNull(),
    displayName: text("display_name").notNull(),
    handle: text("handle"),
    status: text("status").notNull().default("connected"),
    grantedScopes: text("granted_scopes").array().notNull().default([]),
    modeCapabilities: jsonb("mode_capabilities").notNull().default({}),
    credentialId: uuid("credential_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "publishing_accounts_credential_fk",
      columns: [t.workspaceId, t.credentialId],
      foreignColumns: [
        publishingCredentialVault.workspaceId,
        publishingCredentialVault.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "publishing_accounts_mode_capabilities_check",
      paritySql.raw("jsonb_typeof(mode_capabilities) = 'object'::text"),
    ),
    parityPrimaryKey({ name: "publishing_accounts_pkey", columns: [t.id] }),
    parityCheck(
      "publishing_accounts_provider_check",
      paritySql.raw(
        "provider = ANY (ARRAY['tiktok'::text, 'instagram'::text, 'youtube'::text, 'linkedin'::text])",
      ),
    ),
    parityCheck(
      "publishing_accounts_status_check",
      paritySql.raw(
        "status = ANY (ARRAY['connected'::text, 'reconnect_required'::text, 'disabled'::text])",
      ),
    ),
    parityForeignKey({
      name: "publishing_accounts_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityUnique("publishing_accounts_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityUnique(
      "publishing_accounts_workspace_id_provider_provider_subject_key",
    ).on(t.workspaceId, t.provider, t.providerSubject),
    parityIndex("publishing_accounts_workspace_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("provider"),
      paritySql.raw("status"),
    ),
  ],
);

export const publishingPlacements = pgTable(
  "publishing_placements",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    requestKey: uuid("request_key").notNull(),
    requestDigest: text("request_digest").notNull(),
    draftPayload: jsonb("draft_payload").notNull().default({}),
    state: text("state").notNull().default("draft"),
    currentRevision: integer("current_revision").notNull().default(1),
    approvedDigest: text("approved_digest"),
    automationRequested: boolean("automation_requested")
      .notNull()
      .default(false),
    reason: text("reason"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "publishing_placements_created_by_fkey",
      columns: [t.createdBy],
      foreignColumns: [users.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "publishing_placements_current_revision_check",
      paritySql.raw("current_revision > 0"),
    ),
    parityCheck(
      "publishing_placements_draft_payload_check",
      paritySql.raw("jsonb_typeof(draft_payload) = 'object'::text"),
    ),
    parityPrimaryKey({ name: "publishing_placements_pkey", columns: [t.id] }),
    parityCheck(
      "publishing_placements_state_check",
      paritySql.raw(
        "state = ANY (ARRAY['draft'::text, 'scheduled'::text, 'dispatching'::text, 'processing'::text, 'awaiting_user_action'::text, 'published'::text, 'blocked'::text, 'failed'::text, 'outcome_unknown'::text, 'cancelled'::text])",
      ),
    ),
    parityForeignKey({
      name: "publishing_placements_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityUnique("publishing_placements_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityUnique("publishing_placements_workspace_id_request_key_key").on(
      t.workspaceId,
      t.requestKey,
    ),
  ],
);

export const publishingPlacementSnapshots = pgTable(
  "publishing_placement_snapshots",
  {
    workspaceId: uuid("workspace_id").notNull(),
    placementId: uuid("placement_id").notNull(),
    revision: integer("revision").notNull(),
    creativeVersionId: uuid("creative_version_id").notNull(),
    mediaId: uuid("media_id").notNull(),
    mediaSha256: text("media_sha256").notNull(),
    mediaBytes: bigint("media_bytes", { mode: "number" }).notNull(),
    mediaContentType: text("media_content_type").notNull(),
    accountId: uuid("account_id").notNull(),
    mode: text("mode").notNull(),
    caption: text("caption").notNull(),
    audience: text("audience").notNull(),
    disclosures: jsonb("disclosures").notNull().default([]),
    disclosurePolicyRevision: integer("disclosure_policy_revision").notNull(),
    sourceRevision: integer("source_revision").notNull(),
    providerOptions: jsonb("provider_options").notNull().default({}),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
    timeZone: text("time_zone").notNull(),
    chosenOffset: text("chosen_offset").notNull(),
    snapshotDigest: text("snapshot_digest").notNull(),
    assetVersion: text("asset_version"),
    immutableObjectVersion: text("immutable_object_version"),
    executionApprovalId: uuid("execution_approval_id"),
    provenanceSourceId: uuid("provenance_source_id"),
    provenanceApprovalDigest: text("provenance_approval_digest"),
    accountSourceVersion: text("account_source_version"),
    campaignId: uuid("campaign_id"),
    campaignVersion: integer("campaign_version"),
    campaignBriefId: uuid("campaign_brief_id"),
    reviewExpiresAt: timestamp("review_expires_at", { withTimezone: true }),
    reviewAuthorUserId: uuid("review_author_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "publishing_placement_snapshots_audience_check",
      paritySql.raw(
        "audience = ANY (ARRAY['public'::text, 'private'::text, 'unknown'::text, 'inbox_user_choice'::text])",
      ),
    ),
    parityCheck(
      "publishing_placement_snapshots_caption_check",
      paritySql.raw("length(caption) <= 5000"),
    ),
    parityCheck(
      "publishing_placement_snapshots_disclosure_policy_revision_check",
      paritySql.raw("disclosure_policy_revision > 0"),
    ),
    parityCheck(
      "publishing_placement_snapshots_disclosures_check",
      paritySql.raw("jsonb_typeof(disclosures) = 'array'::text"),
    ),
    parityCheck(
      "publishing_placement_snapshots_media_bytes_check",
      paritySql.raw("media_bytes > 0"),
    ),
    parityCheck(
      "publishing_placement_snapshots_media_sha256_check",
      paritySql.raw("media_sha256 ~ '^[0-9a-fA-F]{64}$'::text"),
    ),
    parityCheck(
      "publishing_placement_snapshots_mode_check",
      paritySql.raw(
        "mode = ANY (ARRAY['tiktok_direct'::text, 'tiktok_inbox'::text, 'instagram_reels'::text, 'youtube_shorts'::text, 'linkedin_video'::text])",
      ),
    ),
    parityPrimaryKey({
      name: "publishing_placement_snapshots_pkey",
      columns: [t.workspaceId, t.placementId, t.revision],
    }),
    parityCheck(
      "publishing_placement_snapshots_provider_options_check",
      paritySql.raw("jsonb_typeof(provider_options) = 'object'::text"),
    ),
    parityForeignKey({
      name: "publishing_placement_snapshots_review_author_user_id_users_id_f",
      columns: [t.reviewAuthorUserId],
      foreignColumns: [users.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "publishing_placement_snapshots_source_revision_check",
      paritySql.raw("source_revision > 0"),
    ),
    parityForeignKey({
      name: "publishing_placement_snapshots_workspace_id_account_id_fkey",
      columns: [t.workspaceId, t.accountId],
      foreignColumns: [publishingAccounts.workspaceId, publishingAccounts.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_placement_snapshots_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_placement_snapshots_workspace_id_placement_id_fkey",
      columns: [t.workspaceId, t.placementId],
      foreignColumns: [
        publishingPlacements.workspaceId,
        publishingPlacements.id,
      ],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
  ],
);

export const publishingReviews = pgTable(
  "publishing_reviews",
  {
    workspaceId: uuid("workspace_id").notNull(),
    placementId: uuid("placement_id").notNull(),
    revision: integer("revision").notNull(),
    reviewerId: uuid("reviewer_id").notNull(),
    approvedDigest: text("approved_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "publishing_reviews_pkey",
      columns: [t.workspaceId, t.placementId, t.revision],
    }),
    parityForeignKey({
      name: "publishing_reviews_reviewer_id_fkey",
      columns: [t.reviewerId],
      foreignColumns: [users.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_reviews_workspace_id_placement_id_revision_fkey",
      columns: [t.workspaceId, t.placementId, t.revision],
      foreignColumns: [
        publishingPlacementSnapshots.workspaceId,
        publishingPlacementSnapshots.placementId,
        publishingPlacementSnapshots.revision,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
  ],
);

export const publishingOAuthFlows = pgTable(
  "publishing_connections_oauth",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    actorUserId: uuid("actor_user_id").notNull(),
    provider: text("provider").notNull(),
    stateHash: text("state_hash").notNull(),
    status: text("status").notNull(),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    candidateMetadata: jsonb("candidate_metadata"),
    reservationKey: uuid("reservation_key").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "publishing_connections_oauth_actor_user_id_fkey",
      columns: [t.actorUserId],
      foreignColumns: [users.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "publishing_connections_oauth_pkey",
      columns: [t.id],
    }),
    parityUnique("publishing_connections_oauth_state_hash_key").on(t.stateHash),
    parityCheck(
      "publishing_connections_oauth_status_check",
      paritySql.raw(
        "status = ANY (ARRAY['pending'::text, 'exchanging'::text, 'exchange_unknown'::text, 'selecting'::text, 'complete'::text, 'abandoned'::text, 'attention'::text])",
      ),
    ),
    parityForeignKey({
      name: "publishing_connections_oauth_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
  ],
);

export const publishingJobs = pgTable(
  "publishing_jobs",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    placementId: uuid("placement_id").notNull(),
    initiatorUserId: uuid("initiator_user_id").notNull(),
    jobKind: text("job_kind").notNull().default("publish"),
    status: text("status").notNull().default("ready"),
    reason: text("reason"),
    notBefore: timestamp("not_before", { withTimezone: true }).notNull(),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    fence: bigint("fence", { mode: "number" }).notNull().default(0),
    effectStartedAt: timestamp("effect_started_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    placementRevision: integer("placement_revision"),
    snapshotDigest: text("snapshot_digest"),
    executionDeadline: timestamp("execution_deadline", { withTimezone: true }),
    requiredRole: text("required_role"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "publishing_jobs_initiator_user_id_fkey",
      columns: [t.initiatorUserId],
      foreignColumns: [users.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "publishing_jobs_job_kind_check",
      paritySql.raw(
        "job_kind = ANY (ARRAY['publish'::text, 'reconcile'::text, 'settlement'::text, 'oauth_maintenance'::text])",
      ),
    ),
    parityPrimaryKey({ name: "publishing_jobs_pkey", columns: [t.id] }),
    parityCheck(
      "publishing_jobs_status_check",
      paritySql.raw(
        "status = ANY (ARRAY['ready'::text, 'leased'::text, 'waiting'::text, 'complete'::text, 'attention'::text])",
      ),
    ),
    parityForeignKey({
      name: "publishing_jobs_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_jobs_workspace_id_placement_id_fkey",
      columns: [t.workspaceId, t.placementId],
      foreignColumns: [
        publishingPlacements.workspaceId,
        publishingPlacements.id,
      ],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityIndex("publishing_jobs_claim_idx").using(
      "btree",
      paritySql.raw("status"),
      paritySql.raw("not_before"),
    ),
    parityUniqueIndex("publishing_jobs_revision_publish_uq")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("placement_id"),
        paritySql.raw("placement_revision"),
      )
      .where(
        paritySql.raw(
          "job_kind = 'publish'::text AND placement_revision IS NOT NULL",
        ),
      ),
  ],
);

export const publishingFeedEvents = pgTable(
  "publishing_feed_events",
  {
    workspaceId: uuid("workspace_id").notNull(),
    sequence: bigint("sequence", { mode: "bigint" }).notNull(),
    placementId: uuid("placement_id").notNull(),
    observationId: uuid("observation_id"),
    state: text("state").notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "publishing_feed_events_pkey",
      columns: [t.workspaceId, t.sequence],
    }),
    parityForeignKey({
      name: "publishing_feed_events_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_feed_events_workspace_id_placement_id_fkey",
      columns: [t.workspaceId, t.placementId],
      foreignColumns: [
        publishingPlacements.workspaceId,
        publishingPlacements.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
  ],
);

export const publishingAttempts = pgTable(
  "publishing_attempts",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    placementId: uuid("placement_id").notNull(),
    operationKey: uuid("operation_key").notNull(),
    phase: text("phase").notNull(),
    status: text("status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({ name: "publishing_attempts_pkey", columns: [t.id] }),
    parityCheck(
      "publishing_attempts_status_check",
      paritySql.raw(
        "status = ANY (ARRAY['started'::text, 'acknowledged'::text, 'unknown'::text, 'failed'::text, 'complete'::text])",
      ),
    ),
    parityForeignKey({
      name: "publishing_attempts_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityUnique("publishing_attempts_workspace_id_operation_key_phase_key").on(
      t.workspaceId,
      t.operationKey,
      t.phase,
    ),
    parityForeignKey({
      name: "publishing_attempts_workspace_id_placement_id_fkey",
      columns: [t.workspaceId, t.placementId],
      foreignColumns: [
        publishingPlacements.workspaceId,
        publishingPlacements.id,
      ],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
  ],
);

export const publishingOperationHeaders = pgTable(
  "publishing_operation_headers",
  {
    workspaceId: uuid("workspace_id").notNull(),
    operationKey: uuid("operation_key").notNull(),
    placementId: uuid("placement_id").notNull(),
    bindingDigest: text("binding_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "publishing_operation_headers_pkey",
      columns: [t.workspaceId, t.operationKey],
    }),
    parityForeignKey({
      name: "publishing_operation_headers_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_operation_headers_workspace_id_placement_id_fkey",
      columns: [t.workspaceId, t.placementId],
      foreignColumns: [
        publishingPlacements.workspaceId,
        publishingPlacements.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
  ],
);

export const publishingOperationObservations = pgTable(
  "publishing_operation_observations",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    operationKey: uuid("operation_key").notNull(),
    observationDigest: text("observation_digest").notNull(),
    visibility: text("visibility").notNull(),
    externalId: text("external_id"),
    providerObservedAt: timestamp("provider_observed_at", {
      withTimezone: true,
    }),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityUnique(
      "publishing_operation_observat_workspace_id_operation_key_id_key",
    ).on(t.workspaceId, t.operationKey, t.id),
    parityUnique(
      "publishing_operation_observat_workspace_id_operation_key_ob_key",
    ).on(t.workspaceId, t.operationKey, t.observationDigest),
    parityForeignKey({
      name: "publishing_operation_observatio_workspace_id_operation_key_fkey",
      columns: [t.workspaceId, t.operationKey],
      foreignColumns: [
        publishingOperationHeaders.workspaceId,
        publishingOperationHeaders.operationKey,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "publishing_operation_observations_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "publishing_operation_observations_visibility_check",
      paritySql.raw(
        "visibility = ANY (ARRAY['processing'::text, 'inbox'::text, 'public'::text, 'private'::text, 'unknown'::text])",
      ),
    ),
  ],
);

export const publishingOperationCurrent = pgTable(
  "publishing_operation_current",
  {
    workspaceId: uuid("workspace_id").notNull(),
    operationKey: uuid("operation_key").notNull(),
    observationId: uuid("observation_id").notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "publishing_operation_current_pkey",
      columns: [t.workspaceId, t.operationKey],
    }),
    parityForeignKey({
      name: "publishing_operation_current_workspace_id_operation_key_ob_fkey",
      columns: [t.workspaceId, t.operationKey, t.observationId],
      foreignColumns: [
        publishingOperationObservations.workspaceId,
        publishingOperationObservations.operationKey,
        publishingOperationObservations.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
  ],
);

export const publishingEvidenceInbox = pgTable(
  "publishing_evidence_inbox",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    jobId: uuid("job_id").notNull(),
    fence: bigint("fence", { mode: "number" }).notNull(),
    evidenceDigest: text("evidence_digest").notNull(),
    redactedEvidence: jsonb("redacted_evidence").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "publishing_evidence_inbox_job_id_fkey",
      columns: [t.jobId],
      foreignColumns: [publishingJobs.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "publishing_evidence_inbox_pkey",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "publishing_evidence_inbox_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityUnique(
      "publishing_evidence_inbox_workspace_id_job_id_fence_evidenc_key",
    ).on(t.workspaceId, t.jobId, t.fence, t.evidenceDigest),
  ],
);

export const publishingAllowanceDays = pgTable(
  "publishing_allowance_days",
  {
    workspaceId: uuid("workspace_id").notNull(),
    accountId: uuid("account_id").notNull(),
    mode: text("mode").notNull(),
    dayKey: date("day_key").notNull(),
    timeZone: text("time_zone").notNull(),
    reserved: integer("reserved").notNull().default(0),
    unknown: integer("unknown").notNull().default(0),
    consumed: integer("consumed").notNull().default(0),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "publishing_allowance_days_consumed_check",
      paritySql.raw("consumed >= 0"),
    ),
    parityPrimaryKey({
      name: "publishing_allowance_days_pkey",
      columns: [t.workspaceId, t.accountId, t.mode, t.dayKey],
    }),
    parityCheck(
      "publishing_allowance_days_reserved_check",
      paritySql.raw("reserved >= 0"),
    ),
    parityCheck(
      "publishing_allowance_days_unknown_check",
      paritySql.raw("unknown >= 0"),
    ),
    parityForeignKey({
      name: "publishing_allowance_days_workspace_id_account_id_fkey",
      columns: [t.workspaceId, t.accountId],
      foreignColumns: [publishingAccounts.workspaceId, publishingAccounts.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_allowance_days_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
  ],
);

export const publishingAllowanceReservations = pgTable(
  "publishing_allowance_reservations",
  {
    workspaceId: uuid("workspace_id").notNull(),
    placementId: uuid("placement_id").notNull(),
    accountId: uuid("account_id").notNull(),
    mode: text("mode").notNull(),
    dayKey: date("day_key").notNull(),
    state: text("state").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "publishing_allowance_reservation_workspace_id_placement_id_fkey",
      columns: [t.workspaceId, t.placementId],
      foreignColumns: [
        publishingPlacements.workspaceId,
        publishingPlacements.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "publishing_allowance_reservations_pkey",
      columns: [t.workspaceId, t.placementId],
    }),
    parityCheck(
      "publishing_allowance_reservations_state_check",
      paritySql.raw(
        "state = ANY (ARRAY['reserved'::text, 'unknown'::text, 'consumed'::text, 'released'::text])",
      ),
    ),
    parityForeignKey({
      name: "publishing_allowance_reservations_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
  ],
);

export const publishingSettlements = pgTable(
  "publishing_settlements",
  {
    workspaceId: uuid("workspace_id").notNull(),
    placementId: uuid("placement_id").notNull(),
    providerOperationId: text("provider_operation_id").notNull(),
    status: text("status").notNull(),
    revision: integer("revision").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "publishing_settlements_pkey",
      columns: [t.workspaceId, t.placementId],
    }),
    parityCheck(
      "publishing_settlements_status_check",
      paritySql.raw(
        "status = ANY (ARRAY['reserved'::text, 'capture_pending'::text, 'captured'::text, 'release_pending'::text, 'released'::text, 'unknown'::text])",
      ),
    ),
    parityForeignKey({
      name: "publishing_settlements_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_settlements_workspace_id_placement_id_fkey",
      columns: [t.workspaceId, t.placementId],
      foreignColumns: [
        publishingPlacements.workspaceId,
        publishingPlacements.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
  ],
);

export const publishingFeedHeads = pgTable(
  "publishing_feed_heads",
  {
    workspaceId: uuid("workspace_id").notNull().notNull(),
    nextSequence: bigint("next_sequence", { mode: "bigint" })
      .notNull()
      .default(sql`1`),
    oldestSequence: bigint("oldest_sequence", { mode: "bigint" })
      .notNull()
      .default(sql`1`),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "publishing_feed_heads_pkey",
      columns: [t.workspaceId],
    }),
    parityForeignKey({
      name: "publishing_feed_heads_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
  ],
);

export const publishingPlatformRequests = pgTable(
  "publishing_platform_requests",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    requestedBy: uuid("requested_by").notNull(),
    platform: text("platform").notNull(),
    details: text("details").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "publishing_platform_requests_details_check",
      paritySql.raw("length(details) >= 1 AND length(details) <= 1000"),
    ),
    parityPrimaryKey({
      name: "publishing_platform_requests_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "publishing_platform_requests_platform_check",
      paritySql.raw(
        "platform = ANY (ARRAY['tiktok'::text, 'instagram'::text, 'youtube'::text, 'linkedin'::text, 'other'::text])",
      ),
    ),
    parityForeignKey({
      name: "publishing_platform_requests_requested_by_fkey",
      columns: [t.requestedBy],
      foreignColumns: [users.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_platform_requests_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityUnique("publishing_platform_requests_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
  ],
);

export const publishingPolicies = pgTable(
  "publishing_policies",
  {
    workspaceId: uuid("workspace_id").notNull(),
    accountId: uuid("account_id").notNull(),
    mode: text("mode").notNull(),
    automationEnabled: boolean("automation_enabled").notNull().default(false),
    dailyLimit: integer("daily_limit").notNull().default(1),
    timeZone: text("time_zone").notNull().default("UTC"),
    revision: integer("revision").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "publishing_policies_daily_limit_check",
      paritySql.raw("daily_limit >= 1 AND daily_limit <= 10"),
    ),
    parityCheck(
      "publishing_policies_mode_check",
      paritySql.raw(
        "mode = ANY (ARRAY['tiktok_direct'::text, 'tiktok_inbox'::text, 'instagram_reels'::text, 'youtube_shorts'::text, 'linkedin_video'::text])",
      ),
    ),
    parityPrimaryKey({
      name: "publishing_policies_pkey",
      columns: [t.workspaceId, t.accountId, t.mode],
    }),
    parityForeignKey({
      name: "publishing_policies_workspace_id_account_id_fkey",
      columns: [t.workspaceId, t.accountId],
      foreignColumns: [publishingAccounts.workspaceId, publishingAccounts.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_policies_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
  ],
);

export const publishingLabelDefaults = pgTable(
  "publishing_label_defaults",
  {
    workspaceId: uuid("workspace_id").notNull(),
    provider: text("provider").notNull(),
    label: text("label").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "publishing_label_defaults_pkey",
      columns: [t.workspaceId, t.provider, t.label],
    }),
    parityForeignKey({
      name: "publishing_label_defaults_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
  ],
);

export const publishingCommands = pgTable(
  "publishing_commands",
  {
    workspaceId: uuid("workspace_id").notNull(),
    commandKey: uuid("command_key").notNull(),
    commandDigest: text("command_digest").notNull(),
    response: jsonb("response").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "publishing_commands_workspace_id_command_key_pk",
      columns: [t.workspaceId, t.commandKey],
    }),
    parityForeignKey({
      name: "publishing_commands_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
  ],
);

export const publishingReviewRetentions = pgTable(
  "publishing_review_retentions",
  {
    workspaceId: uuid("workspace_id").notNull(),
    placementId: uuid("placement_id").notNull(),
    revision: integer("revision").notNull(),
    mediaId: uuid("media_id").notNull(),
    creativeVersionId: uuid("creative_version_id").notNull(),
    assetVersion: text("asset_version").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "publishing_review_retention_snapshot_fk",
      columns: [t.workspaceId, t.placementId, t.revision],
      foreignColumns: [
        publishingPlacementSnapshots.workspaceId,
        publishingPlacementSnapshots.placementId,
        publishingPlacementSnapshots.revision,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "publishing_review_retentions_pk",
      columns: [t.workspaceId, t.placementId, t.revision],
    }),
    parityIndex("publishing_review_retentions_expiry_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("expires_at"),
    ),
    parityIndex("publishing_review_retentions_media_idx")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("creative_version_id"),
        paritySql.raw("expires_at"),
      )
      .where(paritySql.raw("released_at IS NULL")),
  ],
);
