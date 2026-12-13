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
  varchar,
} from "drizzle-orm/pg-core";
import {
  billingPilotAllocationGenerations,
  billingPilotCapacityEffects,
  billingPilotGrants,
  billingPilotReservations,
} from "@/modules/billing/infrastructure/pilot-schema";
import { creativeDistributionContentRevisions } from "@/modules/creative/infrastructure/schema";
import {
  identityAuditEvents,
  identityWorkspaces,
} from "@/modules/identity/infrastructure/schema";
import {
  publishingInstagramPublicReceipts,
  publishingInstagramReviewReceipts,
} from "@/modules/publishing/infrastructure/instagram-schema";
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
    revision: bigint("revision", { mode: "number" }).notNull().default(1),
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
      "publishing_accounts_revision_check",
      paritySql.raw("revision >= 1 AND revision <= '9000000000000000'::bigint"),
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
    distributionRevisionId: uuid("distribution_revision_id"),
    distributionContentDigest: text("distribution_content_digest"),
    instagramReviewId: uuid("instagram_review_id"),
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
      "publishing_snapshot_dcr_pair_ck",
      paritySql.raw(
        "(distribution_revision_id IS NULL AND distribution_content_digest IS NULL) OR (distribution_revision_id IS NOT NULL AND distribution_content_digest IS NOT NULL AND distribution_content_digest ~ '^[0-9a-f]{64}$' AND mode IN ('youtube_shorts', 'tiktok_direct'))",
      ),
    ),
    parityForeignKey({
      name: "publishing_snapshot_dcr_fk",
      columns: [t.workspaceId, t.distributionRevisionId],
      foreignColumns: [
        creativeDistributionContentRevisions.workspaceId,
        creativeDistributionContentRevisions.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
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
    parityCheck(
      "publishing_snapshot_instagram_kind_ck",
      paritySql.raw(
        "(mode = 'instagram_reels'::text OR instagram_review_id IS NULL) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "publishing_snapshot_instagram_review_fk",
      columns: [t.workspaceId, t.instagramReviewId],
      foreignColumns: [
        publishingInstagramReviewReceipts.workspaceId,
        publishingInstagramReviewReceipts.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUniqueIndex("publishing_snapshot_instagram_review_uq")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("instagram_review_id"),
      )
      .where(paritySql.raw("instagram_review_id IS NOT NULL")),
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
    revision: bigint("revision", { mode: "bigint" })
      .notNull()
      .default(BigInt(1)),
    pilotProtocol: varchar("pilot_protocol", { length: 40 }),
    pilotMode: varchar("pilot_mode", { length: 16 }),
    pilotOperationId: uuid("pilot_operation_id"),
    pilotGrantId: uuid("pilot_grant_id"),
    pilotAllocationId: uuid("pilot_allocation_id"),
    pilotGeneration: bigint("pilot_generation", { mode: "bigint" }),
    pilotReservationId: uuid("pilot_reservation_id"),
    pilotPolicyHash: varchar("pilot_policy_hash", { length: 64 }),
    pilotSessionHash: varchar("pilot_session_hash", { length: 64 }),
    pilotSessionKeyId: varchar("pilot_session_key_id", { length: 64 }),
    pilotAccountRevisionAtStart: bigint("pilot_account_revision_at_start", {
      mode: "bigint",
    }),
    pilotRequestKey: varchar("pilot_request_key", { length: 128 }),
    pilotRequestDigest: varchar("pilot_request_digest", { length: 64 }),
    pilotStartResponse: binary("pilot_start_response"),
    pilotStartResponseKeyId: varchar("pilot_start_response_key_id", {
      length: 64,
    }),
    pilotExchangeRevision: bigint("pilot_exchange_revision", {
      mode: "bigint",
    }),
    pilotExchangeFence: uuid("pilot_exchange_fence"),
    pilotExchangeExpiresAt: timestamp("pilot_exchange_expires_at", {
      withTimezone: true,
    }),
    pilotDiscoveryHash: varchar("pilot_discovery_hash", { length: 64 }),
    pilotTerminalResultId: uuid("pilot_terminal_result_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityIndex("publishing_pilot_expiry_scan_idx")
      .using("btree", t.expiresAt, t.id)
      .where(
        sql`pilot_protocol='pilot_publishing_connection_v1' AND status IN ('pending','selecting')`,
      ),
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
    parityCheck(
      "publishing_connections_oauth_revision_check",
      paritySql.raw("revision >= 1 AND revision <= '9000000000000000'::bigint"),
    ),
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
    parityCheck(
      "publishing_pilot_flow_binding_ck",
      paritySql.raw(
        "(pilot_protocol IS NULL AND pilot_mode IS NULL AND pilot_operation_id IS NULL AND pilot_grant_id IS NULL AND pilot_allocation_id IS NULL AND pilot_generation IS NULL AND pilot_reservation_id IS NULL AND pilot_policy_hash IS NULL AND pilot_session_hash IS NULL AND pilot_session_key_id IS NULL AND pilot_account_revision_at_start IS NULL AND pilot_request_key IS NULL AND pilot_request_digest IS NULL AND pilot_start_response IS NULL AND pilot_start_response_key_id IS NULL AND pilot_exchange_revision IS NULL AND pilot_exchange_fence IS NULL AND pilot_exchange_expires_at IS NULL AND pilot_discovery_hash IS NULL AND pilot_terminal_result_id IS NULL OR pilot_protocol::text = 'pilot_publishing_connection_v1'::text AND (pilot_mode::text = ANY (ARRAY['connect'::character varying, 'refresh'::character varying, 'restore'::character varying]::text[])) AND pilot_operation_id IS NOT NULL AND pilot_grant_id IS NOT NULL AND pilot_allocation_id IS NOT NULL AND pilot_generation >= 1 AND pilot_generation <= '9000000000000000'::bigint AND pilot_policy_hash::text ~ '^[0-9a-f]{64}$'::text AND pilot_session_hash::text ~ '^[0-9a-f]{64}$'::text AND length(pilot_session_key_id::text) >= 1 AND length(pilot_session_key_id::text) <= 64 AND length(pilot_request_key::text) >= 16 AND length(pilot_request_key::text) <= 128 AND pilot_request_key::text !~ '[^!-~]'::text AND pilot_request_digest::text ~ '^[0-9a-f]{64}$'::text AND octet_length(pilot_start_response) >= 29 AND octet_length(pilot_start_response) <= 65536 AND length(pilot_start_response_key_id::text) >= 1 AND length(pilot_start_response_key_id::text) <= 64 AND (pilot_discovery_hash IS NULL OR pilot_discovery_hash::text ~ '^[0-9a-f]{64}$'::text) AND (pilot_mode::text = 'connect'::text AND pilot_account_revision_at_start IS NULL OR (pilot_mode::text = ANY (ARRAY['refresh'::character varying, 'restore'::character varying]::text[])) AND pilot_account_revision_at_start >= 1 AND pilot_account_revision_at_start <= '9000000000000000'::bigint) AND (pilot_exchange_revision IS NULL AND pilot_exchange_fence IS NULL AND pilot_exchange_expires_at IS NULL OR pilot_exchange_revision >= 2 AND pilot_exchange_revision <= '9000000000000000'::bigint AND pilot_exchange_fence IS NOT NULL AND pilot_exchange_expires_at IS NOT NULL)) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "publishing_pilot_flow_generation_fk",
      columns: [t.pilotAllocationId, t.pilotGeneration],
      foreignColumns: [
        billingPilotAllocationGenerations.allocationId,
        billingPilotAllocationGenerations.generation,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_pilot_flow_reservation_fk",
      columns: [t.pilotReservationId, t.workspaceId],
      foreignColumns: [
        billingPilotReservations.id,
        billingPilotReservations.workspaceId,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_pilot_flow_result_fk",
      columns: [t.pilotTerminalResultId],
      foreignColumns: [publishingPilotConnectionResults.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_pilot_flow_scope_fk",
      columns: [t.pilotGrantId, t.workspaceId],
      foreignColumns: [billingPilotGrants.id, billingPilotGrants.workspaceId],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUniqueIndex("publishing_pilot_exchange_fence_uq")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("pilot_exchange_fence"),
      )
      .where(paritySql.raw("pilot_exchange_fence IS NOT NULL")),
    parityUniqueIndex("publishing_pilot_flow_operation_uq")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("pilot_operation_id"),
      )
      .where(paritySql.raw("pilot_protocol IS NOT NULL")),
    parityUniqueIndex("publishing_pilot_flow_request_uq")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("actor_user_id"),
        paritySql.raw("pilot_request_key"),
      )
      .where(paritySql.raw("pilot_protocol IS NOT NULL")),
  ],
);

export const publishingPilotConnectionResults = pgTable(
  "publishing_pilot_connection_results",
  {
    id: uuid("id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    operationId: uuid("operation_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    flowId: uuid("flow_id"),
    grantId: uuid("grant_id").notNull(),
    allocationId: uuid("allocation_id").notNull(),
    generation: bigint("generation", { mode: "bigint" }).notNull(),
    reservationId: uuid("reservation_id"),
    actorId: uuid("actor_id").notNull(),
    authority: varchar("authority", { length: 16 }).notNull(),
    sessionHash: varchar("session_hash", { length: 64 }).notNull(),
    sessionKeyId: varchar("session_key_id", { length: 64 }),
    kind: varchar("kind", { length: 24 }).notNull(),
    reason: varchar("reason", { length: 32 }).notNull(),
    sourceFlowRevision: bigint("source_flow_revision", { mode: "bigint" }),
    flowRevision: bigint("flow_revision", { mode: "bigint" }),
    sourceFlowStatus: varchar("source_flow_status", { length: 24 }),
    exchangeFence: uuid("exchange_fence"),
    providerOutcomeHash: varchar("provider_outcome_hash", { length: 64 }),
    previousAccountRevision: bigint("previous_account_revision", {
      mode: "bigint",
    }),
    accountRevision: bigint("account_revision", { mode: "bigint" }),
    providerSubjectHash: varchar("provider_subject_hash", { length: 64 }),
    credentialId: uuid("credential_id"),
    candidateCredentialId: uuid("candidate_credential_id"),
    previousCredentialId: uuid("previous_credential_id"),
    requestKey: varchar("request_key", { length: 128 }).notNull(),
    requestDigest: varchar("request_digest", { length: 64 }).notNull(),
    intentHash: varchar("intent_hash", { length: 64 }).notNull(),
    auditId: uuid("audit_id").notNull(),
    effectId: uuid("effect_id"),
    resultHash: varchar("result_hash", { length: 64 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "publishing_pilot_connection_result_candidate_credential_id_fkey",
      columns: [t.candidateCredentialId],
      foreignColumns: [publishingCredentialVault.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_pilot_connection_results_actor_id_fkey",
      columns: [t.actorId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_pilot_connection_results_audit_id_fkey",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_pilot_connection_results_audit_id_key").on(
      t.auditId,
    ),
    parityCheck(
      "publishing_pilot_connection_results_authority_check",
      paritySql.raw(
        "authority::text = ANY (ARRAY['owner'::character varying, 'terminal'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "publishing_pilot_connection_results_credential_id_fkey",
      columns: [t.credentialId],
      foreignColumns: [publishingCredentialVault.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_pilot_connection_results_effect_id_key").on(
      t.effectId,
    ),
    parityForeignKey({
      name: "publishing_pilot_connection_results_flow_id_fkey",
      columns: [t.flowId],
      foreignColumns: [publishingOAuthFlows.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "publishing_pilot_connection_results_intent_hash_check",
      paritySql.raw("intent_hash::text ~ '^[0-9a-f]{64}$'::text"),
    ),
    parityCheck(
      "publishing_pilot_connection_results_kind_check",
      paritySql.raw(
        "kind::text = ANY (ARRAY['attach'::character varying, 'restore'::character varying, 'refresh'::character varying, 'fail'::character varying, 'disconnect'::character varying, 'refresh_failed'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "publishing_pilot_connection_results_pkey",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "publishing_pilot_connection_results_previous_credential_id_fkey",
      columns: [t.previousCredentialId],
      foreignColumns: [publishingCredentialVault.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "publishing_pilot_connection_results_provider_outcome_hash_check",
      paritySql.raw(
        "provider_outcome_hash IS NULL OR provider_outcome_hash::text ~ '^[0-9a-f]{64}$'::text",
      ),
    ),
    parityCheck(
      "publishing_pilot_connection_results_reason_check",
      paritySql.raw(
        "reason::text = ANY (ARRAY['connected'::character varying, 'restored'::character varying, 'refreshed'::character varying, 'provider_rejected'::character varying, 'no_accounts'::character varying, 'user_denied'::character varying, 'pending_expired'::character varying, 'selection_expired'::character varying, 'local_disconnected'::character varying, 'known_cleanup'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "publishing_pilot_connection_results_request_digest_check",
      paritySql.raw("request_digest::text ~ '^[0-9a-f]{64}$'::text"),
    ),
    parityCheck(
      "publishing_pilot_connection_results_request_key_check",
      paritySql.raw(
        "length(request_key::text) >= 16 AND length(request_key::text) <= 128 AND request_key::text !~ '[^!-~]'::text",
      ),
    ),
    parityCheck(
      "publishing_pilot_connection_results_result_hash_check",
      paritySql.raw("result_hash::text ~ '^[0-9a-f]{64}$'::text"),
    ),
    parityCheck(
      "publishing_pilot_connection_results_session_hash_check",
      paritySql.raw("session_hash::text ~ '^[0-9a-f]{64}$'::text"),
    ),
    parityForeignKey({
      name: "publishing_pilot_connection_results_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_pilot_result_effect_fk",
      columns: [t.effectId],
      foreignColumns: [billingPilotCapacityEffects.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_pilot_result_flow_uq").on(t.workspaceId, t.flowId),
    parityForeignKey({
      name: "publishing_pilot_result_generation_fk",
      columns: [t.allocationId, t.generation],
      foreignColumns: [
        billingPilotAllocationGenerations.allocationId,
        billingPilotAllocationGenerations.generation,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_pilot_result_operation_uq").on(
      t.workspaceId,
      t.operationId,
    ),
    parityForeignKey({
      name: "publishing_pilot_result_reservation_fk",
      columns: [t.reservationId, t.workspaceId],
      foreignColumns: [
        billingPilotReservations.id,
        billingPilotReservations.workspaceId,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "publishing_pilot_result_revisions_ck",
      paritySql.raw(
        "(generation >= 1 AND generation <= '9000000000000000'::bigint AND (account_revision IS NULL OR account_revision >= 1 AND account_revision <= '9000000000000000'::bigint) AND (previous_account_revision IS NULL OR previous_account_revision >= 1 AND previous_account_revision <= '9000000000000000'::bigint) AND (provider_subject_hash IS NULL OR provider_subject_hash::text ~ '^[0-9a-f]{64}$'::text) AND (kind::text = 'disconnect'::text AND flow_id IS NULL AND source_flow_revision IS NULL AND flow_revision IS NULL AND source_flow_status IS NULL AND exchange_fence IS NULL OR kind::text <> 'disconnect'::text AND flow_id IS NOT NULL AND source_flow_revision >= 1 AND source_flow_revision <= '9000000000000000'::bigint AND flow_revision = (source_flow_revision + 1) AND source_flow_status IS NOT NULL) AND (kind::text = 'refresh_failed'::text AND effect_id IS NULL OR kind::text <> 'refresh_failed'::text AND effect_id IS NOT NULL) AND (authority::text = 'owner'::text OR (kind::text = ANY (ARRAY['fail'::character varying, 'disconnect'::character varying, 'refresh_failed'::character varying]::text[])))) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "publishing_pilot_result_scope_fk",
      columns: [t.grantId, t.workspaceId],
      foreignColumns: [billingPilotGrants.id, billingPilotGrants.workspaceId],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "publishing_pilot_result_semantics_ck",
      paritySql.raw(
        "publishing_pilot_terminal_semantics(kind::text, reason::text, source_flow_status::text, exchange_fence, provider_outcome_hash::text)",
      ),
    ),
    parityCheck(
      "publishing_pilot_result_session_key_ck",
      paritySql.raw(
        "(kind::text = 'disconnect'::text AND session_key_id::text ~ '^[A-Za-z0-9._-]{1,64}$'::text OR kind::text <> 'disconnect'::text AND session_key_id IS NULL) IS TRUE",
      ),
    ),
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

export const publishingOAuthExpiryProgress = pgTable(
  "publishing_oauth_expiry_progress",
  {
    workerKey: varchar("worker_key", { length: 40 }).notNull(),
    version: bigint("version", { mode: "bigint" }).notNull().default(BigInt(1)),
    cycleCutoffAt: timestamp("cycle_cutoff_at", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    afterExpiresAt: timestamp("after_expires_at", { withTimezone: true }),
    afterFlowId: uuid("after_flow_id"),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    parityPrimaryKey({
      name: "publishing_oauth_expiry_progress_pkey",
      columns: [t.workerKey],
    }),
    parityCheck(
      "publishing_oauth_expiry_progress_key_ck",
      sql`worker_key='pilot_publishing_connection_v1'`,
    ),
    parityCheck(
      "publishing_oauth_expiry_progress_version_ck",
      sql`version BETWEEN 1 AND 9000000000000000`,
    ),
    parityCheck(
      "publishing_oauth_expiry_progress_cursor_ck",
      sql`(after_expires_at IS NULL)=(after_flow_id IS NULL) AND (after_expires_at IS NULL OR (isfinite(after_expires_at) AND after_expires_at<=cycle_cutoff_at))`,
    ),
    parityCheck(
      "publishing_oauth_expiry_progress_lease_ck",
      sql`(lease_token IS NULL)=(lease_expires_at IS NULL) AND (lease_expires_at IS NULL OR (isfinite(lease_expires_at) AND lease_expires_at>updated_at AND lease_expires_at<=updated_at+interval '31 seconds'))`,
    ),
    parityCheck(
      "publishing_oauth_expiry_progress_time_ck",
      sql`isfinite(cycle_cutoff_at) AND isfinite(updated_at) AND cycle_cutoff_at<=updated_at`,
    ),
    parityForeignKey({
      name: "publishing_oauth_expiry_progress_after_flow_fk",
      columns: [t.afterFlowId],
      foreignColumns: [publishingOAuthFlows.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
  ],
);

// Durable pilot publication protocol; original bindings are never rewritten.

export const publishingPilotPostOperations = pgTable(
  "publishing_pilot_post_operations",
  {
    instagramReviewId: uuid("instagram_review_id"),
    instagramContainerOutcomeId: uuid("instagram_container_outcome_id"),
    instagramMediaOutcomeId: uuid("instagram_media_outcome_id"),
    id: uuid("id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    protocol: text("protocol")
      .notNull()
      .default(sql`'pilot_publishing_post_v1'`),
    placementId: uuid("placement_id").notNull(),
    placementRevision: integer("placement_revision").notNull(),
    jobId: uuid("job_id").notNull(),
    initiatorUserId: uuid("initiator_user_id").notNull(),
    accountId: uuid("account_id").notNull(),
    accountRevision: bigint("account_revision", { mode: "bigint" }).notNull(),
    providerSubject: text("provider_subject").notNull(),
    credentialId: uuid("credential_id").notNull(),
    snapshotDigest: text("snapshot_digest").notNull(),
    grantId: uuid("grant_id").notNull(),
    reservationId: uuid("reservation_id").notNull(),
    intentHash: text("intent_hash").notNull(),
    policyHash: text("policy_hash").notNull(),
    auditId: uuid("audit_id").notNull(),
    version: bigint("version", { mode: "bigint" }).notNull().default(sql`1`),
    state: text("state").notNull().default(sql`'ready'`),
    nextOffset: bigint("next_offset", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    currentPhaseId: uuid("current_phase_id"),
    finalOutcomeId: uuid("final_outcome_id"),
    remoteId: text("remote_id"),
    sealedSession: binary("sealed_session"),
    sessionKeyId: text("session_key_id"),
    observerUserId: uuid("observer_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    creationTransactionId: bigint("creation_transaction_id", { mode: "bigint" })
      .notNull()
      .default(sql`txid_current()`),

    provider: text("provider")
      .notNull()
      .default(paritySql.raw("'youtube'::text")),
    providerOperationId: text("provider_operation_id"),
    creatorReceiptId: uuid("creator_receipt_id"),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "publishing_post_instagram_columns_ck",
      paritySql.raw(
        "(protocol = 'pilot_publishing_post_v3'::text AND instagram_review_id IS NOT NULL OR protocol <> 'pilot_publishing_post_v3'::text AND instagram_review_id IS NULL AND instagram_container_outcome_id IS NULL AND instagram_media_outcome_id IS NULL) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "publishing_post_instagram_container_fk",
      columns: [t.workspaceId, t.instagramContainerOutcomeId],
      foreignColumns: [
        publishingPilotPostOutcomes.workspaceId,
        publishingPilotPostOutcomes.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_post_instagram_media_fk",
      columns: [t.workspaceId, t.instagramMediaOutcomeId],
      foreignColumns: [
        publishingPilotPostOutcomes.workspaceId,
        publishingPilotPostOutcomes.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_post_instagram_review_fk",
      columns: [t.workspaceId, t.instagramReviewId],
      foreignColumns: [
        publishingInstagramReviewReceipts.workspaceId,
        publishingInstagramReviewReceipts.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_post_operation_account_fk",
      columns: [t.workspaceId, t.accountId],
      foreignColumns: [publishingAccounts.workspaceId, publishingAccounts.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_post_operation_audit_fk",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "publishing_post_operation_bounds_ck",
      paritySql.raw(
        "(placement_revision >= 1 AND account_revision >= 1 AND account_revision <= '9000000000000000'::bigint AND version >= 1 AND version <= '9000000000000000'::bigint AND next_offset >= 0 AND next_offset <= 52428800) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "publishing_post_operation_creator_fk",
      columns: [t.workspaceId, t.creatorReceiptId],
      foreignColumns: [
        publishingTikTokCreatorReviews.workspaceId,
        publishingTikTokCreatorReviews.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_post_operation_credential_fk",
      columns: [t.workspaceId, t.credentialId],
      foreignColumns: [
        publishingCredentialVault.workspaceId,
        publishingCredentialVault.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_post_operation_current_fk",
      columns: [t.workspaceId, t.currentPhaseId],
      foreignColumns: [
        publishingPilotPostPhases.workspaceId,
        publishingPilotPostPhases.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "publishing_post_operation_digest_ck",
      paritySql.raw(
        "(snapshot_digest ~ '^[a-f0-9]{64}$'::text AND intent_hash ~ '^[a-f0-9]{64}$'::text AND policy_hash ~ '^[a-f0-9]{64}$'::text) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "publishing_post_operation_final_fk",
      columns: [t.workspaceId, t.finalOutcomeId],
      foreignColumns: [
        publishingPilotPostOutcomes.workspaceId,
        publishingPilotPostOutcomes.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_post_operation_grant_fk",
      columns: [t.grantId],
      foreignColumns: [billingPilotGrants.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_post_operation_initiator_fk",
      columns: [t.initiatorUserId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_post_operation_job_fk",
      columns: [t.jobId],
      foreignColumns: [publishingJobs.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_post_operation_job_unique").on(t.jobId),
    parityForeignKey({
      name: "publishing_post_operation_observer_fk",
      columns: [t.observerUserId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityPrimaryKey({ name: "publishing_post_operation_pk", columns: [t.id] }),
    parityCheck(
      "publishing_post_operation_protocol_ck",
      paritySql.raw(
        "((protocol = 'pilot_publishing_post_v1'::text AND provider = 'youtube'::text AND creator_receipt_id IS NULL AND provider_operation_id IS NULL OR protocol = 'pilot_publishing_post_v2'::text AND provider = 'tiktok'::text AND creator_receipt_id IS NOT NULL AND next_offset = 0 AND (provider_operation_id IS NULL OR length(provider_operation_id) >= 1 AND length(provider_operation_id) <= 64)) IS TRUE OR protocol = 'pilot_publishing_post_v3'::text AND provider = 'instagram'::text AND creator_receipt_id IS NULL AND next_offset = 0 AND sealed_session IS NULL AND session_key_id IS NULL AND (provider_operation_id IS NULL OR provider_operation_id ~ '^[1-9][0-9]{0,63}$'::text) AND (remote_id IS NULL OR remote_id ~ '^[1-9][0-9]{0,63}$'::text)) IS TRUE",
      ),
    ),
    parityCheck(
      "publishing_post_operation_remote_ck",
      paritySql.raw(
        "(remote_id IS NULL OR length(remote_id) >= 1 AND length(remote_id) <= 256) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "publishing_post_operation_reservation_fk",
      columns: [t.reservationId],
      foreignColumns: [billingPilotReservations.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_post_operation_reservation_unique").on(
      t.reservationId,
    ),
    parityUnique("publishing_post_operation_revision_unique").on(
      t.workspaceId,
      t.placementId,
      t.placementRevision,
    ),
    parityCheck(
      "publishing_post_operation_session_ck",
      paritySql.raw(
        "(sealed_session IS NULL AND session_key_id IS NULL OR sealed_session IS NOT NULL AND octet_length(sealed_session) >= 29 AND octet_length(sealed_session) <= 16384 AND session_key_id ~ '^[A-Za-z0-9._-]{1,64}$'::text) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "publishing_post_operation_snapshot_fk",
      columns: [t.workspaceId, t.placementId, t.placementRevision],
      foreignColumns: [
        publishingPlacementSnapshots.workspaceId,
        publishingPlacementSnapshots.placementId,
        publishingPlacementSnapshots.revision,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "publishing_post_operation_state_ck",
      paritySql.raw(
        "((state = ANY (ARRAY['ready'::text, 'dispatched'::text, 'unknown'::text, 'published'::text, 'failed'::text, 'cancelled'::text])) AND (state = ANY (ARRAY['published'::text, 'failed'::text, 'cancelled'::text])) = (final_outcome_id IS NOT NULL)) IS TRUE",
      ),
    ),
    parityUnique("publishing_post_operation_tenant_unique").on(
      t.workspaceId,
      t.id,
    ),
    parityForeignKey({
      name: "publishing_post_operation_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
  ],
);

export const publishingPilotPostPhases = pgTable(
  "publishing_pilot_post_phases",
  {
    observedAccountRevision: bigint("observed_account_revision", {
      mode: "bigint",
    }),
    observedAccountSourceVersion: text("observed_account_source_version"),
    observedCredentialRevision: bigint("observed_credential_revision", {
      mode: "bigint",
    }),
    observedCredentialFingerprint: text("observed_credential_fingerprint"),
    instagramIntentStage: text("instagram_intent_stage"),
    id: uuid("id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    operationId: uuid("operation_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    operationVersion: bigint("operation_version", { mode: "bigint" }).notNull(),
    jobFence: bigint("job_fence", { mode: "bigint" }).notNull(),
    kind: text("kind").notNull(),
    requestDigest: text("request_digest").notNull(),
    startOffset: bigint("start_offset", { mode: "bigint" }).notNull(),
    actorUserId: uuid("actor_user_id").notNull(),
    recoveryEvidenceId: uuid("recovery_evidence_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),

    protocol: text("protocol")
      .notNull()
      .default(paritySql.raw("'pilot_publishing_post_v1'::text")),
    fetchTokenHash: text("fetch_token_hash"),
    fetchExpiresAt: timestamp("fetch_expires_at", { withTimezone: true }),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "publishing_post_instagram_observation_ck",
      paritySql.raw(
        "(protocol <> 'pilot_publishing_post_v3'::text AND observed_account_revision IS NULL AND observed_account_source_version IS NULL AND observed_credential_revision IS NULL AND observed_credential_fingerprint IS NULL AND instagram_intent_stage IS NULL OR protocol = 'pilot_publishing_post_v3'::text AND (kind = 'recover'::text AND observed_account_revision IS NULL AND observed_account_source_version IS NULL AND observed_credential_revision IS NULL AND observed_credential_fingerprint IS NULL OR kind <> 'recover'::text AND observed_account_revision >= 1 AND observed_account_revision <= '9000000000000000'::bigint AND octet_length(observed_account_source_version) >= 1 AND octet_length(observed_account_source_version) <= 120 AND observed_credential_revision >= 1 AND observed_credential_revision <= '9000000000000000'::bigint AND observed_credential_fingerprint ~ '^[a-f0-9]{64}$'::text) AND (kind = 'preflight'::text AND (instagram_intent_stage = ANY (ARRAY['before_initialize'::text, 'before_publish'::text])) OR kind <> 'preflight'::text AND instagram_intent_stage IS NULL)) IS TRUE",
      ),
    ),
    parityCheck(
      "publishing_post_phase_bounds_ck",
      paritySql.raw(
        "(ordinal >= 1 AND ordinal <= 100 AND operation_version >= 2 AND operation_version <= '9000000000000000'::bigint AND job_fence >= 1 AND job_fence <= '9000000000000000'::bigint AND start_offset >= 0 AND start_offset <= 52428800) IS TRUE",
      ),
    ),
    parityCheck(
      "publishing_post_phase_kind_ck",
      paritySql.raw(
        "(((protocol = 'pilot_publishing_post_v1'::text AND (kind = ANY (ARRAY['initialize'::text, 'upload'::text, 'probe'::text, 'verify'::text, 'recover'::text])) AND fetch_token_hash IS NULL AND fetch_expires_at IS NULL OR protocol = 'pilot_publishing_post_v2'::text AND (kind = ANY (ARRAY['creator_check'::text, 'initialize'::text, 'probe'::text, 'verify'::text, 'recover'::text])) AND start_offset = 0 AND (kind = 'initialize'::text AND fetch_token_hash ~ '^[a-f0-9]{64}$'::text AND fetch_expires_at > created_at AND fetch_expires_at <= (created_at + '00:15:00'::interval) OR kind <> 'initialize'::text AND fetch_token_hash IS NULL AND fetch_expires_at IS NULL)) AND request_digest ~ '^[a-f0-9]{64}$'::text AND (kind = 'recover'::text) = (recovery_evidence_id IS NOT NULL)) IS TRUE OR protocol = 'pilot_publishing_post_v3'::text AND (kind = ANY (ARRAY['preflight'::text, 'initialize'::text, 'probe'::text, 'publish'::text, 'verify'::text, 'recover'::text])) AND start_offset = 0 AND request_digest ~ '^[a-f0-9]{64}$'::text AND (kind = 'recover'::text) = (recovery_evidence_id IS NOT NULL) AND (kind = 'initialize'::text AND fetch_token_hash ~ '^[a-f0-9]{64}$'::text AND fetch_expires_at > created_at AND fetch_expires_at <= (created_at + '24:00:00'::interval) OR kind <> 'initialize'::text AND fetch_token_hash IS NULL AND fetch_expires_at IS NULL)) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "publishing_post_phase_operation_fk",
      columns: [t.workspaceId, t.operationId],
      foreignColumns: [
        publishingPilotPostOperations.workspaceId,
        publishingPilotPostOperations.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_post_phase_ordinal_unique").on(
      t.operationId,
      t.ordinal,
    ),
    parityPrimaryKey({ name: "publishing_post_phase_pk", columns: [t.id] }),
    parityForeignKey({
      name: "publishing_post_phase_recovery_fk",
      columns: [t.recoveryEvidenceId],
      foreignColumns: [publishingEvidenceInbox.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_post_phase_tenant_unique").on(t.workspaceId, t.id),
    parityUniqueIndex("publishing_post_phase_fetch_token_unique")
      .using("btree", paritySql.raw("fetch_token_hash"))
      .where(paritySql.raw("fetch_token_hash IS NOT NULL")),
  ],
);

export const publishingPilotPostOutcomes = pgTable(
  "publishing_pilot_post_outcomes",
  {
    instagramPublicReceiptId: uuid("instagram_public_receipt_id"),
    id: uuid("id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    operationId: uuid("operation_id").notNull(),
    phaseId: uuid("phase_id"),
    producerVersion: bigint("producer_version", { mode: "bigint" }).notNull(),
    jobFence: bigint("job_fence", { mode: "bigint" }).notNull(),
    kind: text("kind").notNull(),
    reason: text("reason"),
    remoteId: text("remote_id"),
    nextOffset: bigint("next_offset", { mode: "bigint" }),
    sealedSession: binary("sealed_session"),
    sessionKeyId: text("session_key_id"),
    evidenceHash: text("evidence_hash"),
    actorUserId: uuid("actor_user_id"),
    auditId: uuid("audit_id").notNull(),
    resultHash: text("result_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),

    protocol: text("protocol")
      .notNull()
      .default(paritySql.raw("'pilot_publishing_post_v1'::text")),
    providerReceipt: jsonb("provider_receipt"),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "publishing_post_instagram_public_fk",
      columns: [t.workspaceId, t.instagramPublicReceiptId],
      foreignColumns: [
        publishingInstagramPublicReceipts.workspaceId,
        publishingInstagramPublicReceipts.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "publishing_post_instagram_public_kind_ck",
      paritySql.raw(
        "(protocol = 'pilot_publishing_post_v3'::text AND kind = 'public'::text AND instagram_public_receipt_id IS NOT NULL OR (protocol <> 'pilot_publishing_post_v3'::text OR kind <> 'public'::text) AND instagram_public_receipt_id IS NULL) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "publishing_post_outcome_audit_fk",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "publishing_post_outcome_bounds_ck",
      paritySql.raw(
        "(producer_version >= 2 AND producer_version <= '9000000000000000'::bigint AND job_fence >= 0 AND job_fence <= '9000000000000000'::bigint AND result_hash ~ '^[a-f0-9]{64}$'::text) IS TRUE",
      ),
    ),
    parityCheck(
      "publishing_post_outcome_matrix_ck",
      paritySql.raw(
        "((protocol = 'pilot_publishing_post_v1'::text AND provider_receipt IS NULL AND (kind = 'session'::text AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NOT NULL AND octet_length(sealed_session) >= 29 AND octet_length(sealed_session) <= 16384 AND session_key_id ~ '^[A-Za-z0-9._-]{1,64}$'::text AND evidence_hash IS NULL OR kind = 'progress'::text AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND next_offset >= 0 AND next_offset <= 52428800 AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL OR kind = 'video'::text AND phase_id IS NOT NULL AND reason IS NULL AND length(remote_id) >= 1 AND length(remote_id) <= 256 AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL OR kind = 'public'::text AND phase_id IS NOT NULL AND reason IS NULL AND length(remote_id) >= 1 AND length(remote_id) <= 256 AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash ~ '^[a-f0-9]{64}$'::text OR kind = 'unknown'::text AND phase_id IS NOT NULL AND (reason = ANY (ARRAY['request_uncertain'::text, 'evidence_unavailable'::text, 'provider_failed'::text, 'authority_unavailable'::text, 'configuration_unavailable'::text])) AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL OR kind = 'nonsubmitted'::text AND phase_id IS NOT NULL AND reason = 'deadline_before_dispatch'::text AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL OR kind = 'cancelled'::text AND phase_id IS NULL AND reason = 'cancelled_before_claim'::text AND job_fence = 0 AND actor_user_id IS NOT NULL AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL OR kind = 'unsent'::text AND phase_id IS NULL AND (reason = ANY (ARRAY['authority_revoked'::text, 'grant_revoked'::text, 'schedule_overdue'::text])) AND job_fence = 0 AND actor_user_id IS NULL AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL) IS TRUE OR protocol = 'pilot_publishing_post_v2'::text AND (provider_receipt IS NULL OR octet_length(provider_receipt::text) <= 32768) AND next_offset IS NULL AND (kind = 'creator'::text AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND actor_user_id IS NULL AND (provider_receipt ->> 'protocol'::text) = 'tiktok_creator_check_v1'::text AND jsonb_typeof(provider_receipt -> 'eligible'::text) = 'boolean'::text AND jsonb_typeof(provider_receipt -> 'creator'::text) = 'object'::text OR kind = 'session'::text AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND sealed_session IS NOT NULL AND octet_length(sealed_session) >= 29 AND octet_length(sealed_session) <= 16384 AND session_key_id ~ '^[A-Za-z0-9._-]{1,64}$'::text AND evidence_hash IS NULL AND actor_user_id IS NULL AND (provider_receipt ->> 'protocol'::text) = 'tiktok_direct_session_v1'::text AND length(provider_receipt ->> 'publishId'::text) >= 1 AND length(provider_receipt ->> 'publishId'::text) <= 64 AND (provider_receipt ->> 'sourceTokenDigest'::text) ~ '^[a-f0-9]{64}$'::text AND (provider_receipt ->> 'sourceExpiresAtMs'::text) ~ '^[0-9]{1,16}$'::text OR kind = 'processing'::text AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND actor_user_id IS NULL AND (provider_receipt ->> 'protocol'::text) = 'tiktok_direct_status_v1'::text AND (provider_receipt ->> 'status'::text) = 'PROCESSING_DOWNLOAD'::text OR kind = 'public'::text AND phase_id IS NOT NULL AND reason IS NULL AND remote_id ~ '^[0-9]{1,20}$'::text AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash ~ '^[a-f0-9]{64}$'::text AND actor_user_id IS NULL AND (provider_receipt ->> 'protocol'::text) = 'tiktok_direct_status_v1'::text AND (provider_receipt ->> 'status'::text) = 'PUBLISH_COMPLETE'::text AND jsonb_array_length(provider_receipt -> 'publicIds'::text) = 1 OR kind = 'unknown'::text AND phase_id IS NOT NULL AND (reason = ANY (ARRAY['request_uncertain'::text, 'evidence_unavailable'::text, 'provider_failed'::text, 'authority_unavailable'::text, 'configuration_unavailable'::text, 'public_cardinality_unavailable'::text])) AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND actor_user_id IS NULL AND (reason = 'public_cardinality_unavailable'::text AND (provider_receipt ->> 'protocol'::text) = 'tiktok_direct_status_v1'::text AND (provider_receipt ->> 'status'::text) = 'PUBLISH_COMPLETE'::text AND jsonb_array_length(provider_receipt -> 'publicIds'::text) >= 1 AND jsonb_array_length(provider_receipt -> 'publicIds'::text) <= 100 OR reason <> 'public_cardinality_unavailable'::text AND provider_receipt IS NULL) OR kind = 'nonsubmitted'::text AND phase_id IS NOT NULL AND reason = 'deadline_before_dispatch'::text AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND provider_receipt IS NULL AND actor_user_id IS NULL OR kind = 'cancelled'::text AND phase_id IS NULL AND reason = 'cancelled_before_content'::text AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND provider_receipt IS NULL AND actor_user_id IS NOT NULL OR kind = 'unsent'::text AND phase_id IS NULL AND (reason = ANY (ARRAY['authority_revoked'::text, 'grant_revoked'::text, 'schedule_overdue'::text])) AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND provider_receipt IS NULL AND actor_user_id IS NULL)) IS TRUE OR protocol = 'pilot_publishing_post_v3'::text AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND (provider_receipt IS NULL OR octet_length(provider_receipt::text) <= 8192) AND publishing_instagram_provider_receipt_shape(kind, reason, provider_receipt) AND (phase_id IS NOT NULL AND actor_user_id IS NULL AND ((kind = ANY (ARRAY['prerequisites'::text, 'container'::text, 'container_status'::text, 'media'::text])) AND reason IS NULL AND evidence_hash IS NULL AND (kind = 'media'::text AND remote_id = (provider_receipt ->> 'mediaId'::text) OR kind <> 'media'::text AND remote_id IS NULL) OR kind = 'public'::text AND reason IS NULL AND remote_id ~ '^[1-9][0-9]{0,63}$'::text AND evidence_hash ~ '^[a-f0-9]{64}$'::text AND instagram_public_receipt_id::text = (provider_receipt ->> 'receiptId'::text) OR kind = 'unknown'::text AND (reason = ANY (ARRAY['request_uncertain'::text, 'evidence_unavailable'::text, 'provider_failed'::text, 'authority_unavailable'::text, 'configuration_unavailable'::text, 'original_locator_conflict'::text])) AND remote_id IS NULL AND evidence_hash IS NULL OR kind = 'nonsubmitted'::text AND (reason = ANY (ARRAY['deadline_before_dispatch'::text, 'local_precondition_before_dispatch'::text])) AND remote_id IS NULL AND evidence_hash IS NULL) OR phase_id IS NULL AND provider_receipt IS NULL AND remote_id IS NULL AND evidence_hash IS NULL AND (kind = 'cancelled'::text AND reason = 'cancelled_before_content'::text AND actor_user_id IS NOT NULL OR kind = 'unsent'::text AND (reason = ANY (ARRAY['authority_revoked'::text, 'grant_revoked'::text, 'schedule_overdue'::text])) AND actor_user_id IS NULL))) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "publishing_post_outcome_operation_fk",
      columns: [t.workspaceId, t.operationId],
      foreignColumns: [
        publishingPilotPostOperations.workspaceId,
        publishingPilotPostOperations.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_post_outcome_phase_fk",
      columns: [t.workspaceId, t.phaseId],
      foreignColumns: [
        publishingPilotPostPhases.workspaceId,
        publishingPilotPostPhases.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("publishing_post_outcome_phase_unique").on(t.phaseId),
    parityPrimaryKey({ name: "publishing_post_outcome_pk", columns: [t.id] }),
    parityUnique("publishing_post_outcome_tenant_unique").on(
      t.workspaceId,
      t.id,
    ),
  ],
);

// TikTok creator-read receipts; native candidate32 metadata proposal.
export const publishingTikTokCreatorReviews = pgTable(
  "publishing_tiktok_creator_reviews",
  {
    id: uuid("id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    actorUserId: uuid("actor_user_id").notNull(),
    accountId: uuid("account_id").notNull(),
    accountRevision: bigint("account_revision", { mode: "bigint" }).notNull(),
    credentialId: uuid("credential_id").notNull(),
    credentialRevision: bigint("credential_revision", {
      mode: "bigint",
    }).notNull(),
    credentialFingerprint: text("credential_fingerprint").notNull(),
    actorSessionHash: text("actor_session_hash").notNull(),
    sessionKeyId: text("session_key_id").notNull(),
    providerSubject: text("provider_subject").notNull(),
    creator: jsonb("creator").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    auditId: uuid("audit_id").notNull(),
    resultHash: text("result_hash").notNull(),
    creationTransactionId: bigint("creation_transaction_id", { mode: "bigint" })
      .notNull()
      .default(paritySql.raw("txid_current()")),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "publishing_tiktok_creator_review_account_fk",
      columns: [t.workspaceId, t.accountId],
      foreignColumns: [publishingAccounts.workspaceId, publishingAccounts.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_tiktok_creator_review_actor_fk",
      columns: [t.actorUserId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "publishing_tiktok_creator_review_audit_fk",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "publishing_tiktok_creator_review_bounds_ck",
      paritySql.raw(
        "(account_revision >= 1 AND account_revision <= '9000000000000000'::bigint AND credential_revision >= 1 AND credential_revision <= '9000000000000000'::bigint AND expires_at = (observed_at + '00:05:00'::interval) AND credential_fingerprint ~ '^[a-f0-9]{64}$'::text AND actor_session_hash ~ '^[a-f0-9]{64}$'::text AND result_hash ~ '^[a-f0-9]{64}$'::text AND session_key_id ~ '^[A-Za-z0-9._-]{1,64}$'::text AND length(provider_subject) >= 1 AND length(provider_subject) <= 256 AND octet_length(creator::text) <= 8192) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "publishing_tiktok_creator_review_credential_fk",
      columns: [t.workspaceId, t.credentialId],
      foreignColumns: [
        publishingCredentialVault.workspaceId,
        publishingCredentialVault.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "publishing_tiktok_creator_review_pk",
      columns: [t.id],
    }),
    parityUnique("publishing_tiktok_creator_review_tenant_unique").on(
      t.workspaceId,
      t.id,
    ),
    parityForeignKey({
      name: "publishing_tiktok_creator_review_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityIndex("publishing_tiktok_creator_review_account_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("account_id"),
      paritySql.raw("observed_at"),
    ),
  ],
);

export * from "./instagram-schema";
