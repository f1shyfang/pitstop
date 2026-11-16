import { sql as paritySql, sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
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
  timestamp,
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
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    sourceKey: varchar("source_key", { length: 200 }).notNull(),
    metricsConfigurationVersion: bigint("metrics_configuration_version", {
      mode: "number",
    })
      .default(0)
      .notNull(),
    currentMetricsConfigurationRevision: bigint(
      "current_metrics_configuration_revision",
      { mode: "number" },
    ),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "performance_sources_metrics_version_check",
      sql`metrics_configuration_version >= 0 AND (current_metrics_configuration_revision IS NULL OR current_metrics_configuration_revision = metrics_configuration_version)`,
    ),
    parityForeignKey({
      name: "performance_sources_current_metrics_configuration_fkey",
      columns: [t.workspaceId, t.id, t.currentMetricsConfigurationRevision],
      foreignColumns: [
        performanceMetricsConfigurations.workspaceId,
        performanceMetricsConfigurations.sourceId,
        performanceMetricsConfigurations.revision,
      ],
    }),
    parityPrimaryKey({ name: "performance_sources_pkey", columns: [t.id] }),
    parityCheck(
      "performance_sources_state_check",
      paritySql.raw(
        "state::text = ANY (ARRAY['active'::character varying, 'unavailable'::character varying, 'disabled'::character varying, 'failed'::character varying]::text[])",
      ),
    ),
    parityUnique("performance_sources_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityUnique("performance_sources_workspace_id_source_key_key").on(
      t.workspaceId,
      t.sourceKey,
    ),
    parityIndex("performance_sources_workspace_state_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("state"),
    ),
  ],
);

export const performanceMetricsConfigurations = pgTable(
  "performance_metrics_configurations",
  {
    workspaceId: uuid("workspace_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    revision: bigint("revision", { mode: "number" }).notNull(),
    state: varchar("state", { length: 16 }).notNull(),
    provider: varchar("provider", { length: 32 }).notNull(),
    upstreamKind: varchar("upstream_kind", { length: 32 }).notNull(),
    upstreamAccountId: uuid("upstream_account_id").notNull(),
    externalAccountId: varchar("external_account_id", {
      length: 255,
    }).notNull(),
    upstreamBindingRevision: varchar("upstream_binding_revision", {
      length: 255,
    }).notNull(),
    protocol: varchar("protocol", { length: 32 }).notNull(),
    definitionVersion: varchar("definition_version", { length: 100 }).notNull(),
    metadata: jsonb("metadata").notNull(),
    apiVersion: varchar("api_version", { length: 32 }),
    reportingTimeZone: varchar("reporting_time_zone", { length: 128 }),
    configuredBy: uuid("configured_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "performance_metrics_configurations_pkey",
      columns: [t.workspaceId, t.sourceId, t.revision],
    }),
    parityForeignKey({
      name: "performance_metrics_configurations_workspace_id_source_id_fkey",
      columns: [t.workspaceId, t.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
    }).onDelete("cascade"),
    parityUnique("performance_metrics_configurations_binding_key").on(
      t.workspaceId,
      t.sourceId,
      t.revision,
      t.upstreamBindingRevision,
    ),
    parityCheck(
      "performance_metrics_configurations_revision_check",
      sql`revision > 0 AND revision <= 9007199254740991`,
    ),
    parityCheck(
      "performance_metrics_configurations_state_check",
      sql`state IN ('active','disabled')`,
    ),
    parityCheck(
      "performance_metrics_configurations_external_account_id_check",
      sql`length(external_account_id)>0`,
    ),
    parityCheck(
      "performance_metrics_configurations_binding_revision_ck",
      sql`length(upstream_binding_revision)>0`,
    ),
    parityCheck(
      "performance_metrics_configurations_definition_version_check",
      sql`length(definition_version)>0`,
    ),
    parityCheck(
      "performance_metrics_configurations_protocol_check",
      sql.raw(
        `(((provider='youtube' AND upstream_kind='publishing_social' AND protocol='youtube_analytics_v2' AND api_version IS NULL AND reporting_time_zone IS NULL AND metadata='{"authority":"protocol","evidenceRevision":"youtube-analytics-v2"}'::jsonb AND definition_version='youtube-analytics-v2-channel-day-v1') OR (provider='meta' AND upstream_kind='advertising' AND protocol='meta_ads_insights' AND api_version='v26.0' AND length(reporting_time_zone)>0 AND reporting_time_zone ~ '^[A-Za-z][A-Za-z0-9._+-]*(/[A-Za-z0-9._+-]+)*$' AND definition_version='meta-marketing-insights-account-day-v1' AND jsonb_typeof(metadata)='object' AND metadata->>'authority'='meta_ad_account' AND length(metadata->>'verifiedAt')>0 AND length(metadata->>'evidenceRevision')>0 AND metadata-ARRAY['authority','verifiedAt','evidenceRevision']='{}'::jsonb)) IS TRUE)`,
      ),
    ),
  ],
);
export const performanceMetricsConfigurationReceipts = pgTable(
  "performance_metrics_configuration_receipts",
  {
    workspaceId: uuid("workspace_id").notNull(),
    actorId: varchar("actor_id", { length: 200 }).notNull(),
    requestKey: varchar("request_key", { length: 200 }).notNull(),
    commandHash: char("command_hash", { length: 64 }).notNull(),
    sourceId: uuid("source_id").notNull(),
    result: jsonb("result").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true })
      .default(sql`now()+interval '374 days'`)
      .notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "performance_metrics_configuration_receipts_pkey",
      columns: [t.workspaceId, t.actorId, t.requestKey],
    }),
    parityForeignKey({
      name: "performance_metrics_configuration_receipts_source_fk",
      columns: [t.workspaceId, t.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
    }).onDelete("cascade"),
    parityCheck(
      "performance_metrics_configuration_receipts_command_hash_check",
      sql`command_hash ~ '^[0-9a-f]{64}$'`,
    ),
    parityCheck(
      "performance_metrics_configuration_receipts_check",
      sql`expires_at>=created_at+interval '374 days'`,
    ),
    parityIndex("performance_metrics_configuration_receipts_expiry_idx").on(
      t.expiresAt,
    ),
  ],
);

export const performanceAttributionConsent = pgTable(
  "performance_attribution_consent",
  {
    workspaceId: uuid("workspace_id").notNull(),
    enabled: boolean("enabled").default(false).notNull(),
    generation: bigint("generation", { mode: "number" }).default(0).notNull(),
    changedBy: varchar("changed_by", { length: 200 }),
    changedAt: timestamp("changed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    ...audit(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "performance_attribution_consent_pkey",
      columns: [t.workspaceId],
    }),
  ],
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "performance_consent_jobs_job_kind_check",
      paritySql.raw(
        "job_kind::text = ANY (ARRAY['erase_linkage'::character varying, 'recompute_attribution'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "performance_consent_jobs_pkey",
      columns: [t.workspaceId, t.generation, t.jobKind],
    }),
    parityCheck(
      "performance_consent_jobs_status_check",
      paritySql.raw(
        "status::text = ANY (ARRAY['queued'::character varying, 'running'::character varying, 'done'::character varying, 'blocked'::character varying]::text[])",
      ),
    ),
    parityIndex("performance_consent_jobs_pending_idx").using(
      "btree",
      paritySql.raw("status"),
      paritySql.raw("next_attempt_at"),
    ),
  ],
);

export const performanceRetentionJobs = pgTable(
  "performance_retention_jobs",
  {
    id: uuid("id").defaultRandom().notNull(),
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
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "performance_retention_jobs_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "performance_retention_jobs_status_check",
      paritySql.raw(
        "status::text = ANY (ARRAY['queued'::character varying, 'running'::character varying, 'done'::character varying, 'blocked'::character varying]::text[])",
      ),
    ),
    parityUnique("performance_retention_jobs_workspace_id_run_date_key").on(
      t.workspaceId,
      t.runDate,
    ),
    parityIndex("performance_retention_jobs_pending_idx").using(
      "btree",
      paritySql.raw("status"),
      paritySql.raw("next_attempt_at"),
      paritySql.raw("lease_until"),
    ),
  ],
);

export const performanceMetricRevisions = pgTable(
  "performance_metric_revisions",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    configurationRevision: bigint("configuration_revision", { mode: "number" }),
    syncRunId: uuid("sync_run_id"),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "performance_metric_revisions_configuration_run_fkey",
      columns: [
        t.workspaceId,
        t.sourceId,
        t.configurationRevision,
        t.syncRunId,
      ],
      foreignColumns: [
        performanceSyncRuns.workspaceId,
        performanceSyncRuns.sourceId,
        performanceSyncRuns.configurationRevision,
        performanceSyncRuns.id,
      ],
    }),
    parityCheck(
      "performance_metric_revisions_configuration_pair_check",
      sql`(configuration_revision IS NULL)=(sync_run_id IS NULL)`,
    ),
    parityCheck(
      "performance_metric_revisions_check",
      paritySql.raw("interval_end > interval_start"),
    ),
    parityCheck(
      "performance_metric_revisions_check1",
      paritySql.raw("(amount_minor IS NULL) = (currency IS NULL)"),
    ),
    parityCheck(
      "performance_metric_revisions_observation_kind_check",
      paritySql.raw(
        "observation_kind::text = ANY (ARRAY['interval'::character varying, 'cumulative'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "performance_metric_revisions_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "performance_metric_revisions_value_check",
      paritySql.raw("value IS NULL OR value >= 0"),
    ),
    parityUnique("performance_metric_revisions_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityForeignKey({
      name: "performance_metric_revisions_workspace_id_source_id_fkey",
      columns: [t.workspaceId, t.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityUnique(
      "performance_metric_revisions_workspace_id_source_id_logical_key",
    ).on(t.workspaceId, t.sourceId, t.logicalKey, t.revisionKey),
    parityIndex("performance_metric_revisions_query_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("source_id"),
      paritySql.raw("metric"),
      paritySql.raw("interval_start"),
      paritySql.raw("interval_end"),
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
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "performance_metric_heads_pkey",
      columns: [t.workspaceId, t.sourceId, t.logicalKey],
    }),
    parityForeignKey({
      name: "performance_metric_heads_workspace_id_revision_id_fkey",
      columns: [t.workspaceId, t.revisionId],
      foreignColumns: [
        performanceMetricRevisions.workspaceId,
        performanceMetricRevisions.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "performance_metric_heads_workspace_id_source_id_fkey",
      columns: [t.workspaceId, t.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
  ],
);

export const performanceCoverageSegments = pgTable(
  "performance_coverage_segments",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    configurationRevision: bigint("configuration_revision", { mode: "number" }),
    syncRunId: uuid("sync_run_id"),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "performance_coverage_segments_configuration_run_fkey",
      columns: [
        t.workspaceId,
        t.sourceId,
        t.configurationRevision,
        t.syncRunId,
      ],
      foreignColumns: [
        performanceSyncRuns.workspaceId,
        performanceSyncRuns.sourceId,
        performanceSyncRuns.configurationRevision,
        performanceSyncRuns.id,
      ],
    }),
    parityCheck(
      "performance_coverage_segments_configuration_pair_check",
      sql`(configuration_revision IS NULL)=(sync_run_id IS NULL)`,
    ),
    parityCheck(
      "performance_coverage_segments_check",
      paritySql.raw("interval_end > interval_start"),
    ),
    parityPrimaryKey({
      name: "performance_coverage_segments_pkey",
      columns: [t.id],
    }),
    parityUnique("performance_coverage_segments_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityForeignKey({
      name: "performance_coverage_segments_workspace_id_source_id_fkey",
      columns: [t.workspaceId, t.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityIndex("performance_coverage_query_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("source_id"),
      paritySql.raw("metric"),
      paritySql.raw("interval_start"),
      paritySql.raw("interval_end"),
      paritySql.raw("verified_at"),
    ),
  ],
);

export const performanceSyncRuns = pgTable(
  "performance_sync_runs",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    configurationRevision: bigint("configuration_revision", { mode: "number" }),
    upstreamBindingRevision: varchar("upstream_binding_revision", {
      length: 255,
    }),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "performance_sync_runs_configuration_pair_check",
      sql`(configuration_revision IS NULL)=(upstream_binding_revision IS NULL)`,
    ),
    parityForeignKey({
      name: "performance_sync_runs_configuration_fkey",
      columns: [
        t.workspaceId,
        t.sourceId,
        t.configurationRevision,
        t.upstreamBindingRevision,
      ],
      foreignColumns: [
        performanceMetricsConfigurations.workspaceId,
        performanceMetricsConfigurations.sourceId,
        performanceMetricsConfigurations.revision,
        performanceMetricsConfigurations.upstreamBindingRevision,
      ],
    }),
    parityUnique("performance_sync_runs_configuration_identity_key").on(
      t.workspaceId,
      t.sourceId,
      t.configurationRevision,
      t.id,
    ),
    parityCheck(
      "performance_sync_runs_check",
      paritySql.raw("range_end > range_start"),
    ),
    parityPrimaryKey({ name: "performance_sync_runs_pkey", columns: [t.id] }),
    parityCheck(
      "performance_sync_runs_status_check",
      paritySql.raw(
        "status::text = ANY (ARRAY['queued'::character varying, 'running'::character varying, 'succeeded'::character varying, 'partial'::character varying, 'failed'::character varying, 'unavailable'::character varying]::text[])",
      ),
    ),
    parityUnique("performance_sync_runs_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityForeignKey({
      name: "performance_sync_runs_workspace_id_source_id_fkey",
      columns: [t.workspaceId, t.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityUnique(
      "performance_sync_runs_workspace_id_source_id_request_key_key",
    ).on(t.workspaceId, t.sourceId, t.requestKey),
    parityUniqueIndex("performance_sync_active_range_unique")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("source_id"),
        paritySql.raw("range_start"),
        paritySql.raw("range_end"),
      )
      .where(
        paritySql.raw(
          "status::text = ANY (ARRAY['queued'::character varying, 'running'::character varying]::text[])",
        ),
      ),
    parityIndex("performance_sync_pending_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("status"),
      paritySql.raw("next_attempt_at"),
      paritySql.raw("lease_until"),
    ),
  ],
);

export const performanceSyncCoverageStaging = pgTable(
  "performance_sync_coverage_staging",
  {
    workspaceId: uuid("workspace_id").notNull(),
    runId: uuid("run_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    configurationRevision: bigint("configuration_revision", { mode: "number" }),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "performance_sync_coverage_staging_configuration_run_fkey",
      columns: [t.workspaceId, t.sourceId, t.configurationRevision, t.runId],
      foreignColumns: [
        performanceSyncRuns.workspaceId,
        performanceSyncRuns.sourceId,
        performanceSyncRuns.configurationRevision,
        performanceSyncRuns.id,
      ],
    }),
    parityPrimaryKey({
      name: "performance_sync_coverage_staging_pkey",
      columns: [
        t.workspaceId,
        t.runId,
        t.sourceId,
        t.metric,
        t.definitionVersion,
        t.dimensionsHash,
        t.intervalStart,
        t.intervalEnd,
      ],
    }),
    parityForeignKey({
      name: "performance_sync_coverage_staging_workspace_id_run_id_fkey",
      columns: [t.workspaceId, t.runId],
      foreignColumns: [performanceSyncRuns.workspaceId, performanceSyncRuns.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityForeignKey({
      name: "performance_sync_coverage_staging_workspace_id_source_id_fkey",
      columns: [t.workspaceId, t.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
  ],
);

export const performanceConversionRevisions = pgTable(
  "performance_conversion_revisions",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    sourceEventId: varchar("source_event_id", { length: 200 }).notNull(),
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
  (t): ParityExtraConfig[] => [
    parityUnique(
      "performance_conversion_revisi_workspace_id_source_id_source_key",
    ).on(t.workspaceId, t.sourceId, t.sourceEventId, t.revision),
    parityCheck(
      "performance_conversion_revisions_check",
      paritySql.raw("(amount_minor IS NULL) = (currency IS NULL)"),
    ),
    parityCheck(
      "performance_conversion_revisions_conversion_type_check",
      paritySql.raw(
        "conversion_type::text = ANY (ARRAY['signup'::character varying, 'purchase'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "performance_conversion_revisions_pkey",
      columns: [t.id],
    }),
    parityUnique("performance_conversion_revisions_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityForeignKey({
      name: "performance_conversion_revisions_workspace_id_source_id_fkey",
      columns: [t.workspaceId, t.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityIndex("performance_conversion_time_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("occurred_at"),
      paritySql.raw("source_id"),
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
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "performance_conversion_heads_pkey",
      columns: [t.workspaceId, t.sourceId, t.sourceEventId],
    }),
    parityForeignKey({
      name: "performance_conversion_heads_workspace_id_revision_id_fkey",
      columns: [t.workspaceId, t.revisionId],
      foreignColumns: [
        performanceConversionRevisions.workspaceId,
        performanceConversionRevisions.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "performance_conversion_heads_workspace_id_source_id_fkey",
      columns: [t.workspaceId, t.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
  ],
);

export const performanceConversionAdjustments = pgTable(
  "performance_conversion_adjustments",
  {
    id: uuid("id").defaultRandom().notNull(),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "performance_conversion_adjust_workspace_id_conversion_revi_fkey",
      columns: [t.workspaceId, t.conversionRevisionId],
      foreignColumns: [
        performanceConversionRevisions.workspaceId,
        performanceConversionRevisions.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "performance_conversion_adjust_workspace_id_source_id_conve_fkey",
      columns: [t.workspaceId, t.sourceId, t.conversionSourceEventId],
      foreignColumns: [
        performanceConversionHeads.workspaceId,
        performanceConversionHeads.sourceId,
        performanceConversionHeads.sourceEventId,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique(
      "performance_conversion_adjust_workspace_id_source_id_source_key",
    ).on(t.workspaceId, t.sourceId, t.sourceEventId, t.revision),
    parityPrimaryKey({
      name: "performance_conversion_adjustments_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "performance_conversion_adjustments_reason_check",
      paritySql.raw(
        "reason::text = ANY (ARRAY['refund'::character varying, 'correction'::character varying, 'chargeback'::character varying]::text[])",
      ),
    ),
    parityUnique("performance_conversion_adjustments_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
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
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "performance_token_history_epochs_pkey",
      columns: [t.workspaceId, t.namespaceId, t.tokenHash],
    }),
  ],
);

export const performanceTouchpoints = pgTable(
  "performance_touchpoints",
  {
    id: uuid("id").defaultRandom().notNull(),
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
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({ name: "performance_touchpoints_pkey", columns: [t.id] }),
    parityUnique("performance_touchpoints_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityForeignKey({
      name: "performance_touchpoints_workspace_id_source_id_fkey",
      columns: [t.workspaceId, t.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityUnique(
      "performance_touchpoints_workspace_id_source_id_source_event_key",
    ).on(t.workspaceId, t.sourceId, t.sourceEventId),
    parityIndex("performance_touchpoint_lookup_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("namespace_id"),
      paritySql.raw("token_hash"),
      paritySql.raw("clicked_at DESC"),
      paritySql.raw("id"),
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
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "performance_history_coverage_pkey",
      columns: [
        t.workspaceId,
        t.namespaceId,
        t.tokenHash,
        t.intervalStart,
        t.intervalEnd,
      ],
    }),
    parityForeignKey({
      name: "performance_history_coverage_workspace_id_namespace_id_tok_fkey",
      columns: [t.workspaceId, t.namespaceId, t.tokenHash],
      foreignColumns: [
        performanceTokenHistoryEpochs.workspaceId,
        performanceTokenHistoryEpochs.namespaceId,
        performanceTokenHistoryEpochs.tokenHash,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
  ],
);

export const performanceAttributionResults = pgTable(
  "performance_attribution_results",
  {
    id: uuid("id").defaultRandom().notNull(),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "performance_attribution_resul_workspace_id_conversion_revi_fkey",
      columns: [t.workspaceId, t.conversionRevisionId],
      foreignColumns: [
        performanceConversionRevisions.workspaceId,
        performanceConversionRevisions.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "performance_attribution_resul_workspace_id_source_id_sourc_fkey",
      columns: [t.workspaceId, t.sourceId, t.sourceEventId],
      foreignColumns: [
        performanceConversionHeads.workspaceId,
        performanceConversionHeads.sourceId,
        performanceConversionHeads.sourceEventId,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique(
      "performance_attribution_resul_workspace_id_source_id_source_key",
    ).on(t.workspaceId, t.sourceId, t.sourceEventId, t.calculationVersion),
    parityPrimaryKey({
      name: "performance_attribution_results_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "performance_attribution_results_state_check",
      paritySql.raw(
        "state::text = ANY (ARRAY['attributed'::character varying, 'unattributed'::character varying, 'unknown_history'::character varying, 'disabled'::character varying]::text[])",
      ),
    ),
    parityUnique("performance_attribution_results_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityForeignKey({
      name: "performance_attribution_results_workspace_id_touchpoint_id_fkey",
      columns: [t.workspaceId, t.touchpointId],
      foreignColumns: [
        performanceTouchpoints.workspaceId,
        performanceTouchpoints.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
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
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "performance_attribution_heads_pkey",
      columns: [t.workspaceId, t.sourceId, t.sourceEventId],
    }),
    parityForeignKey({
      name: "performance_attribution_heads_workspace_id_result_id_fkey",
      columns: [t.workspaceId, t.resultId],
      foreignColumns: [
        performanceAttributionResults.workspaceId,
        performanceAttributionResults.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "performance_attribution_heads_workspace_id_source_id_sourc_fkey",
      columns: [t.workspaceId, t.sourceId, t.sourceEventId],
      foreignColumns: [
        performanceConversionHeads.workspaceId,
        performanceConversionHeads.sourceId,
        performanceConversionHeads.sourceEventId,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
  ],
);

export const performanceAttributionJobs = pgTable(
  "performance_attribution_jobs",
  {
    id: uuid("id").defaultRandom().notNull(),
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
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "performance_attribution_jobs_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "performance_attribution_jobs_state_check",
      paritySql.raw(
        "state::text = ANY (ARRAY['queued'::character varying, 'running'::character varying, 'done'::character varying, 'blocked'::character varying]::text[])",
      ),
    ),
    parityUnique(
      "performance_attribution_jobs_workspace_id_source_id_source__key",
    ).on(t.workspaceId, t.sourceId, t.sourceEventId),
    parityForeignKey({
      name: "performance_attribution_jobs_workspace_id_source_id_source_fkey",
      columns: [t.workspaceId, t.sourceId, t.sourceEventId],
      foreignColumns: [
        performanceConversionHeads.workspaceId,
        performanceConversionHeads.sourceId,
        performanceConversionHeads.sourceEventId,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityIndex("performance_attribution_jobs_pending_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("state"),
      paritySql.raw("next_attempt_at"),
    ),
  ],
);

export const performanceLearnings = pgTable(
  "performance_learnings",
  {
    id: uuid("id").defaultRandom().notNull(),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "performance_learnings_denominator_check",
      paritySql.raw("denominator IS NULL OR denominator >= 0"),
    ),
    parityCheck(
      "performance_learnings_numerator_check",
      paritySql.raw("numerator IS NULL OR numerator >= 0"),
    ),
    parityPrimaryKey({ name: "performance_learnings_pkey", columns: [t.id] }),
    parityCheck(
      "performance_learnings_status_check",
      paritySql.raw(
        "status::text = ANY (ARRAY['ready'::character varying, 'insufficient'::character varying, 'stale'::character varying]::text[])",
      ),
    ),
    parityUnique("performance_learnings_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityIndex("performance_learnings_recent_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("computed_at DESC"),
      paritySql.raw("status"),
    ),
  ],
);

export const performanceDecisions = pgTable(
  "performance_decisions",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    learningId: uuid("learning_id").notNull(),
    state: varchar("state", { length: 16 }).default("proposed").notNull(),
    version: integer("version").default(1).notNull(),
    actorId: varchar("actor_id", { length: 200 }).notNull(),
    ...audit(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({ name: "performance_decisions_pkey", columns: [t.id] }),
    parityCheck(
      "performance_decisions_state_check",
      paritySql.raw(
        "state::text = ANY (ARRAY['proposed'::character varying, 'accepted'::character varying, 'dismissed'::character varying, 'handed_off'::character varying, 'blocked'::character varying]::text[])",
      ),
    ),
    parityUnique("performance_decisions_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityForeignKey({
      name: "performance_decisions_workspace_id_learning_id_fkey",
      columns: [t.workspaceId, t.learningId],
      foreignColumns: [
        performanceLearnings.workspaceId,
        performanceLearnings.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityIndex("performance_decisions_recent_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("updated_at DESC"),
      paritySql.raw("state"),
    ),
  ],
);

export const performanceHandoffOutbox = pgTable(
  "performance_handoff_outbox",
  {
    id: uuid("id").defaultRandom().notNull(),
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
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "performance_handoff_outbox_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "performance_handoff_outbox_status_check",
      paritySql.raw(
        "status::text = ANY (ARRAY['queued'::character varying, 'running'::character varying, 'acknowledged'::character varying, 'blocked'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "performance_handoff_outbox_workspace_id_decision_id_fkey",
      columns: [t.workspaceId, t.decisionId],
      foreignColumns: [
        performanceDecisions.workspaceId,
        performanceDecisions.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique("performance_handoff_outbox_workspace_id_decision_id_key").on(
      t.workspaceId,
      t.decisionId,
    ),
    parityUnique("performance_handoff_outbox_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityUnique("performance_handoff_outbox_workspace_id_request_key_key").on(
      t.workspaceId,
      t.requestKey,
    ),
    parityIndex("performance_handoff_pending_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("status"),
      paritySql.raw("lease_until"),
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
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "performance_request_keys_pkey",
      columns: [t.workspaceId, t.actorId, t.operation, t.idempotencyKey],
    }),
    parityCheck(
      "performance_request_keys_status_check",
      paritySql.raw(
        "status::text = ANY (ARRAY['pending'::character varying, 'committed'::character varying, 'failed'::character varying]::text[])",
      ),
    ),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "performance_source_import_nonces_operation_check",
      paritySql.raw(
        "operation::text = ANY (ARRAY['conversions'::character varying, 'touchpoints'::character varying, 'adjustments'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "performance_source_import_nonces_pkey",
      columns: [t.workspaceId, t.sourceId, t.nonce],
    }),
    parityForeignKey({
      name: "performance_source_import_nonces_workspace_id_source_id_fkey",
      columns: [t.workspaceId, t.sourceId],
      foreignColumns: [performanceSources.workspaceId, performanceSources.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityIndex("performance_source_import_nonces_created_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("created_at"),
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
