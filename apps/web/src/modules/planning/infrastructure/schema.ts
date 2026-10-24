import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

const root = (name: string) => ({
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

export const planningObjectives = pgTable(
  "planning_objectives",
  {
    ...root("planning_objectives"),
    text: varchar("text", { length: 2000 }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.workspaceId] }),
    uniqueIndex("planning_objectives_workspace_unique").on(t.workspaceId),
    check("planning_objectives_version_positive", sql`${t.version} >= 1`),
  ],
);

export const planningAngles = pgTable(
  "planning_angles",
  {
    ...root("planning_angles"),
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
      t.createdAt,
      t.id,
    ),
    check(
      "planning_angles_provenance_check",
      sql`${t.provenance} IN ('manual','provider')`,
    ),
  ],
);

export const planningCampaigns = pgTable(
  "planning_campaigns",
  {
    ...root("planning_campaigns"),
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
    primaryKey({ columns: [t.id, t.workspaceId] }),
    index("planning_campaigns_workspace_created_idx").on(
      t.workspaceId,
      t.createdAt,
      t.id,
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
  ],
);

export const planningBriefs = pgTable(
  "planning_briefs",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    revision: integer("revision").notNull(),
    sourceCampaignVersion: integer("source_campaign_version").notNull(),
    schemaVersion: integer("schema_version").default(1).notNull(),
    snapshot: jsonb("snapshot").notNull(),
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
    check(
      "planning_briefs_snapshot_size",
      sql`octet_length(${t.snapshot}::text) <= 32768`,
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
  ],
);

export const planningThreads = pgTable(
  "planning_threads",
  {
    ...root("planning_threads"),
    title: varchar("title", { length: 120 }).notNull(),
    campaignId: uuid("campaign_id"),
    nextSequence: integer("next_sequence").default(1).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.workspaceId] }),
    index("planning_threads_workspace_created_idx").on(
      t.workspaceId,
      t.createdAt,
      t.id,
    ),
  ],
);

export const planningRequests = pgTable(
  "planning_requests",
  {
    ...root("planning_requests"),
    actorId: uuid("actor_id").notNull(),
    kind: varchar("kind", { length: 24 }).notNull(),
    threadId: uuid("thread_id"),
    audienceId: uuid("audience_id"),
    state: varchar("state", { length: 16 }).notNull(),
    attempt: integer("attempt").default(1).notNull(),
    input: jsonb("input").notNull(),
    inputHash: varchar("input_hash", { length: 64 }).notNull(),
    contextVersions: jsonb("context_versions"),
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
      t.createdAt,
      t.id,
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
      sql`octet_length(${t.input}::text) <= 32768`,
    ),
  ],
);

export const planningMessages = pgTable(
  "planning_messages",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    threadId: uuid("thread_id").notNull(),
    sequence: integer("sequence").notNull(),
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
      sql`octet_length(${t.suggestions}::text) <= 32768`,
    ),
  ],
);

export const planningProposals = pgTable(
  "planning_proposals",
  {
    ...root("planning_proposals"),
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
      sql`octet_length(${t.draftPayload}::text) <= 32768`,
    ),
    check(
      "planning_proposals_state_check",
      sql`${t.state} IN ('proposed','accepted','rejected','superseded')`,
    ),
  ],
);

export const planningPreferences = pgTable(
  "planning_preferences",
  {
    ...root("planning_preferences"),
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
    tiktokAiLabel: boolean("tiktok_ai_label").default(true).notNull(),
    warmedAdLabel: boolean("warmed_ad_label").default(true).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.workspaceId] }),
    uniqueIndex("planning_preferences_workspace_unique").on(t.workspaceId),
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
  ],
);
