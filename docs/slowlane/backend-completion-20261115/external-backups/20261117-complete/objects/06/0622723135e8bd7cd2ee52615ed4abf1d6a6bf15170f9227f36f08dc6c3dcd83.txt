import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

const audit = () => ({
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const performanceSources = pgTable(
  "performance_sources",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    sourceKey: varchar("source_key", { length: 200 }).notNull(),
    provider: varchar("provider", { length: 32 }).notNull(),
    upstreamAccountId: uuid("upstream_account_id"),
    tokenNamespaceId: uuid("token_namespace_id"),
    fetchGeneration: bigint("fetch_generation", { mode: "number" })
      .default(0)
      .notNull(),
    state: varchar("state", { length: 24 }).default("unavailable").notNull(),
    metricDefinitionVersion: varchar("metric_definition_version", {
      length: 100,
    }),
    capabilities: jsonb("capabilities")
      .$type<{ metrics?: string[]; filters?: string[] }>()
      .default({})
      .notNull(),
    ...audit(),
  },
  (table) => [
    unique("performance_sources_workspace_id_id_unique").on(
      table.workspaceId,
      table.id,
    ),
    unique("performance_sources_workspace_source_key_unique").on(
      table.workspaceId,
      table.sourceKey,
    ),
    index("performance_sources_workspace_state_idx").on(
      table.workspaceId,
      table.state,
    ),
  ],
);

export const performanceAttributionConsent = pgTable(
  "performance_attribution_consent",
  {
    workspaceId: uuid("workspace_id").primaryKey(),
    enabled: boolean("enabled").default(false).notNull(),
    generation: bigint("generation", { mode: "number" }).default(0).notNull(),
    changedBy: varchar("changed_by", { length: 200 }),
    changedAt: timestamp("changed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    ...audit(),
  },
);

export const performanceConsentJobs = pgTable(
  "performance_consent_jobs",
  {
    workspaceId: uuid("workspace_id").notNull(),
    generation: bigint("generation", { mode: "bigint" }).notNull(),
    jobKind: varchar("job_kind", { length: 24 }).notNull(),
    status: varchar("status", { length: 16 }).default("queued").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    fence: bigint("fence", { mode: "bigint" }).default(sql`0`).notNull(),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    ...audit(),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.generation, table.jobKind],
      name: "performance_consent_jobs_pk",
    }),
    index("performance_consent_jobs_pending_idx").on(
      table.status,
      table.nextAttemptAt,
    ),
  ],
);

export const performanceRetentionJobs = pgTable(
  "performance_retention_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    initiatorUserId: varchar("initiator_user_id", { length: 200 }).notNull(),
    runDate: date("run_date").notNull(),
    status: varchar("status", { length: 16 }).default("queued").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    fence: bigint("fence", { mode: "bigint" }).default(sql`0`).notNull(),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    ...audit(),
  },
  (table) => [
    unique("performance_retention_jobs_workspace_date_unique").on(
      table.workspaceId,
      table.runDate,
    ),
    index("performance_retention_jobs_pending_idx").on(
      table.status,
      table.nextAttemptAt,
      table.leaseUntil,
    ),
  ],
);

export const performanceMetricRevisions = pgTable(
  "performance_metric_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    logicalKey: varchar("logical_key", { length: 300 }).notNull(),
    revisionKey: varchar("revision_key", { length: 200 }).notNull(),
    revisionOrder: bigint("revision_order", { mode: "number" }).notNull(),
    payloadHash: char("payload_hash", { length: 64 }).notNull(),
    metric: varchar("metric", { length: 80 }).notNull(),
    definitionVersion: varchar("definition_version", { length: 100 }).notNull(),
    intervalStart: timestamp("interval_start", {
      withTimezone: true,
    }).notNull(),
    intervalEnd: timestamp("interval_end", { withTimezone: true }).notNull(),
    observationKind: varchar("observation_kind", { length: 16 }).notNull(),
    counterEpoch: varchar("counter_epoch", { length: 100 }),
    value: bigint("value", { mode: "bigint" }),
    amountMinor: bigint("amount_minor", { mode: "bigint" }),
    currency: char("currency", { length: 3 }),
    dimensions: jsonb("dimensions")
      .$type<Record<string, string | null>>()
      .default({})
      .notNull(),
    providerAsOf: timestamp("provider_as_of", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
      name: "performance_metric_revisions_workspace_source_fk",
    }).onDelete("cascade"),
    unique("performance_metric_revisions_workspace_id_id_unique").on(
      table.workspaceId,
      table.id,
    ),
    unique("performance_metric_revisions_logical_revision_unique").on(
      table.workspaceId,
      table.sourceId,
      table.logicalKey,
      table.revisionKey,
    ),
    index("performance_metric_revisions_query_idx").on(
      table.workspaceId,
      table.sourceId,
      table.metric,
      table.intervalStart,
      table.intervalEnd,
    ),
  ],
);

export const performanceMetricHeads = pgTable(
  "performance_metric_heads",
  {
    workspaceId: uuid("workspace_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    logicalKey: varchar("logical_key", { length: 300 }).notNull(),
    revisionId: uuid("revision_id").notNull(),
    revisionOrder: bigint("revision_order", { mode: "number" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.sourceId, table.logicalKey],
      name: "performance_metric_heads_pk",
    }),
    foreignKey({
      columns: [table.workspaceId, table.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
      name: "performance_metric_heads_source_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.workspaceId, table.revisionId],
      foreignColumns: [
        performanceMetricRevisions.workspaceId,
        performanceMetricRevisions.id,
      ],
      name: "performance_metric_heads_revision_fk",
    }),
  ],
);

export const performanceCoverageSegments = pgTable(
  "performance_coverage_segments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    metric: varchar("metric", { length: 80 }).notNull(),
    definitionVersion: varchar("definition_version", { length: 100 }).notNull(),
    dimensionsHash: char("dimensions_hash", { length: 64 }).notNull(),
    intervalStart: timestamp("interval_start", {
      withTimezone: true,
    }).notNull(),
    intervalEnd: timestamp("interval_end", { withTimezone: true }).notNull(),
    revisionEpoch: bigint("revision_epoch", { mode: "number" }).notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
    complete: boolean("complete").notNull(),
    baselineAvailable: boolean("baseline_available").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
      name: "performance_coverage_source_fk",
    }).onDelete("cascade"),
    unique("performance_coverage_workspace_id_id_unique").on(
      table.workspaceId,
      table.id,
    ),
    index("performance_coverage_query_idx").on(
      table.workspaceId,
      table.sourceId,
      table.metric,
      table.intervalStart,
      table.intervalEnd,
      table.verifiedAt,
    ),
  ],
);

export const performanceSyncRuns = pgTable(
  "performance_sync_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    requestKey: varchar("request_key", { length: 200 }).notNull(),
    initiatorUserId: varchar("initiator_user_id", { length: 200 }).notNull(),
    rangeStart: timestamp("range_start", { withTimezone: true }).notNull(),
    rangeEnd: timestamp("range_end", { withTimezone: true }).notNull(),
    status: varchar("status", { length: 20 }).default("queued").notNull(),
    attempt: integer("attempt").default(0).notNull(),
    leaseFence: bigint("lease_fence", { mode: "number" }).default(0).notNull(),
    fetchGeneration: bigint("fetch_generation", { mode: "number" })
      .default(0)
      .notNull(),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    cursor: jsonb("cursor"),
    sanitizedError: varchar("sanitized_error", { length: 80 }),
    ...audit(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
      name: "performance_sync_source_fk",
    }).onDelete("cascade"),
    unique("performance_sync_workspace_id_id_unique").on(
      table.workspaceId,
      table.id,
    ),
    unique("performance_sync_source_request_unique").on(
      table.workspaceId,
      table.sourceId,
      table.requestKey,
    ),
    index("performance_sync_pending_idx").on(
      table.workspaceId,
      table.status,
      table.nextAttemptAt,
      table.leaseUntil,
    ),
  ],
);

export const performanceSyncCoverageStaging = pgTable(
  "performance_sync_coverage_staging",
  {
    workspaceId: uuid("workspace_id").notNull(),
    runId: uuid("run_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    metric: varchar("metric", { length: 80 }).notNull(),
    definitionVersion: varchar("definition_version", { length: 100 }).notNull(),
    dimensionsHash: char("dimensions_hash", { length: 64 }).notNull(),
    intervalStart: timestamp("interval_start", {
      withTimezone: true,
    }).notNull(),
    intervalEnd: timestamp("interval_end", { withTimezone: true }).notNull(),
    complete: boolean("complete").notNull(),
    baselineAvailable: boolean("baseline_available").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.workspaceId,
        table.runId,
        table.sourceId,
        table.metric,
        table.definitionVersion,
        table.dimensionsHash,
        table.intervalStart,
        table.intervalEnd,
      ],
      name: "performance_sync_coverage_staging_pk",
    }),
    foreignKey({
      columns: [table.workspaceId, table.runId],
      foreignColumns: [performanceSyncRuns.workspaceId, performanceSyncRuns.id],
      name: "performance_sync_coverage_staging_run_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.workspaceId, table.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
      name: "performance_sync_coverage_staging_source_fk",
    }).onDelete("cascade"),
  ],
);

export const performanceConversionRevisions = pgTable(
  "performance_conversion_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    sourceEventId: varchar("source_event_id", { length: 200 }).notNull(),
    conversionSourceEventId: varchar("conversion_source_event_id", {
      length: 200,
    }).notNull(),
    revision: bigint("revision", { mode: "number" }).notNull(),
    payloadHash: char("payload_hash", { length: 64 }).notNull(),
    conversionType: varchar("conversion_type", { length: 16 }).notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    tokenHash: char("token_hash", { length: 64 }),
    tokenNamespaceId: uuid("token_namespace_id"),
    amountMinor: bigint("amount_minor", { mode: "bigint" }),
    currency: char("currency", { length: 3 }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
      name: "performance_conversion_revisions_source_fk",
    }).onDelete("cascade"),
    unique("performance_conversion_revisions_workspace_id_id_unique").on(
      table.workspaceId,
      table.id,
    ),
    unique("performance_conversion_revision_unique").on(
      table.workspaceId,
      table.sourceId,
      table.sourceEventId,
      table.revision,
    ),
    index("performance_conversion_time_idx").on(
      table.workspaceId,
      table.occurredAt,
      table.sourceId,
    ),
  ],
);

export const performanceConversionHeads = pgTable(
  "performance_conversion_heads",
  {
    workspaceId: uuid("workspace_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    sourceEventId: varchar("source_event_id", { length: 200 }).notNull(),
    revisionId: uuid("revision_id").notNull(),
    revision: bigint("revision", { mode: "number" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.sourceId, table.sourceEventId],
      name: "performance_conversion_heads_pk",
    }),
    foreignKey({
      columns: [table.workspaceId, table.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
      name: "performance_conversion_heads_source_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.workspaceId, table.revisionId],
      foreignColumns: [
        performanceConversionRevisions.workspaceId,
        performanceConversionRevisions.id,
      ],
      name: "performance_conversion_heads_revision_fk",
    }),
  ],
);

export const performanceConversionAdjustments = pgTable(
  "performance_conversion_adjustments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    sourceEventId: varchar("source_event_id", { length: 200 }).notNull(),
    conversionSourceEventId: varchar("conversion_source_event_id", {
      length: 200,
    }).notNull(),
    revision: bigint("revision", { mode: "bigint" }).notNull(),
    payloadHash: char("payload_hash", { length: 64 }).notNull(),
    conversionRevisionId: uuid("conversion_revision_id").notNull(),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    reason: varchar("reason", { length: 32 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("performance_conversion_adjustments_workspace_id_id_unique").on(
      table.workspaceId,
      table.id,
    ),
    unique("performance_conversion_adjustment_revision_unique").on(
      table.workspaceId,
      table.sourceId,
      table.sourceEventId,
      table.revision,
    ),
    foreignKey({
      columns: [
        table.workspaceId,
        table.sourceId,
        table.conversionSourceEventId,
      ],
      foreignColumns: [
        performanceConversionHeads.workspaceId,
        performanceConversionHeads.sourceId,
        performanceConversionHeads.sourceEventId,
      ],
      name: "performance_conversion_adjustment_head_fk",
    }),
    foreignKey({
      columns: [table.workspaceId, table.conversionRevisionId],
      foreignColumns: [
        performanceConversionRevisions.workspaceId,
        performanceConversionRevisions.id,
      ],
      name: "performance_conversion_adjustment_revision_fk",
    }),
  ],
);

export const performanceTokenHistoryEpochs = pgTable(
  "performance_token_history_epochs",
  {
    workspaceId: uuid("workspace_id").notNull(),
    namespaceId: uuid("namespace_id").notNull(),
    tokenHash: char("token_hash", { length: 64 }).notNull(),
    epoch: bigint("epoch", { mode: "number" }).default(0).notNull(),
    consentGeneration: bigint("consent_generation", { mode: "number" })
      .default(0)
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.namespaceId, table.tokenHash],
      name: "performance_token_history_epochs_pk",
    }),
  ],
);

export const performanceTouchpoints = pgTable(
  "performance_touchpoints",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    sourceEventId: varchar("source_event_id", { length: 200 }).notNull(),
    revision: bigint("revision", { mode: "number" }).notNull(),
    payloadHash: char("payload_hash", { length: 64 }).notNull(),
    namespaceId: uuid("namespace_id").notNull(),
    tokenHash: char("token_hash", { length: 64 }).notNull(),
    placementId: uuid("placement_id").notNull(),
    clickedAt: timestamp("clicked_at", { withTimezone: true }).notNull(),
    consentGeneration: bigint("consent_generation", {
      mode: "number",
    }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
      name: "performance_touchpoints_source_fk",
    }).onDelete("cascade"),
    unique("performance_touchpoints_workspace_id_id_unique").on(
      table.workspaceId,
      table.id,
    ),
    unique("performance_touchpoints_source_event_unique").on(
      table.workspaceId,
      table.sourceId,
      table.sourceEventId,
    ),
    index("performance_touchpoint_lookup_idx").on(
      table.workspaceId,
      table.namespaceId,
      table.tokenHash,
      table.clickedAt,
      table.id,
    ),
  ],
);

export const performanceHistoryCoverage = pgTable(
  "performance_history_coverage",
  {
    workspaceId: uuid("workspace_id").notNull(),
    namespaceId: uuid("namespace_id").notNull(),
    tokenHash: char("token_hash", { length: 64 }).notNull(),
    intervalStart: timestamp("interval_start", {
      withTimezone: true,
    }).notNull(),
    intervalEnd: timestamp("interval_end", { withTimezone: true }).notNull(),
    closedThrough: timestamp("closed_through", {
      withTimezone: true,
    }).notNull(),
    complete: boolean("complete").notNull(),
    purgedGap: boolean("purged_gap").default(false).notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
    epoch: bigint("epoch", { mode: "number" }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.workspaceId,
        table.namespaceId,
        table.tokenHash,
        table.intervalStart,
        table.intervalEnd,
      ],
      name: "performance_history_coverage_pk",
    }),
    foreignKey({
      columns: [table.workspaceId, table.namespaceId, table.tokenHash],
      foreignColumns: [
        performanceTokenHistoryEpochs.workspaceId,
        performanceTokenHistoryEpochs.namespaceId,
        performanceTokenHistoryEpochs.tokenHash,
      ],
      name: "performance_history_coverage_epoch_fk",
    }),
  ],
);

export const performanceAttributionResults = pgTable(
  "performance_attribution_results",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    sourceEventId: varchar("source_event_id", { length: 200 }).notNull(),
    conversionRevisionId: uuid("conversion_revision_id").notNull(),
    modelVersion: varchar("model_version", { length: 40 }).notNull(),
    calculationVersion: bigint("calculation_version", {
      mode: "number",
    }).notNull(),
    historyEpoch: bigint("history_epoch", { mode: "number" }).notNull(),
    consentGeneration: bigint("consent_generation", {
      mode: "number",
    }).notNull(),
    inputHash: char("input_hash", { length: 64 }).notNull(),
    touchpointId: uuid("touchpoint_id"),
    state: varchar("state", { length: 24 }).notNull(),
    calculatedAt: timestamp("calculated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.sourceId, table.sourceEventId],
      foreignColumns: [
        performanceConversionHeads.workspaceId,
        performanceConversionHeads.sourceId,
        performanceConversionHeads.sourceEventId,
      ],
      name: "performance_attribution_conversion_fk",
    }),
    foreignKey({
      columns: [table.workspaceId, table.conversionRevisionId],
      foreignColumns: [
        performanceConversionRevisions.workspaceId,
        performanceConversionRevisions.id,
      ],
      name: "performance_attribution_revision_fk",
    }),
    foreignKey({
      columns: [table.workspaceId, table.touchpointId],
      foreignColumns: [
        performanceTouchpoints.workspaceId,
        performanceTouchpoints.id,
      ],
      name: "performance_attribution_touchpoint_fk",
    }),
    unique("performance_attribution_results_workspace_id_id_unique").on(
      table.workspaceId,
      table.id,
    ),
    unique("performance_attribution_calculation_unique").on(
      table.workspaceId,
      table.sourceId,
      table.sourceEventId,
      table.calculationVersion,
    ),
  ],
);

export const performanceAttributionHeads = pgTable(
  "performance_attribution_heads",
  {
    workspaceId: uuid("workspace_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    sourceEventId: varchar("source_event_id", { length: 200 }).notNull(),
    resultId: uuid("result_id").notNull(),
    calculationVersion: bigint("calculation_version", {
      mode: "number",
    }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.sourceId, table.sourceEventId],
      name: "performance_attribution_heads_pk",
    }),
    foreignKey({
      columns: [table.workspaceId, table.sourceId, table.sourceEventId],
      foreignColumns: [
        performanceConversionHeads.workspaceId,
        performanceConversionHeads.sourceId,
        performanceConversionHeads.sourceEventId,
      ],
      name: "performance_attribution_heads_conversion_fk",
    }),
    foreignKey({
      columns: [table.workspaceId, table.resultId],
      foreignColumns: [
        performanceAttributionResults.workspaceId,
        performanceAttributionResults.id,
      ],
      name: "performance_attribution_heads_result_fk",
    }),
  ],
);

export const performanceAttributionJobs = pgTable(
  "performance_attribution_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    initiatorUserId: varchar("initiator_user_id", { length: 200 }).notNull(),
    namespaceId: uuid("namespace_id"),
    tokenHash: char("token_hash", { length: 64 }),
    sourceId: uuid("source_id").notNull(),
    sourceEventId: varchar("source_event_id", { length: 200 }).notNull(),
    state: varchar("state", { length: 16 }).default("queued").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    fence: bigint("fence", { mode: "bigint" }).default(sql`0`).notNull(),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("performance_attribution_jobs_event_unique").on(
      table.workspaceId,
      table.sourceId,
      table.sourceEventId,
    ),
    foreignKey({
      columns: [table.workspaceId, table.sourceId, table.sourceEventId],
      foreignColumns: [
        performanceConversionHeads.workspaceId,
        performanceConversionHeads.sourceId,
        performanceConversionHeads.sourceEventId,
      ],
      name: "performance_attribution_jobs_conversion_fk",
    }),
    index("performance_attribution_jobs_pending_idx").on(
      table.workspaceId,
      table.state,
      table.nextAttemptAt,
    ),
  ],
);

export const performanceLearnings = pgTable(
  "performance_learnings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    canonicalQuery: jsonb("canonical_query").notNull(),
    policyVersion: varchar("policy_version", { length: 40 }).notNull(),
    evidenceRevisionIds: uuid("evidence_revision_ids")
      .array()
      .default([])
      .notNull(),
    evidenceHash: char("evidence_hash", { length: 64 }).notNull(),
    numerator: bigint("numerator", { mode: "bigint" }),
    denominator: bigint("denominator", { mode: "bigint" }),
    status: varchar("status", { length: 16 }).notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    evidenceEpoch: bigint("evidence_epoch", { mode: "number" })
      .default(0)
      .notNull(),
    ...audit(),
  },
  (table) => [
    unique("performance_learnings_workspace_id_id_unique").on(
      table.workspaceId,
      table.id,
    ),
    index("performance_learnings_recent_idx").on(
      table.workspaceId,
      table.computedAt,
      table.status,
    ),
  ],
);

export const performanceDecisions = pgTable(
  "performance_decisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    learningId: uuid("learning_id").notNull(),
    state: varchar("state", { length: 16 }).default("proposed").notNull(),
    version: integer("version").default(1).notNull(),
    actorId: varchar("actor_id", { length: 200 }).notNull(),
    ...audit(),
  },
  (table) => [
    unique("performance_decisions_workspace_id_id_unique").on(
      table.workspaceId,
      table.id,
    ),
    foreignKey({
      columns: [table.workspaceId, table.learningId],
      foreignColumns: [
        performanceLearnings.workspaceId,
        performanceLearnings.id,
      ],
      name: "performance_decisions_learning_fk",
    }),
    index("performance_decisions_recent_idx").on(
      table.workspaceId,
      table.updatedAt,
      table.state,
    ),
  ],
);

export const performanceHandoffOutbox = pgTable(
  "performance_handoff_outbox",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    decisionId: uuid("decision_id").notNull(),
    requestKey: varchar("request_key", { length: 200 }).notNull(),
    payload: jsonb("payload").notNull(),
    evidenceHash: char("evidence_hash", { length: 64 }).notNull(),
    status: varchar("status", { length: 16 }).default("queued").notNull(),
    authorizationVersion: bigint("authorization_version", {
      mode: "number",
    }).notNull(),
    acknowledgmentId: varchar("acknowledgment_id", { length: 200 }),
    attempts: integer("attempts").default(0).notNull(),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    sanitizedError: varchar("sanitized_error", { length: 80 }),
    ...audit(),
  },
  (table) => [
    unique("performance_handoff_workspace_id_id_unique").on(
      table.workspaceId,
      table.id,
    ),
    unique("performance_handoff_request_unique").on(
      table.workspaceId,
      table.requestKey,
    ),
    unique("performance_handoff_decision_unique").on(
      table.workspaceId,
      table.decisionId,
    ),
    foreignKey({
      columns: [table.workspaceId, table.decisionId],
      foreignColumns: [
        performanceDecisions.workspaceId,
        performanceDecisions.id,
      ],
      name: "performance_handoff_decision_fk",
    }),
    index("performance_handoff_pending_idx").on(
      table.workspaceId,
      table.status,
      table.leaseUntil,
    ),
  ],
);

export const performanceRequestKeys = pgTable(
  "performance_request_keys",
  {
    workspaceId: uuid("workspace_id").notNull(),
    actorId: varchar("actor_id", { length: 200 }).notNull(),
    operation: varchar("operation", { length: 80 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 200 }).notNull(),
    payloadHash: char("payload_hash", { length: 64 }).notNull(),
    result: jsonb("result"),
    status: varchar("status", { length: 16 }).default("pending").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ...audit(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.workspaceId,
        table.actorId,
        table.operation,
        table.idempotencyKey,
      ],
      name: "performance_request_keys_pk",
    }),
  ],
);

export const performanceSourceImportNonces = pgTable(
  "performance_source_import_nonces",
  {
    workspaceId: uuid("workspace_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    nonce: varchar("nonce", { length: 128 }).notNull(),
    operation: varchar("operation", { length: 24 }).notNull(),
    requestHash: char("request_hash", { length: 64 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 200 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.sourceId, table.nonce],
      name: "performance_source_import_nonces_pk",
    }),
    foreignKey({
      columns: [table.workspaceId, table.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
      name: "performance_source_import_nonces_source_fk",
    }).onDelete("cascade"),
    index("performance_source_import_nonces_created_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
  ],
);

export const performanceSchema = {
  performanceSources,
  performanceAttributionConsent,
  performanceConsentJobs,
  performanceMetricRevisions,
  performanceMetricHeads,
  performanceCoverageSegments,
  performanceSyncRuns,
  performanceSyncCoverageStaging,
  performanceConversionRevisions,
  performanceConversionHeads,
  performanceConversionAdjustments,
  performanceTokenHistoryEpochs,
  performanceTouchpoints,
  performanceHistoryCoverage,
  performanceAttributionResults,
  performanceAttributionHeads,
  performanceAttributionJobs,
  performanceLearnings,
  performanceDecisions,
  performanceHandoffOutbox,
  performanceRequestKeys,
  performanceSourceImportNonces,
};
