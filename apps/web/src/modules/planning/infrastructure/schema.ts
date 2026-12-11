import { sql as paritySql, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  integer,
  jsonb,
  numeric,
  type PgTableExtraConfigValue as ParityExtraConfig,
  type PgTableWithColumns,
  check as parityCheck,
  foreignKey as parityForeignKey,
  index as parityIndex,
  primaryKey as parityPrimaryKey,
  unique as parityUnique,
  uniqueIndex as parityUniqueIndex,
  pgTable,
  timestamp,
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
    researchEpoch: AnyPgColumn;
    researchEpochTransactionId: AnyPgColumn;
    state: AnyPgColumn;
    reviewBriefId: AnyPgColumn;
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
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "planning_objectives_pkey",
      columns: [t.id, t.workspaceId],
    }),
    parityCheck(
      "planning_objectives_text_check",
      paritySql.raw("length(btrim(text::text)) > 0"),
    ),
    parityCheck(
      "planning_objectives_version_check",
      paritySql.raw("version >= 1"),
    ),
    parityUnique("planning_objectives_workspace_id_key").on(t.workspaceId),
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
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "planning_angles_pkey",
      columns: [t.id, t.workspaceId],
    }),
    parityCheck(
      "planning_angles_provenance_check",
      paritySql.raw(
        "provenance::text = ANY (ARRAY['manual'::character varying, 'provider'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "planning_angles_request_fk",
      columns: [t.requestId, t.workspaceId],
      foreignColumns: [planningRequests.id, planningRequests.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "planning_angles_version_positive",
      paritySql.raw("version >= 1"),
    ),
    parityUniqueIndex("planning_angles_active_name_unique")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("audience_id"),
        paritySql.raw("normalized_name"),
      )
      .where(paritySql.raw("archived_at IS NULL")),
    parityIndex("planning_angles_audience_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("audience_id"),
      paritySql.raw("created_at DESC"),
      paritySql.raw("id DESC"),
    ),
  ],
);

export const planningCampaigns: PlanningCampaignTable = pgTable(
  "planning_campaigns",
  {
    ...root(),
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
    researchEpoch: integer("research_epoch").default(0).notNull(),
    researchEpochTransactionId: bigint("research_epoch_transaction_id", {
      mode: "bigint",
    }),
    reviewBriefId: uuid("review_brief_id"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "planning_campaign_research_epoch_ck",
      sql`${t.researchEpoch}>=0`,
    ),
    parityForeignKey({
      name: "planning_campaign_current_brief_fk",
      columns: [t.reviewBriefId, t.workspaceId, t.id],
      foreignColumns: [
        planningBriefs.id,
        planningBriefs.workspaceId,
        planningBriefs.campaignId,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "planning_campaigns_channel_check",
      paritySql.raw(
        "channel IS NULL OR (channel::text = ANY (ARRAY['organic'::character varying, 'paid'::character varying, 'both'::character varying]::text[]))",
      ),
    ),
    parityCheck(
      "planning_campaigns_current_step_check",
      paritySql.raw("current_step >= 1 AND current_step <= 5"),
    ),
    parityCheck(
      "planning_campaigns_format_check",
      paritySql.raw(
        "format IS NULL OR (format::text = ANY (ARRAY['mix'::character varying, 'video'::character varying, 'slideshow'::character varying]::text[]))",
      ),
    ),
    parityCheck(
      "planning_campaigns_pace_check",
      paritySql.raw(
        "pace IS NULL OR (pace::text = ANY (ARRAY['daily'::character varying, 'twice_daily'::character varying, 'three_weekly'::character varying]::text[]))",
      ),
    ),
    parityPrimaryKey({
      name: "planning_campaigns_pkey",
      columns: [t.id, t.workspaceId],
    }),
    parityCheck(
      "planning_campaigns_review_completeness",
      paritySql.raw(
        "(state::text <> ALL (ARRAY['review'::character varying, 'approved'::character varying]::text[])) OR audience_id IS NOT NULL AND objective_text IS NOT NULL AND channel IS NOT NULL AND format IS NOT NULL AND pace IS NOT NULL AND spoken_captions IS NOT NULL",
      ),
    ),
    parityCheck(
      "planning_campaigns_state_check",
      paritySql.raw(
        "state::text = ANY (ARRAY['draft'::character varying, 'review'::character varying, 'approved'::character varying, 'archived'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "planning_campaigns_version_check",
      paritySql.raw("version >= 1"),
    ),
    parityIndex("planning_campaigns_workspace_created_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("created_at DESC"),
      paritySql.raw("id DESC"),
    ),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "planning_campaign_angles_angle_id_workspace_id_fkey",
      columns: [t.angleId, t.workspaceId],
      foreignColumns: [planningAngles.id, planningAngles.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "planning_campaign_angles_campaign_id_workspace_id_fkey",
      columns: [t.campaignId, t.workspaceId],
      foreignColumns: [planningCampaigns.id, planningCampaigns.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "planning_campaign_angles_pkey",
      columns: [t.workspaceId, t.campaignId, t.angleId],
    }),
    parityCheck(
      "planning_campaign_angles_position_check",
      paritySql.raw('"position" >= 0 AND "position" <= 49'),
    ),
    parityUnique(
      "planning_campaign_angles_workspace_id_campaign_id_position_key",
    ).on(t.workspaceId, t.campaignId, t.position),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "planning_campaign_accounts_campaign_id_workspace_id_fkey",
      columns: [t.campaignId, t.workspaceId],
      foreignColumns: [planningCampaigns.id, planningCampaigns.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "planning_campaign_accounts_kind_check",
      paritySql.raw(
        "kind::text = ANY (ARRAY['organic'::character varying, 'paid'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "planning_campaign_accounts_pkey",
      columns: [t.workspaceId, t.campaignId, t.kind, t.accountId],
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "planning_briefs_brand_snapshot_identity",
      paritySql.raw(
        "brand_snapshot IS NULL AND brand_snapshot_hash IS NULL AND brand_knowledge_revision IS NULL OR brand_snapshot IS NOT NULL AND brand_snapshot_hash IS NOT NULL AND brand_snapshot_hash::text ~ '^[0-9a-f]{64}$'::text AND brand_knowledge_revision IS NOT NULL AND brand_knowledge_revision >= 0",
      ),
    ),
    parityCheck(
      "planning_briefs_brand_snapshot_size",
      paritySql.raw(
        "brand_snapshot IS NULL OR octet_length(planning_canonical_jsonb(brand_snapshot)) <= 2097152",
      ),
    ),
    parityForeignKey({
      name: "planning_briefs_campaign_id_workspace_id_fkey",
      columns: [t.campaignId, t.workspaceId],
      foreignColumns: [planningCampaigns.id, planningCampaigns.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique("planning_briefs_campaign_identity_unique").on(
      t.id,
      t.workspaceId,
      t.campaignId,
    ),
    parityPrimaryKey({
      name: "planning_briefs_pkey",
      columns: [t.id, t.workspaceId],
    }),
    parityCheck(
      "planning_briefs_revision_check",
      paritySql.raw("revision >= 1"),
    ),
    parityCheck(
      "planning_briefs_schema_version_check",
      paritySql.raw("schema_version = 1"),
    ),
    parityCheck(
      "planning_briefs_snapshot_check",
      paritySql.raw(
        "octet_length(planning_canonical_jsonb(snapshot)) <= 32768",
      ),
    ),
    parityCheck(
      "planning_briefs_source_campaign_version_check",
      paritySql.raw("source_campaign_version >= 1"),
    ),
    parityCheck(
      "planning_briefs_source_version_positive",
      paritySql.raw("source_campaign_version >= 1"),
    ),
    parityUnique("planning_briefs_workspace_id_campaign_id_revision_key").on(
      t.workspaceId,
      t.campaignId,
      t.revision,
    ),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "planning_brief_events_brief_id_workspace_id_fkey",
      columns: [t.briefId, t.workspaceId],
      foreignColumns: [planningBriefs.id, planningBriefs.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "planning_brief_events_kind_check",
      paritySql.raw(
        "kind::text = ANY (ARRAY['submitted'::character varying, 'approved'::character varying, 'superseded'::character varying, 'archived'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "planning_brief_events_pkey",
      columns: [t.id, t.workspaceId],
    }),
    parityUnique("planning_brief_events_workspace_id_brief_id_kind_key").on(
      t.workspaceId,
      t.briefId,
      t.kind,
    ),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "planning_threads_campaign_id_workspace_id_fkey",
      columns: [t.campaignId, t.workspaceId],
      foreignColumns: [planningCampaigns.id, planningCampaigns.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "planning_threads_next_sequence_check",
      paritySql.raw("next_sequence >= 1"),
    ),
    parityPrimaryKey({
      name: "planning_threads_pkey",
      columns: [t.id, t.workspaceId],
    }),
    parityCheck(
      "planning_threads_version_positive",
      paritySql.raw("version >= 1"),
    ),
    parityIndex("planning_threads_workspace_created_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("created_at DESC"),
      paritySql.raw("id DESC"),
    ),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "planning_requests_attempt_check",
      paritySql.raw("attempt >= 1 AND attempt <= 3"),
    ),
    parityCheck(
      "planning_requests_brand_snapshot_identity",
      paritySql.raw(
        "brand_snapshot IS NULL AND brand_snapshot_hash IS NULL AND brand_knowledge_revision IS NULL OR brand_snapshot IS NOT NULL AND brand_snapshot_hash IS NOT NULL AND brand_snapshot_hash::text ~ '^[0-9a-f]{64}$'::text AND brand_knowledge_revision IS NOT NULL AND brand_knowledge_revision >= 0",
      ),
    ),
    parityCheck(
      "planning_requests_brand_snapshot_size",
      paritySql.raw(
        "brand_snapshot IS NULL OR octet_length(planning_canonical_jsonb(brand_snapshot)) <= 2097152",
      ),
    ),
    parityCheck(
      "planning_requests_input_check",
      paritySql.raw("octet_length(planning_canonical_jsonb(input)) <= 32768"),
    ),
    parityCheck(
      "planning_requests_kind_check",
      paritySql.raw(
        "kind::text = ANY (ARRAY['chat'::character varying, 'angle_suggestion'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "planning_requests_pkey",
      columns: [t.id, t.workspaceId],
    }),
    parityCheck(
      "planning_requests_state_check",
      paritySql.raw(
        "state::text = ANY (ARRAY['pending'::character varying, 'running'::character varying, 'succeeded'::character varying, 'failed'::character varying, 'unavailable'::character varying, 'denied'::character varying, 'cancelled'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "planning_requests_thread_id_workspace_id_fkey",
      columns: [t.threadId, t.workspaceId],
      foreignColumns: [planningThreads.id, planningThreads.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "planning_requests_version_positive",
      paritySql.raw("version >= 1"),
    ),
    parityIndex("planning_requests_recovery_idx").using(
      "btree",
      paritySql.raw("state"),
      paritySql.raw("next_attempt_at"),
      paritySql.raw("lease_expires_at"),
    ),
    parityIndex("planning_requests_workspace_created_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("created_at DESC"),
      paritySql.raw("id DESC"),
    ),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "planning_messages_intent_check",
      paritySql.raw(
        "intent::text = ANY (ARRAY['general'::character varying, 'campaign'::character varying, 'image'::character varying, 'video'::character varying, 'script'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "planning_messages_pkey",
      columns: [t.id, t.workspaceId],
    }),
    parityForeignKey({
      name: "planning_messages_reply_fk",
      columns: [t.replyToMessageId, t.workspaceId],
      foreignColumns: [planningMessages.id, planningMessages.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "planning_messages_request_fk",
      columns: [t.requestId, t.workspaceId],
      foreignColumns: [planningRequests.id, planningRequests.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "planning_messages_role_check",
      paritySql.raw(
        "role::text = ANY (ARRAY['user'::character varying, 'assistant'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "planning_messages_sequence_check",
      paritySql.raw("sequence >= 1"),
    ),
    parityCheck(
      "planning_messages_text_check",
      paritySql.raw("length(btrim(text::text)) > 0"),
    ),
    parityForeignKey({
      name: "planning_messages_thread_fk",
      columns: [t.threadId, t.workspaceId],
      foreignColumns: [planningThreads.id, planningThreads.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique("planning_messages_workspace_id_thread_id_sequence_key").on(
      t.workspaceId,
      t.threadId,
      t.sequence,
    ),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "planning_message_media_message_id_workspace_id_fkey",
      columns: [t.messageId, t.workspaceId],
      foreignColumns: [planningMessages.id, planningMessages.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "planning_message_media_pkey",
      columns: [t.workspaceId, t.messageId, t.mediaId],
    }),
    parityCheck(
      "planning_message_media_position_check",
      paritySql.raw('"position" >= 0 AND "position" <= 9'),
    ),
    parityUnique(
      "planning_message_media_workspace_id_message_id_position_key",
    ).on(t.workspaceId, t.messageId, t.position),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "planning_attempt_brand_snapshot_identity",
      paritySql.raw(
        "brand_snapshot IS NULL AND brand_snapshot_hash IS NULL AND brand_knowledge_revision IS NULL OR brand_snapshot IS NOT NULL AND brand_snapshot_hash IS NOT NULL AND brand_snapshot_hash::text ~ '^[0-9a-f]{64}$'::text AND brand_knowledge_revision IS NOT NULL AND brand_knowledge_revision >= 0",
      ),
    ),
    parityCheck(
      "planning_attempt_brand_snapshot_size",
      paritySql.raw(
        "brand_snapshot IS NULL OR octet_length(planning_canonical_jsonb(brand_snapshot)) <= 2097152",
      ),
    ),
    parityCheck(
      "planning_attempt_validated_output_size",
      paritySql.raw(
        "validated_output IS NULL OR octet_length(planning_canonical_jsonb(validated_output)) <= 32768",
      ),
    ),
    parityCheck(
      "planning_request_attempts_billable_units_check",
      paritySql.raw("billable_units IS NULL OR billable_units >= 0::numeric"),
    ),
    parityCheck(
      "planning_request_attempts_ordinal_check",
      paritySql.raw("ordinal >= 1 AND ordinal <= 3"),
    ),
    parityCheck(
      "planning_request_attempts_phase_check",
      paritySql.raw(
        "phase::text = ANY (ARRAY['prepared'::character varying, 'dispatch_possible'::character varying, 'completed'::character varying, 'confirmed_no_execution'::character varying, 'unknown'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "planning_request_attempts_pkey",
      columns: [t.id, t.workspaceId],
    }),
    parityForeignKey({
      name: "planning_request_attempts_request_id_workspace_id_fkey",
      columns: [t.requestId, t.workspaceId],
      foreignColumns: [planningRequests.id, planningRequests.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "planning_request_attempts_settlement_state_check",
      paritySql.raw(
        "settlement_state::text = ANY (ARRAY['not_reserved'::character varying, 'reserved'::character varying, 'capture_pending'::character varying, 'captured'::character varying, 'release_pending'::character varying, 'released'::character varying, 'unknown'::character varying]::text[])",
      ),
    ),
    parityUnique(
      "planning_request_attempts_workspace_id_request_id_ordinal_key",
    ).on(t.workspaceId, t.requestId, t.ordinal),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "planning_billing_settlement_action_check",
      paritySql.raw(
        "action::text = ANY (ARRAY['capture'::character varying, 'release'::character varying, 'retain'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "planning_billing_settlement_attempt_fk",
      columns: [t.attemptId, t.workspaceId],
      foreignColumns: [planningAttempts.id, planningAttempts.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "planning_billing_settlement_attempts_check",
      paritySql.raw("attempts >= 0"),
    ),
    parityCheck(
      "planning_billing_settlement_capture_evidence",
      paritySql.raw(
        "action::text <> 'capture'::text OR delivery_reference IS NOT NULL AND units IS NOT NULL AND units >= 0::numeric",
      ),
    ),
    parityPrimaryKey({
      name: "planning_billing_settlement_outbox_pkey",
      columns: [t.id, t.workspaceId],
    }),
    parityForeignKey({
      name: "planning_billing_settlement_request_fk",
      columns: [t.requestId, t.workspaceId],
      foreignColumns: [planningRequests.id, planningRequests.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "planning_billing_settlement_state_check",
      paritySql.raw(
        "state::text = ANY (ARRAY['pending'::character varying, 'running'::character varying, 'succeeded'::character varying, 'unknown'::character varying]::text[])",
      ),
    ),
    parityUniqueIndex(
      "planning_billing_settlement_attempt_action_unique",
    ).using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("attempt_id"),
      paritySql.raw("action"),
    ),
    parityUniqueIndex("planning_billing_settlement_idempotency_unique").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("idempotency_key"),
    ),
    parityIndex("planning_billing_settlement_recovery_idx").using(
      "btree",
      paritySql.raw("state"),
      paritySql.raw("lease_expires_at"),
      paritySql.raw("created_at"),
    ),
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
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "planning_suggestion_results_pkey",
      columns: [t.id, t.workspaceId],
    }),
    parityForeignKey({
      name: "planning_suggestion_results_request_id_workspace_id_fkey",
      columns: [t.requestId, t.workspaceId],
      foreignColumns: [planningRequests.id, planningRequests.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "planning_suggestion_results_suggestions_check",
      paritySql.raw(
        "octet_length(planning_canonical_jsonb(suggestions)) <= 32768",
      ),
    ),
    parityUnique("planning_suggestion_results_workspace_id_request_id_key").on(
      t.workspaceId,
      t.requestId,
    ),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "planning_suggestion_acceptances_angle_id_workspace_id_fkey",
      columns: [t.angleId, t.workspaceId],
      foreignColumns: [planningAngles.id, planningAngles.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "planning_suggestion_acceptances_pkey",
      columns: [t.workspaceId, t.resultId, t.suggestionIndex],
    }),
    parityForeignKey({
      name: "planning_suggestion_acceptances_result_id_workspace_id_fkey",
      columns: [t.resultId, t.workspaceId],
      foreignColumns: [
        planningSuggestionResults.id,
        planningSuggestionResults.workspaceId,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "planning_suggestion_acceptances_suggestion_index_check",
      paritySql.raw("suggestion_index >= 0 AND suggestion_index <= 4"),
    ),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "planning_proposals_accepted_campaign_id_workspace_id_fkey",
      columns: [t.acceptedCampaignId, t.workspaceId],
      foreignColumns: [planningCampaigns.id, planningCampaigns.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "planning_proposals_draft_payload_check",
      paritySql.raw(
        "octet_length(planning_canonical_jsonb(draft_payload)) <= 32768",
      ),
    ),
    parityForeignKey({
      name: "planning_proposals_message_id_workspace_id_fkey",
      columns: [t.messageId, t.workspaceId],
      foreignColumns: [planningMessages.id, planningMessages.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "planning_proposals_pkey",
      columns: [t.id, t.workspaceId],
    }),
    parityForeignKey({
      name: "planning_proposals_request_id_workspace_id_fkey",
      columns: [t.requestId, t.workspaceId],
      foreignColumns: [planningRequests.id, planningRequests.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "planning_proposals_schema_version_check",
      paritySql.raw("schema_version = 1"),
    ),
    parityCheck(
      "planning_proposals_state_check",
      paritySql.raw(
        "state::text = ANY (ARRAY['proposed'::character varying, 'accepted'::character varying, 'rejected'::character varying, 'superseded'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "planning_proposals_thread_id_workspace_id_fkey",
      columns: [t.threadId, t.workspaceId],
      foreignColumns: [planningThreads.id, planningThreads.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "planning_proposals_version_positive",
      paritySql.raw("version >= 1"),
    ),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "planning_preferences_business_name_check",
      paritySql.raw(
        "business_name::text = ANY (ARRAY['never'::character varying, 'sometimes'::character varying, 'always'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "planning_preferences_caption_style_check",
      paritySql.raw(
        "caption_style::text = ANY (ARRAY['classic'::character varying, 'outline'::character varying, 'yellow_pop'::character varying, 'headline'::character varying, 'off'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "planning_preferences_influencers_check",
      paritySql.raw(
        "influencers::text = ANY (ARRAY['never'::character varying, 'sometimes'::character varying, 'often'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "planning_preferences_people_check",
      paritySql.raw(
        "people::text = ANY (ARRAY['anyone'::character varying, 'women'::character varying, 'men'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "planning_preferences_pkey",
      columns: [t.id, t.workspaceId],
    }),
    parityCheck(
      "planning_preferences_text_styles_check",
      paritySql.raw(
        "jsonb_typeof(text_styles) = 'array'::text AND jsonb_array_length(text_styles) <= 7",
      ),
    ),
    parityCheck(
      "planning_preferences_text_styles_check1",
      paritySql.raw(
        'text_styles <@ \'["tiktok_classic", "bold_impact", "snapchat", "white_box", "yellow_pop", "clean_karaoke", "script_playful"]\'::jsonb',
      ),
    ),
    parityCheck(
      "planning_preferences_version_positive",
      paritySql.raw("version >= 1"),
    ),
    parityUnique("planning_preferences_workspace_id_key").on(t.workspaceId),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "planning_relay_policies_daily_limit_check",
      paritySql.raw("daily_limit >= 1 AND daily_limit <= 10"),
    ),
    parityPrimaryKey({
      name: "planning_relay_policies_pkey",
      columns: [t.workspaceId, t.place],
    }),
    parityCheck(
      "planning_relay_policies_place_check",
      paritySql.raw(
        "place::text = ANY (ARRAY['tiktok_direct'::character varying, 'tiktok_inbox'::character varying, 'instagram'::character varying, 'youtube'::character varying, 'warmed_tiktok'::character varying, 'warmed_instagram'::character varying, 'linkedin'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "planning_relay_policy_version_positive",
      paritySql.raw("version >= 1"),
    ),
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
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "planning_idempotency_pkey",
      columns: [t.id, t.workspaceId],
    }),
    parityUnique(
      "planning_idempotency_workspace_id_actor_id_operation_key_key",
    ).on(t.workspaceId, t.actorId, t.operation, t.key),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "planning_recommendation_receipts_campaign_id_workspace_id_fkey",
      columns: [t.campaignId, t.workspaceId],
      foreignColumns: [planningCampaigns.id, planningCampaigns.workspaceId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "planning_recommendation_receipts_pkey",
      columns: [t.id, t.workspaceId],
    }),
    parityUnique(
      "planning_recommendation_receipts_workspace_id_request_key_key",
    ).on(t.workspaceId, t.requestKey),
  ],
);

export * from "./research-use-schema";
