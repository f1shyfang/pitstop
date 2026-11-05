import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  type PgTableWithColumns,
  pgTable,
  primaryKey,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

const root = () => ({
  id: uuid("id").defaultRandom().notNull(),
  workspaceId: uuid("workspace_id").notNull(),
  version: integer("version").default(1).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  createdBy: uuid("created_by").notNull(),
});
type PlanningCampaignTable = PgTableWithColumns<{
  name: "planning_campaigns";
  schema: undefined;
  columns: {
    id: AnyPgColumn;
    workspaceId: AnyPgColumn;
    version: AnyPgColumn;
    createdAt: AnyPgColumn;
    updatedAt: AnyPgColumn;
    createdBy: AnyPgColumn;
    audienceId: AnyPgColumn;
    objectiveText: AnyPgColumn;
    objectiveVersion: AnyPgColumn;
    audienceSnapshot: AnyPgColumn;
    channel: AnyPgColumn;
    format: AnyPgColumn;
    pace: AnyPgColumn;
    spokenCaptions: AnyPgColumn;
    currentStep: AnyPgColumn;
    state: AnyPgColumn;
    reviewBriefId: AnyPgColumn;
    researchEpoch: AnyPgColumn;
    researchEpochTransactionId: AnyPgColumn;
    archivedAt: AnyPgColumn;
  };
  dialect: "pg";
}>;
type PlanningBriefTable = PgTableWithColumns<{
  name: "planning_briefs";
  schema: undefined;
  columns: {
    id: AnyPgColumn;
    workspaceId: AnyPgColumn;
    campaignId: AnyPgColumn;
    revision: AnyPgColumn;
    sourceCampaignVersion: AnyPgColumn;
    schemaVersion: AnyPgColumn;
    snapshot: AnyPgColumn;
    brandSnapshot: AnyPgColumn;
    brandSnapshotHash: AnyPgColumn;
    brandKnowledgeRevision: AnyPgColumn;
    createdBy: AnyPgColumn;
    createdAt: AnyPgColumn;
  };
  dialect: "pg";
}>;

export const planningObjectives = pgTable(
  "planning_objectives",
  {
    ...root(),
    text: varchar("text", { length: 2000 }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.workspaceId] }),
    uniqueIndex("planning_objectives_workspace_unique").on(t.workspaceId),
    check("planning_objectives_version_positive", sql`${t.version} >= 1`),
    check(
      "planning_objectives_text_trimmed",
      sql`length(btrim(${t.text})) > 0`,
    ),
  ],
);

export const planningAngles = pgTable(
  "planning_angles",
  {
    ...root(),
    audienceId: uuid("audience_id").notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    description: varchar("description", { length: 2000 }).notNull(),
    normalizedName: varchar("normalized_name", { length: 120 }).notNull(),
    provenance: varchar("provenance", { length: 16 }).notNull(),
    requestId: uuid("request_id"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.workspaceId] }),
    uniqueIndex("planning_angles_active_name_unique")
      .on(t.workspaceId, t.audienceId, t.normalizedName)
      .where(sql`${t.archivedAt} IS NULL`),
    index("planning_angles_audience_idx").on(
      t.workspaceId,
      t.audienceId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    check(
      "planning_angles_provenance_check",
      sql`${t.provenance} IN ('manual','provider')`,
    ),
    check("planning_angles_version_positive", sql`${t.version} >= 1`),
    foreignKey({
      name: "planning_angles_request_fk",
      columns: [t.requestId, t.workspaceId],
      foreignColumns: [planningRequests.id, planningRequests.workspaceId],
    }),
  ],
);

export const planningCampaigns: PlanningCampaignTable = pgTable(
  "planning_campaigns",
  {
    ...root(),
    researchEpoch: integer("research_epoch").default(0).notNull(),
    researchEpochTransactionId: bigint("research_epoch_transaction_id", {
      mode: "bigint",
    }),
    audienceId: uuid("audience_id"),
    objectiveText: varchar("objective_text", { length: 2000 }),
    objectiveVersion: integer("objective_version"),
    audienceSnapshot: jsonb("audience_snapshot"),
    channel: varchar("channel", { length: 16 }),
    format: varchar("format", { length: 16 }),
    pace: varchar("pace", { length: 20 }),
    spokenCaptions: boolean("spoken_captions"),
    currentStep: integer("current_step").default(1).notNull(),
    state: varchar("state", { length: 16 }).default("draft").notNull(),
    reviewBriefId: uuid("review_brief_id"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    check("planning_campaign_research_epoch_ck", sql`${t.researchEpoch}>=0`),
    primaryKey({ columns: [t.id, t.workspaceId] }),
    index("planning_campaigns_workspace_created_idx").on(
      t.workspaceId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    check(
      "planning_campaigns_state_check",
      sql`${t.state} IN ('draft','review','approved','archived')`,
    ),
    check(
      "planning_campaigns_channel_check",
      sql`${t.channel} IS NULL OR ${t.channel} IN ('organic','paid','both')`,
    ),
    check(
      "planning_campaigns_format_check",
      sql`${t.format} IS NULL OR ${t.format} IN ('mix','video','slideshow')`,
    ),
    check(
      "planning_campaigns_pace_check",
      sql`${t.pace} IS NULL OR ${t.pace} IN ('daily','twice_daily','three_weekly')`,
    ),
    check(
      "planning_campaigns_step_check",
      sql`${t.currentStep} BETWEEN 1 AND 5`,
    ),
    check(
      "planning_campaigns_review_completeness",
      sql`${t.state} NOT IN ('review','approved') OR (${t.audienceId} IS NOT NULL AND ${t.objectiveText} IS NOT NULL AND ${t.channel} IS NOT NULL AND ${t.format} IS NOT NULL AND ${t.pace} IS NOT NULL AND ${t.spokenCaptions} IS NOT NULL)`,
    ),
    check("planning_campaigns_version_positive", sql`${t.version} >= 1`),
    foreignKey({
      name: "planning_campaign_current_brief_fk",
      columns: [t.reviewBriefId, t.workspaceId, t.id],
      foreignColumns: [
        planningBriefs.id,
        planningBriefs.workspaceId,
        planningBriefs.campaignId,
      ],
    }),
  ],
);

export const planningCampaignAngles = pgTable(
  "planning_campaign_angles",
  {
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    angleId: uuid("angle_id").notNull(),
    position: integer("position").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.campaignId, t.angleId] }),
    uniqueIndex("planning_campaign_angles_position_unique").on(
      t.workspaceId,
      t.campaignId,
      t.position,
    ),
    check(
      "planning_campaign_angles_position_check",
      sql`${t.position} BETWEEN 0 AND 49`,
    ),
    foreignKey({
      name: "planning_campaign_angles_campaign_fk",
      columns: [t.campaignId, t.workspaceId],
      foreignColumns: [planningCampaigns.id, planningCampaigns.workspaceId],
    }),
    foreignKey({
      name: "planning_campaign_angles_angle_fk",
      columns: [t.angleId, t.workspaceId],
      foreignColumns: [planningAngles.id, planningAngles.workspaceId],
    }),
  ],
);

export const planningCampaignAccounts = pgTable(
  "planning_campaign_accounts",
  {
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    kind: varchar("kind", { length: 16 }).notNull(),
    accountId: uuid("account_id").notNull(),
    sourceVersion: varchar("source_version", { length: 120 }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.campaignId, t.kind, t.accountId] }),
    check(
      "planning_campaign_accounts_kind_check",
      sql`${t.kind} IN ('organic','paid')`,
    ),
    foreignKey({
      name: "planning_campaign_accounts_campaign_fk",
      columns: [t.campaignId, t.workspaceId],
      foreignColumns: [planningCampaigns.id, planningCampaigns.workspaceId],
    }),
  ],
);

export const planningBriefs: PlanningBriefTable = pgTable(
  "planning_briefs",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    revision: integer("revision").notNull(),
    sourceCampaignVersion: integer("source_campaign_version").notNull(),
    schemaVersion: integer("schema_version").default(1).notNull(),
    snapshot: jsonb("snapshot").notNull(),
    brandSnapshot: jsonb("brand_snapshot"),
    brandSnapshotHash: varchar("brand_snapshot_hash", { length: 64 }),
    brandKnowledgeRevision: integer("brand_knowledge_revision"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.workspaceId] }),
    uniqueIndex("planning_briefs_revision_unique").on(
      t.workspaceId,
      t.campaignId,
      t.revision,
    ),
    uniqueIndex("planning_briefs_campaign_identity_unique").on(
      t.id,
      t.workspaceId,
      t.campaignId,
    ),
    check(
      "planning_briefs_snapshot_size",
      sql`octet_length(planning_canonical_jsonb(${t.snapshot})) <= 32768`,
    ),
    check("planning_briefs_revision_positive", sql`${t.revision} >= 1`),
    check(
      "planning_briefs_source_version_positive",
      sql`${t.sourceCampaignVersion} >= 1`,
    ),
    check("planning_briefs_schema_version", sql`${t.schemaVersion} = 1`),
    check(
      "planning_briefs_brand_snapshot_identity",
      sql`(${t.brandSnapshot} IS NULL AND ${t.brandSnapshotHash} IS NULL AND ${t.brandKnowledgeRevision} IS NULL) OR (${t.brandSnapshot} IS NOT NULL AND ${t.brandSnapshotHash} IS NOT NULL AND ${t.brandKnowledgeRevision} IS NOT NULL AND ${t.brandSnapshotHash} ~ '^[0-9a-f]{64}$' AND ${t.brandKnowledgeRevision} >= 0)`,
    ),
    check(
      "planning_briefs_brand_snapshot_size",
      sql`${t.brandSnapshot} IS NULL OR octet_length(planning_canonical_jsonb(${t.brandSnapshot})) <= 2097152`,
    ),
    foreignKey({
      name: "planning_briefs_campaign_fk",
      columns: [t.campaignId, t.workspaceId],
      foreignColumns: [planningCampaigns.id, planningCampaigns.workspaceId],
    }),
  ],
);

export const planningBriefEvents = pgTable(
  "planning_brief_events",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    briefId: uuid("brief_id").notNull(),
    kind: varchar("kind", { length: 16 }).notNull(),
    actorId: uuid("actor_id").notNull(),
    campaignVersion: integer("campaign_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.workspaceId] }),
    uniqueIndex("planning_brief_event_kind_unique").on(
      t.workspaceId,
      t.briefId,
      t.kind,
    ),
    check(
      "planning_brief_event_kind_check",
      sql`${t.kind} IN ('submitted','approved','superseded','archived')`,
    ),
    foreignKey({
      name: "planning_brief_events_brief_fk",
      columns: [t.briefId, t.workspaceId],
      foreignColumns: [planningBriefs.id, planningBriefs.workspaceId],
    }),
  ],
);

export const planningThreads = pgTable(
  "planning_threads",
  {
    ...root(),
    title: varchar("title", { length: 120 }).notNull(),
    campaignId: uuid("campaign_id"),
    nextSequence: bigint("next_sequence", { mode: "number" })
      .default(1)
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.workspaceId] }),
    index("planning_threads_workspace_created_idx").on(
      t.workspaceId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    check("planning_threads_sequence_positive", sql`${t.nextSequence} >= 1`),
    check("planning_threads_version_positive", sql`${t.version} >= 1`),
    foreignKey({
      name: "planning_threads_campaign_fk",
      columns: [t.campaignId, t.workspaceId],
      foreignColumns: [planningCampaigns.id, planningCampaigns.workspaceId],
    }),
  ],
);

export const planningRequests = pgTable(
  "planning_requests",
  {
    ...root(),
    actorId: uuid("actor_id").notNull(),
    kind: varchar("kind", { length: 24 }).notNull(),
    threadId: uuid("thread_id"),
    audienceId: uuid("audience_id"),
    state: varchar("state", { length: 16 }).notNull(),
    attempt: integer("attempt").default(1).notNull(),
    input: jsonb("input").notNull(),
    inputHash: varchar("input_hash", { length: 64 }).notNull(),
    contextVersions: jsonb("context_versions"),
    brandSnapshot: jsonb("brand_snapshot"),
    brandSnapshotHash: varchar("brand_snapshot_hash", { length: 64 }),
    brandKnowledgeRevision: integer("brand_knowledge_revision"),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
    errorCode: varchar("error_code", { length: 64 }),
    providerOperationId: varchar("provider_operation_id", { length: 200 }),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.workspaceId] }),
    index("planning_requests_recovery_idx").on(
      t.state,
      t.nextAttemptAt,
      t.leaseExpiresAt,
    ),
    index("planning_requests_workspace_created_idx").on(
      t.workspaceId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    check(
      "planning_requests_state_check",
      sql`${t.state} IN ('pending','running','succeeded','failed','unavailable','denied','cancelled')`,
    ),
    check(
      "planning_requests_kind_check",
      sql`${t.kind} IN ('chat','angle_suggestion')`,
    ),
    check(
      "planning_requests_input_size",
      sql`octet_length(planning_canonical_jsonb(${t.input})) <= 32768`,
    ),
    check(
      "planning_requests_brand_snapshot_identity",
      sql`(${t.brandSnapshot} IS NULL AND ${t.brandSnapshotHash} IS NULL AND ${t.brandKnowledgeRevision} IS NULL) OR (${t.brandSnapshot} IS NOT NULL AND ${t.brandSnapshotHash} IS NOT NULL AND ${t.brandKnowledgeRevision} IS NOT NULL AND ${t.brandSnapshotHash} ~ '^[0-9a-f]{64}$' AND ${t.brandKnowledgeRevision} >= 0)`,
    ),
    check(
      "planning_requests_brand_snapshot_size",
      sql`${t.brandSnapshot} IS NULL OR octet_length(planning_canonical_jsonb(${t.brandSnapshot})) <= 2097152`,
    ),
    check(
      "planning_requests_attempt_positive",
      sql`${t.attempt} BETWEEN 1 AND 3`,
    ),
    check("planning_requests_version_positive", sql`${t.version} >= 1`),
    foreignKey({
      name: "planning_requests_thread_fk",
      columns: [t.threadId, t.workspaceId],
      foreignColumns: [planningThreads.id, planningThreads.workspaceId],
    }),
  ],
);

export const planningMessages = pgTable(
  "planning_messages",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    threadId: uuid("thread_id").notNull(),
    sequence: bigint("sequence", { mode: "number" }).notNull(),
    role: varchar("role", { length: 12 }).notNull(),
    text: varchar("text", { length: 16000 }).notNull(),
    intent: varchar("intent", { length: 16 }).notNull(),
    requestId: uuid("request_id"),
    replyToMessageId: uuid("reply_to_message_id"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.workspaceId] }),
    uniqueIndex("planning_messages_sequence_unique").on(
      t.workspaceId,
      t.threadId,
      t.sequence,
    ),
    check(
      "planning_messages_role_check",
      sql`${t.role} IN ('user','assistant')`,
    ),
    check(
      "planning_messages_intent_check",
      sql`${t.intent} IN ('general','campaign','image','video','script')`,
    ),
    check("planning_messages_sequence_positive", sql`${t.sequence} >= 1`),
    check("planning_messages_text_nonempty", sql`length(btrim(${t.text})) > 0`),
    foreignKey({
      name: "planning_messages_thread_fk",
      columns: [t.threadId, t.workspaceId],
      foreignColumns: [planningThreads.id, planningThreads.workspaceId],
    }),
    foreignKey({
      name: "planning_messages_request_fk",
      columns: [t.requestId, t.workspaceId],
      foreignColumns: [planningRequests.id, planningRequests.workspaceId],
    }),
    foreignKey({
      name: "planning_messages_reply_fk",
      columns: [t.replyToMessageId, t.workspaceId],
      foreignColumns: [t.id, t.workspaceId],
    }),
  ],
);

export const planningMessageMedia = pgTable(
  "planning_message_media",
  {
    workspaceId: uuid("workspace_id").notNull(),
    messageId: uuid("message_id").notNull(),
    mediaId: uuid("media_id").notNull(),
    position: integer("position").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.messageId, t.mediaId] }),
    uniqueIndex("planning_message_media_position_unique").on(
      t.workspaceId,
      t.messageId,
      t.position,
    ),
    check(
      "planning_message_media_position_check",
      sql`${t.position} BETWEEN 0 AND 9`,
    ),
    foreignKey({
      name: "planning_message_media_message_fk",
      columns: [t.messageId, t.workspaceId],
      foreignColumns: [planningMessages.id, planningMessages.workspaceId],
    }),
  ],
);

export const planningAttempts = pgTable(
  "planning_request_attempts",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    requestId: uuid("request_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    leaseToken: uuid("lease_token").notNull(),
    phase: varchar("phase", { length: 24 }).notNull(),
    dispatchMarkedAt: timestamp("dispatch_marked_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    remoteOperationId: varchar("remote_operation_id", { length: 200 }),
    safeEvidence: varchar("safe_evidence", { length: 500 }),
    billingReservationId: varchar("billing_reservation_id", { length: 200 }),
    settlementState: varchar("settlement_state", { length: 24 })
      .default("not_reserved")
      .notNull(),
    deliveryReference: varchar("delivery_reference", { length: 200 }),
    billableUnits: numeric("billable_units", { precision: 18, scale: 6 }),
    validatedOutput: jsonb("validated_output"),
    brandSnapshot: jsonb("brand_snapshot"),
    brandSnapshotHash: varchar("brand_snapshot_hash", { length: 64 }),
    brandKnowledgeRevision: integer("brand_knowledge_revision"),
    startedAt: timestamp("started_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.workspaceId] }),
    uniqueIndex("planning_attempt_ordinal_unique").on(
      t.workspaceId,
      t.requestId,
      t.ordinal,
    ),
    check(
      "planning_attempt_phase_check",
      sql`${t.phase} IN ('prepared','dispatch_possible','completed','confirmed_no_execution','unknown')`,
    ),
    check(
      "planning_attempt_settlement_check",
      sql`${t.settlementState} IN ('not_reserved','reserved','capture_pending','captured','release_pending','released','unknown')`,
    ),
    check(
      "planning_attempt_validated_output_size",
      sql`${t.validatedOutput} IS NULL OR octet_length(planning_canonical_jsonb(${t.validatedOutput})) <= 32768`,
    ),
    check(
      "planning_attempt_brand_snapshot_identity",
      sql`(${t.brandSnapshot} IS NULL AND ${t.brandSnapshotHash} IS NULL AND ${t.brandKnowledgeRevision} IS NULL) OR (${t.brandSnapshot} IS NOT NULL AND ${t.brandSnapshotHash} IS NOT NULL AND ${t.brandKnowledgeRevision} IS NOT NULL AND ${t.brandSnapshotHash} ~ '^[0-9a-f]{64}$' AND ${t.brandKnowledgeRevision} >= 0)`,
    ),
    check(
      "planning_attempt_brand_snapshot_size",
      sql`${t.brandSnapshot} IS NULL OR octet_length(planning_canonical_jsonb(${t.brandSnapshot})) <= 2097152`,
    ),
    check(
      "planning_attempt_billable_units_nonnegative",
      sql`${t.billableUnits} IS NULL OR ${t.billableUnits} >= 0`,
    ),
    check("planning_attempt_ordinal_check", sql`${t.ordinal} BETWEEN 1 AND 3`),
    foreignKey({
      name: "planning_attempts_request_fk",
      columns: [t.requestId, t.workspaceId],
      foreignColumns: [planningRequests.id, planningRequests.workspaceId],
    }),
  ],
);

/** Durable Billing settlement commands, including safe retry/recovery leases. */
export const planningBillingSettlementOutbox = pgTable(
  "planning_billing_settlement_outbox",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    requestId: uuid("request_id").notNull(),
    attemptId: uuid("attempt_id").notNull(),
    reservationId: varchar("reservation_id", { length: 200 }).notNull(),
    action: varchar("action", { length: 16 }).notNull(),
    deliveryReference: varchar("delivery_reference", { length: 200 }),
    units: numeric("units", { precision: 18, scale: 6 }),
    reason: varchar("reason", { length: 120 }),
    idempotencyKey: varchar("idempotency_key", { length: 200 }).notNull(),
    state: varchar("state", { length: 16 }).default("pending").notNull(),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    attempts: integer("attempts").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.workspaceId] }),
    uniqueIndex("planning_billing_settlement_attempt_action_unique").on(
      t.workspaceId,
      t.attemptId,
      t.action,
    ),
    uniqueIndex("planning_billing_settlement_idempotency_unique").on(
      t.workspaceId,
      t.idempotencyKey,
    ),
    index("planning_billing_settlement_recovery_idx").on(
      t.state,
      t.leaseExpiresAt,
      t.createdAt,
    ),
    check(
      "planning_billing_settlement_action_check",
      sql`${t.action} IN ('capture','release','retain')`,
    ),
    check(
      "planning_billing_settlement_state_check",
      sql`${t.state} IN ('pending','running','succeeded','unknown')`,
    ),
    check(
      "planning_billing_settlement_attempts_check",
      sql`${t.attempts} >= 0`,
    ),
    check(
      "planning_billing_settlement_capture_evidence",
      sql`${t.action} <> 'capture' OR (${t.deliveryReference} IS NOT NULL AND ${t.units} IS NOT NULL AND ${t.units} >= 0)`,
    ),
    foreignKey({
      name: "planning_billing_settlement_attempt_fk",
      columns: [t.attemptId, t.workspaceId],
      foreignColumns: [planningAttempts.id, planningAttempts.workspaceId],
    }),
    foreignKey({
      name: "planning_billing_settlement_request_fk",
      columns: [t.requestId, t.workspaceId],
      foreignColumns: [planningRequests.id, planningRequests.workspaceId],
    }),
  ],
);

export const planningSuggestionResults = pgTable(
  "planning_suggestion_results",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    requestId: uuid("request_id").notNull(),
    suggestions: jsonb("suggestions").notNull(),
    adapterId: varchar("adapter_id", { length: 120 }).notNull(),
    modelId: varchar("model_id", { length: 120 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.workspaceId] }),
    uniqueIndex("planning_suggestion_request_unique").on(
      t.workspaceId,
      t.requestId,
    ),
    check(
      "planning_suggestions_size",
      sql`octet_length(planning_canonical_jsonb(${t.suggestions})) <= 32768`,
    ),
    foreignKey({
      name: "planning_suggestions_request_fk",
      columns: [t.requestId, t.workspaceId],
      foreignColumns: [planningRequests.id, planningRequests.workspaceId],
    }),
  ],
);

export const planningSuggestionAcceptances = pgTable(
  "planning_suggestion_acceptances",
  {
    workspaceId: uuid("workspace_id").notNull(),
    resultId: uuid("result_id").notNull(),
    suggestionIndex: integer("suggestion_index").notNull(),
    angleId: uuid("angle_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.resultId, t.suggestionIndex] }),
    check(
      "planning_suggestion_acceptance_index_check",
      sql`${t.suggestionIndex} BETWEEN 0 AND 4`,
    ),
    foreignKey({
      name: "planning_suggestion_acceptances_result_fk",
      columns: [t.resultId, t.workspaceId],
      foreignColumns: [
        planningSuggestionResults.id,
        planningSuggestionResults.workspaceId,
      ],
    }),
    foreignKey({
      name: "planning_suggestion_acceptances_angle_fk",
      columns: [t.angleId, t.workspaceId],
      foreignColumns: [planningAngles.id, planningAngles.workspaceId],
    }),
  ],
);

export const planningProposals = pgTable(
  "planning_proposals",
  {
    ...root(),
    threadId: uuid("thread_id").notNull(),
    requestId: uuid("request_id").notNull(),
    messageId: uuid("message_id").notNull(),
    draftPayload: jsonb("draft_payload").notNull(),
    schemaVersion: integer("schema_version").default(1).notNull(),
    state: varchar("state", { length: 16 }).default("proposed").notNull(),
    acceptedCampaignId: uuid("accepted_campaign_id"),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.workspaceId] }),
    check(
      "planning_proposals_payload_size",
      sql`octet_length(planning_canonical_jsonb(${t.draftPayload})) <= 32768`,
    ),
    check(
      "planning_proposals_state_check",
      sql`${t.state} IN ('proposed','accepted','rejected','superseded')`,
    ),
    foreignKey({
      name: "planning_proposals_thread_fk",
      columns: [t.threadId, t.workspaceId],
      foreignColumns: [planningThreads.id, planningThreads.workspaceId],
    }),
    foreignKey({
      name: "planning_proposals_request_fk",
      columns: [t.requestId, t.workspaceId],
      foreignColumns: [planningRequests.id, planningRequests.workspaceId],
    }),
    foreignKey({
      name: "planning_proposals_message_fk",
      columns: [t.messageId, t.workspaceId],
      foreignColumns: [planningMessages.id, planningMessages.workspaceId],
    }),
    foreignKey({
      name: "planning_proposals_campaign_fk",
      columns: [t.acceptedCampaignId, t.workspaceId],
      foreignColumns: [planningCampaigns.id, planningCampaigns.workspaceId],
    }),
    check("planning_proposals_schema_version", sql`${t.schemaVersion} = 1`),
    check("planning_proposals_version_positive", sql`${t.version} >= 1`),
  ],
);

export const planningPreferences = pgTable(
  "planning_preferences",
  {
    ...root(),
    people: varchar("people", { length: 12 }).default("anyone").notNull(),
    businessName: varchar("business_name", { length: 12 })
      .default("sometimes")
      .notNull(),
    influencers: varchar("influencers", { length: 12 })
      .default("sometimes")
      .notNull(),
    captionStyle: varchar("caption_style", { length: 16 })
      .default("classic")
      .notNull(),
    textStyles: jsonb("text_styles").default(sql`'[]'::jsonb`).notNull(),
    tiktokAiLabel: boolean("tiktok_ai_label").default(false).notNull(),
    warmedAdLabel: boolean("warmed_ad_label").default(false).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.workspaceId] }),
    uniqueIndex("planning_preferences_workspace_unique").on(t.workspaceId),
    check(
      "planning_preferences_people_check",
      sql`${t.people} IN ('anyone','women','men')`,
    ),
    check(
      "planning_preferences_business_name_check",
      sql`${t.businessName} IN ('never','sometimes','always')`,
    ),
    check(
      "planning_preferences_influencers_check",
      sql`${t.influencers} IN ('never','sometimes','often')`,
    ),
    check(
      "planning_preferences_caption_style_check",
      sql`${t.captionStyle} IN ('classic','outline','yellow_pop','headline','off')`,
    ),
    check(
      "planning_preferences_text_styles_check",
      sql`jsonb_typeof(${t.textStyles})='array' AND jsonb_array_length(${t.textStyles})<=7 AND ${t.textStyles} <@ '["tiktok_classic","bold_impact","snapchat","white_box","yellow_pop","clean_karaoke","script_playful"]'::jsonb`,
    ),
    check("planning_preferences_version_positive", sql`${t.version} >= 1`),
  ],
);

export const planningRelayPolicies = pgTable(
  "planning_relay_policies",
  {
    workspaceId: uuid("workspace_id").notNull(),
    place: varchar("place", { length: 24 }).notNull(),
    enabled: boolean("enabled").default(false).notNull(),
    dailyLimit: integer("daily_limit").default(1).notNull(),
    version: integer("version").default(1).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedBy: uuid("updated_by").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.place] }),
    check(
      "planning_relay_policy_place_check",
      sql`${t.place} IN ('tiktok_direct','tiktok_inbox','instagram','youtube','warmed_tiktok','warmed_instagram','linkedin')`,
    ),
    check(
      "planning_relay_policy_daily_limit_check",
      sql`${t.dailyLimit} BETWEEN 1 AND 10`,
    ),
    check("planning_relay_policy_version_positive", sql`${t.version} >= 1`),
  ],
);

export const planningIdempotency = pgTable(
  "planning_idempotency",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    operation: varchar("operation", { length: 100 }).notNull(),
    key: uuid("key").notNull(),
    inputHash: varchar("input_hash", { length: 64 }).notNull(),
    result: jsonb("result"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.workspaceId] }),
    uniqueIndex("planning_idempotency_request_unique").on(
      t.workspaceId,
      t.actorId,
      t.operation,
      t.key,
    ),
  ],
);

export const planningRecommendationReceipts = pgTable(
  "planning_recommendation_receipts",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    requestKey: uuid("request_key").notNull(),
    inputHash: varchar("input_hash", { length: 64 }).notNull(),
    recommendationId: uuid("recommendation_id").notNull(),
    sourceVersion: varchar("source_version", { length: 120 }).notNull(),
    campaignId: uuid("campaign_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.workspaceId] }),
    uniqueIndex("planning_recommendation_request_unique").on(
      t.workspaceId,
      t.requestKey,
    ),
    foreignKey({
      name: "planning_recommendation_campaign_fk",
      columns: [t.campaignId, t.workspaceId],
      foreignColumns: [planningCampaigns.id, planningCampaigns.workspaceId],
    }),
  ],
);

export * from "./research-use-schema";
