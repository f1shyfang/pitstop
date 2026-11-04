import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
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
} from "drizzle-orm/pg-core";
import { identityWorkspaces } from "@/modules/identity/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";

const binary = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

export const publishingCredentialVault = pgTable(
  "publishing_credential_vault",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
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
  (table) => [
    check(
      "publishing_credential_vault_provider_check",
      sql`length(${table.provider}) BETWEEN 1 AND 64 AND ${table.provider} !~ '[^A-Za-z0-9._-]'`,
    ),
    check(
      "publishing_credential_vault_purpose_check",
      sql`${table.purpose} IN ('publishing','advertising','performance')`,
    ),
    check(
      "publishing_credential_vault_subject_check",
      sql`length(${table.subjectRef}) BETWEEN 1 AND 256 AND ${table.subjectRef} !~ '[^A-Za-z0-9._:-]'`,
    ),
    check(
      "publishing_credential_vault_key_check",
      sql`length(${table.keyId}) BETWEEN 1 AND 64 AND ${table.keyId} !~ '[^A-Za-z0-9._-]'`,
    ),
    check(
      "publishing_credential_vault_version_check",
      sql`${table.payloadVersion} = 1`,
    ),
    check(
      "publishing_credential_vault_payload_size_check",
      sql`octet_length(${table.sealedPayload}) BETWEEN 29 AND 65536`,
    ),
    check(
      "publishing_credential_vault_revision_check",
      sql`${table.revision} > 0`,
    ),
    unique("publishing_credential_vault_workspace_id_id_key").on(
      table.workspaceId,
      table.id,
    ),
    index("publishing_credential_vault_binding_idx").on(
      table.workspaceId,
      table.provider,
      table.purpose,
      table.subjectRef,
      table.revokedAt,
    ),
  ],
);

export const publishingAccounts = pgTable(
  "publishing_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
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
  (table) => [
    unique("publishing_accounts_workspace_provider_subject_uq").on(
      table.workspaceId,
      table.provider,
      table.providerSubject,
    ),
    foreignKey({
      name: "publishing_accounts_credential_fk",
      columns: [table.workspaceId, table.credentialId],
      foreignColumns: [
        publishingCredentialVault.workspaceId,
        publishingCredentialVault.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
  ],
);

export const publishingPlacements = pgTable(
  "publishing_placements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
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
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("publishing_placements_workspace_request_key_uq").on(
      table.workspaceId,
      table.requestKey,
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
    reviewAuthorUserId: uuid("review_author_user_id").references(
      () => users.id,
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.placementId, table.revision],
    }),
    foreignKey({
      columns: [table.workspaceId, table.placementId],
      foreignColumns: [
        publishingPlacements.workspaceId,
        publishingPlacements.id,
      ],
    }),
    foreignKey({
      columns: [table.workspaceId, table.accountId],
      foreignColumns: [publishingAccounts.workspaceId, publishingAccounts.id],
    }),
  ],
);

export const publishingReviews = pgTable(
  "publishing_reviews",
  {
    workspaceId: uuid("workspace_id").notNull(),
    placementId: uuid("placement_id").notNull(),
    revision: integer("revision").notNull(),
    reviewerId: uuid("reviewer_id")
      .notNull()
      .references(() => users.id),
    approvedDigest: text("approved_digest").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.placementId, table.revision],
    }),
    foreignKey({
      columns: [table.workspaceId, table.placementId, table.revision],
      foreignColumns: [
        publishingPlacementSnapshots.workspaceId,
        publishingPlacementSnapshots.placementId,
        publishingPlacementSnapshots.revision,
      ],
    }),
  ],
);

export const publishingOAuthFlows = pgTable("publishing_connections_oauth", {
  id: uuid("id").defaultRandom().primaryKey(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
  actorUserId: uuid("actor_user_id")
    .notNull()
    .references(() => users.id),
  provider: text("provider").notNull(),
  stateHash: text("state_hash").notNull().unique(),
  status: text("status").notNull(),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  candidateMetadata: jsonb("candidate_metadata"),
  reservationKey: uuid("reservation_key").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const publishingJobs = pgTable(
  "publishing_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
    placementId: uuid("placement_id").notNull(),
    initiatorUserId: uuid("initiator_user_id")
      .notNull()
      .references(() => users.id),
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
  (table) => [
    uniqueIndex("publishing_jobs_revision_publish_uq")
      .on(table.workspaceId, table.placementId, table.placementRevision)
      .where(
        sql`${table.jobKind} = 'publish' AND ${table.placementRevision} IS NOT NULL`,
      ),
    foreignKey({
      columns: [table.workspaceId, table.placementId],
      foreignColumns: [
        publishingPlacements.workspaceId,
        publishingPlacements.id,
      ],
    }),
  ],
);

export const publishingFeedEvents = pgTable(
  "publishing_feed_events",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
    sequence: bigint("sequence", { mode: "bigint" }).notNull(),
    placementId: uuid("placement_id").notNull(),
    observationId: uuid("observation_id"),
    state: text("state").notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.sequence] }),
    foreignKey({
      columns: [table.workspaceId, table.placementId],
      foreignColumns: [
        publishingPlacements.workspaceId,
        publishingPlacements.id,
      ],
    }),
  ],
);

export const publishingAttempts = pgTable(
  "publishing_attempts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    placementId: uuid("placement_id").notNull(),
    operationKey: uuid("operation_key").notNull(),
    phase: text("phase").notNull(),
    status: text("status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("publishing_attempts_workspace_operation_phase_uq").on(
      table.workspaceId,
      table.operationKey,
      table.phase,
    ),
    foreignKey({
      columns: [table.workspaceId, table.placementId],
      foreignColumns: [
        publishingPlacements.workspaceId,
        publishingPlacements.id,
      ],
    }),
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
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.operationKey] }),
    foreignKey({
      columns: [table.workspaceId, table.placementId],
      foreignColumns: [
        publishingPlacements.workspaceId,
        publishingPlacements.id,
      ],
    }),
  ],
);

export const publishingOperationObservations = pgTable(
  "publishing_operation_observations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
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
  (table) => [
    unique("publishing_observations_workspace_operation_digest_uq").on(
      table.workspaceId,
      table.operationKey,
      table.observationDigest,
    ),
    unique("publishing_observations_workspace_operation_id_uq").on(
      table.workspaceId,
      table.operationKey,
      table.id,
    ),
    foreignKey({
      columns: [table.workspaceId, table.operationKey],
      foreignColumns: [
        publishingOperationHeaders.workspaceId,
        publishingOperationHeaders.operationKey,
      ],
    }),
  ],
);

export const publishingOperationCurrent = pgTable(
  "publishing_operation_current",
  {
    workspaceId: uuid("workspace_id").notNull(),
    operationKey: uuid("operation_key").notNull(),
    observationId: uuid("observation_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.operationKey] }),
    foreignKey({
      columns: [table.workspaceId, table.operationKey, table.observationId],
      foreignColumns: [
        publishingOperationObservations.workspaceId,
        publishingOperationObservations.operationKey,
        publishingOperationObservations.id,
      ],
    }),
  ],
);

export const publishingEvidenceInbox = pgTable(
  "publishing_evidence_inbox",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    jobId: uuid("job_id").notNull(),
    fence: bigint("fence", { mode: "number" }).notNull(),
    evidenceDigest: text("evidence_digest").notNull(),
    redactedEvidence: jsonb("redacted_evidence").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("publishing_evidence_workspace_job_fence_digest_uq").on(
      table.workspaceId,
      table.jobId,
      table.fence,
      table.evidenceDigest,
    ),
  ],
);

export const publishingAllowanceDays = pgTable(
  "publishing_allowance_days",
  {
    workspaceId: uuid("workspace_id").notNull(),
    accountId: uuid("account_id").notNull(),
    mode: text("mode").notNull(),
    dayKey: text("day_key").notNull(),
    timeZone: text("time_zone").notNull(),
    reserved: integer("reserved").notNull().default(0),
    unknown: integer("unknown").notNull().default(0),
    consumed: integer("consumed").notNull().default(0),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.accountId, table.mode, table.dayKey],
    }),
  ],
);

export const publishingAllowanceReservations = pgTable(
  "publishing_allowance_reservations",
  {
    workspaceId: uuid("workspace_id").notNull(),
    placementId: uuid("placement_id").notNull(),
    accountId: uuid("account_id").notNull(),
    mode: text("mode").notNull(),
    dayKey: text("day_key").notNull(),
    state: text("state").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.placementId] })],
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
  (table) => [primaryKey({ columns: [table.workspaceId, table.placementId] })],
);

export const publishingFeedHeads = pgTable("publishing_feed_heads", {
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => identityWorkspaces.id, { onDelete: "cascade" })
    .primaryKey(),
  nextSequence: bigint("next_sequence", { mode: "bigint" })
    .notNull()
    .default(sql`1`),
  oldestSequence: bigint("oldest_sequence", { mode: "bigint" })
    .notNull()
    .default(sql`1`),
});

export const publishingPlatformRequests = pgTable(
  "publishing_platform_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
    requestedBy: uuid("requested_by")
      .notNull()
      .references(() => users.id),
    platform: text("platform").notNull(),
    details: text("details").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
);

export const publishingPolicies = pgTable(
  "publishing_policies",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
    accountId: uuid("account_id").notNull(),
    mode: text("mode").notNull(),
    automationEnabled: boolean("automation_enabled").notNull().default(false),
    dailyLimit: integer("daily_limit").notNull().default(1),
    timeZone: text("time_zone").notNull().default("UTC"),
    revision: integer("revision").notNull().default(1),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.accountId, table.mode] }),
  ],
);

export const publishingLabelDefaults = pgTable("publishing_label_defaults", {
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  label: text("label").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const publishingCommands = pgTable(
  "publishing_commands",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
    commandKey: uuid("command_key").notNull(),
    commandDigest: text("command_digest").notNull(),
    response: jsonb("response").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.commandKey] })],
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
  (table) => [
    primaryKey({
      name: "publishing_review_retentions_pk",
      columns: [table.workspaceId, table.placementId, table.revision],
    }),
    foreignKey({
      name: "publishing_review_retention_snapshot_fk",
      columns: [table.workspaceId, table.placementId, table.revision],
      foreignColumns: [
        publishingPlacementSnapshots.workspaceId,
        publishingPlacementSnapshots.placementId,
        publishingPlacementSnapshots.revision,
      ],
    }),
    index("publishing_review_retentions_expiry_idx").on(
      table.workspaceId,
      table.expiresAt,
    ),
    index("publishing_review_retentions_media_idx")
      .on(table.workspaceId, table.creativeVersionId, table.expiresAt)
      .where(sql`${table.releasedAt} IS NULL`),
  ],
);
