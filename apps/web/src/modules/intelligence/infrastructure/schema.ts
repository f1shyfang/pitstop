import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { identityWorkspaces } from "@/modules/identity/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";

const tenantId = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => identityWorkspaces.id, { onDelete: "cascade" });
const created = () =>
  timestamp("created_at", { withTimezone: true }).defaultNow().notNull();

export const intelligenceWorkspaceState = pgTable(
  "intelligence_workspace_state",
  {
    workspaceId: tenantId().primaryKey(),
    generation: integer("generation").default(1).notNull(),
    audienceSetVersion: integer("audience_set_version").default(1).notNull(),
    updatedAt: created(),
  },
  (t) => [
    check(
      "intelligence_workspace_state_versions_ck",
      sql`${t.generation}>0 AND ${t.audienceSetVersion}>0`,
    ),
  ],
);

export const intelligenceCompetitors = pgTable(
  "intelligence_competitors",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: tenantId(),
    name: varchar("name", { length: 160 }).notNull(),
    normalizedWebsite: varchar("normalized_website", { length: 2048 }),
    description: varchar("description", { length: 4000 }).notNull().default(""),
    metaPageId: varchar("meta_page_id", { length: 64 }),
    version: integer("version").default(1).notNull(),
    createdAt: created(),
    updatedAt: created(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    uniqueIndex("intelligence_competitors_active_site_uq")
      .on(t.workspaceId, t.normalizedWebsite)
      .where(
        sql`${t.archivedAt} is null AND ${t.normalizedWebsite} is not null`,
      ),
    index("intelligence_competitors_active_idx")
      .on(t.workspaceId, t.createdAt, t.id)
      .where(sql`${t.archivedAt} is null`),
    check(
      "intelligence_competitor_name_ck",
      sql`length(btrim(${t.name})) between 1 and 160`,
    ),
    check("intelligence_competitor_version_ck", sql`${t.version}>0`),
    check(
      "intelligence_competitor_meta_page_ck",
      sql`${t.metaPageId} is null or ${t.metaPageId} ~ '^[0-9]{1,32}$'`,
    ),
  ],
);

export const intelligenceAudiences = pgTable(
  "intelligence_audiences",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: tenantId(),
    clientRowKey: varchar("client_row_key", { length: 128 }),
    name: varchar("name", { length: 160 }).notNull(),
    normalizedName: varchar("normalized_name", { length: 320 }).notNull(),
    description: varchar("description", { length: 4000 }).notNull().default(""),
    position: integer("position").notNull(),
    version: integer("version").default(1).notNull(),
    createdAt: created(),
    updatedAt: created(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    uniqueIndex("intelligence_audiences_active_name_uq")
      .on(t.workspaceId, t.normalizedName)
      .where(sql`${t.archivedAt} is null`),
    index("intelligence_audiences_order_idx")
      .on(t.workspaceId, t.position)
      .where(sql`${t.archivedAt} is null`),
    check(
      "intelligence_audience_name_ck",
      sql`length(btrim(${t.name})) between 1 and 160`,
    ),
    check(
      "intelligence_audience_position_ck",
      sql`${t.position}>=0 AND ${t.version}>0`,
    ),
  ],
);

export const intelligenceEvidence = pgTable(
  "intelligence_evidence",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: tenantId(),
    kind: varchar("kind", { length: 32 }).notNull(),
    origin: varchar("origin", { length: 16 }).notNull(),
    provider: varchar("provider", { length: 48 }),
    providerVersion: varchar("provider_version", { length: 64 }),
    externalId: varchar("external_id", { length: 256 }),
    identityDigest: varchar("identity_digest", { length: 128 }),
    currentRevision: integer("current_revision").default(1).notNull(),
    version: integer("version").default(1).notNull(),
    redactedAt: timestamp("redacted_at", { withTimezone: true }),
    createdAt: created(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    uniqueIndex("intelligence_evidence_provider_identity_uq")
      .on(t.workspaceId, t.provider, t.providerVersion, t.externalId)
      .where(
        sql`${t.provider} is not null AND ${t.providerVersion} is not null AND ${t.externalId} is not null`,
      ),
    uniqueIndex("intelligence_evidence_digest_identity_uq")
      .on(t.workspaceId, t.provider, t.providerVersion, t.identityDigest)
      .where(
        sql`${t.provider} is not null AND ${t.providerVersion} is not null AND ${t.externalId} is null AND ${t.identityDigest} is not null`,
      ),
    check(
      "intelligence_evidence_kind_ck",
      sql`${t.kind} in ('manual_customer','competitor_ad','trend_source')`,
    ),
    check(
      "intelligence_evidence_origin_ck",
      sql`${t.origin} in ('manual','provider')`,
    ),
    check(
      "intelligence_evidence_versions_ck",
      sql`${t.currentRevision}>0 AND ${t.version}>0`,
    ),
  ],
);

export const intelligenceEvidenceRevisions = pgTable(
  "intelligence_evidence_revisions",
  {
    workspaceId: tenantId(),
    evidenceId: uuid("evidence_id").notNull(),
    revision: integer("revision").notNull(),
    excerpt: varchar("excerpt", { length: 10000 }),
    payload: jsonb("payload").$type<Record<string, unknown> | null>(),
    referenceUrl: varchar("reference_url", { length: 2048 }),
    observedAt: timestamp("observed_at", { withTimezone: true }),
    capturedAt: created(),
    origin: varchar("origin", { length: 16 }).notNull(),
    provider: varchar("provider", { length: 48 }),
    providerVersion: varchar("provider_version", { length: 64 }),
    externalId: varchar("external_id", { length: 256 }),
    dedupeDigest: varchar("dedupe_digest", { length: 128 }),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.evidenceId, t.revision] }),
    foreignKey({
      columns: [t.workspaceId, t.evidenceId],
      foreignColumns: [
        intelligenceEvidence.workspaceId,
        intelligenceEvidence.id,
      ],
      name: "intelligence_revision_evidence_fk",
    }),
    check(
      "intelligence_revision_payload_size_ck",
      sql`${t.payload} is null or octet_length(${t.payload}::text)<=65536`,
    ),
    check("intelligence_revision_version_ck", sql`${t.revision}>0`),
    check(
      "intelligence_revision_origin_ck",
      sql`${t.origin} in ('manual','provider')`,
    ),
  ],
);

export const intelligenceInsights = pgTable(
  "intelligence_insights",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: tenantId(),
    kind: varchar("kind", { length: 16 }).notNull(),
    title: varchar("title", { length: 200 }).notNull(),
    body: varchar("body", { length: 10000 }).notNull(),
    derivation: varchar("derivation", { length: 16 }).notNull(),
    status: varchar("status", { length: 16 }).default("draft").notNull(),
    providerMetadata: jsonb("provider_metadata").$type<Record<
      string,
      unknown
    > | null>(),
    version: integer("version").default(1).notNull(),
    createdAt: created(),
    updatedAt: created(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    check(
      "intelligence_insights_status_ck",
      sql`${t.status} in ('draft','accepted','stale','archived','redacted')`,
    ),
    check(
      "intelligence_insights_kind_ck",
      sql`${t.kind} in ('customer','trend')`,
    ),
    check(
      "intelligence_insights_derivation_ck",
      sql`${t.derivation} in ('manual','provider')`,
    ),
    check("intelligence_insights_version_ck", sql`${t.version}>0`),
  ],
);

export const intelligenceInsightSources = pgTable(
  "intelligence_insight_sources",
  {
    workspaceId: tenantId(),
    insightId: uuid("insight_id").notNull(),
    evidenceId: uuid("evidence_id").notNull(),
    revision: integer("revision").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.insightId, t.evidenceId] }),
    foreignKey({
      columns: [t.workspaceId, t.insightId],
      foreignColumns: [
        intelligenceInsights.workspaceId,
        intelligenceInsights.id,
      ],
      name: "intelligence_insight_source_insight_fk",
    }),
    foreignKey({
      columns: [t.workspaceId, t.evidenceId, t.revision],
      foreignColumns: [
        intelligenceEvidenceRevisions.workspaceId,
        intelligenceEvidenceRevisions.evidenceId,
        intelligenceEvidenceRevisions.revision,
      ],
      name: "intelligence_insight_source_revision_fk",
    }),
  ],
);

export const intelligenceResearchJobs = pgTable(
  "intelligence_research_jobs",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: tenantId(),
    requestedBy: uuid("requested_by")
      .notNull()
      .references(() => users.id),
    type: varchar("type", { length: 32 }).notNull(),
    scopeHash: varchar("scope_hash", { length: 128 }).notNull(),
    inputRefs: jsonb("input_refs")
      .$type<Array<Record<string, unknown>>>()
      .notNull(),
    provider: varchar("provider", { length: 48 }).notNull(),
    configRevision: varchar("config_revision", { length: 64 }).notNull(),
    state: varchar("state", { length: 16 }).default("queued").notNull(),
    attempt: integer("attempt").default(0).notNull(),
    fencingToken: uuid("fencing_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    queuedAt: created(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    safeReason: varchar("safe_reason", { length: 64 }),
    providerRequestId: varchar("provider_request_id", { length: 256 }),
    generation: integer("generation").notNull(),
    billingState: varchar("billing_state", { length: 16 })
      .default("not_required")
      .notNull(),
    billingReference: varchar("billing_reference", { length: 256 }),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    uniqueIndex("intelligence_jobs_active_scope_uq")
      .on(t.workspaceId, t.type, t.scopeHash)
      .where(sql`${t.state} in ('queued','running')`),
    index("intelligence_jobs_queue_idx")
      .on(t.queuedAt)
      .where(sql`${t.state} in ('queued','running')`),
    check(
      "intelligence_jobs_type_ck",
      sql`${t.type} in ('competitor_ads','customer_analysis','trends','customer_sources','trend_sources')`,
    ),
    check(
      "intelligence_jobs_state_ck",
      sql`${t.state} in ('queued','running','succeeded','partial','failed','cancelled')`,
    ),
    check("intelligence_jobs_attempt_ck", sql`${t.attempt} between 0 and 1`),
    check(
      "intelligence_job_lifecycle_ck",
      sql`(${t.state}='queued' and ${t.startedAt} is null and ${t.finishedAt} is null) or (${t.state}='running' and ${t.startedAt} is not null and ${t.finishedAt} is null) or (${t.state} in ('succeeded','partial','failed','cancelled') and ${t.finishedAt} is not null)`,
    ),
  ],
);

export const intelligenceResearchBatches = pgTable(
  "intelligence_research_batches",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: tenantId(),
    jobId: uuid("job_id").notNull(),
    outcome: varchar("outcome", { length: 16 }).notNull(),
    receivedAt: created(),
    returnedCount: integer("returned_count").notNull(),
    insertedCount: integer("inserted_count").notNull(),
    incompleteReason: varchar("incomplete_reason", { length: 64 }),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    uniqueIndex("intelligence_batch_job_uq").on(t.workspaceId, t.jobId),
    foreignKey({
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [
        intelligenceResearchJobs.workspaceId,
        intelligenceResearchJobs.id,
      ],
      name: "intelligence_batch_job_fk",
    }),
    check(
      "intelligence_batch_outcome_ck",
      sql`${t.outcome} in ('succeeded','partial')`,
    ),
    check(
      "intelligence_batch_counts_ck",
      sql`${t.returnedCount} between 0 and 100 and ${t.insertedCount} between 0 and 100`,
    ),
  ],
);

export const intelligenceResearchJobInputs = pgTable(
  "intelligence_research_job_inputs",
  {
    workspaceId: tenantId(),
    jobId: uuid("job_id").notNull(),
    position: integer("position").notNull(),
    targetType: varchar("target_type", { length: 16 }).notNull(),
    competitorId: uuid("competitor_id"),
    targetVersion: integer("target_version"),
    sourceEvidenceId: uuid("source_evidence_id"),
    sourceRevision: integer("source_revision"),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.jobId, t.position] }),
    foreignKey({
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [
        intelligenceResearchJobs.workspaceId,
        intelligenceResearchJobs.id,
      ],
      name: "intelligence_job_inputs_job_fk",
    }),
    foreignKey({
      columns: [t.workspaceId, t.competitorId],
      foreignColumns: [
        intelligenceCompetitors.workspaceId,
        intelligenceCompetitors.id,
      ],
      name: "intelligence_job_inputs_competitor_fk",
    }),
    foreignKey({
      columns: [t.workspaceId, t.sourceEvidenceId, t.sourceRevision],
      foreignColumns: [
        intelligenceEvidenceRevisions.workspaceId,
        intelligenceEvidenceRevisions.evidenceId,
        intelligenceEvidenceRevisions.revision,
      ],
      name: "intelligence_job_inputs_source_fk",
    }),
    check(
      "intelligence_job_input_target_ck",
      sql`(${t.targetType}='competitor' and ${t.competitorId} is not null and ${t.targetVersion} is not null and ${t.sourceEvidenceId} is null and ${t.sourceRevision} is null) or (${t.targetType}='source' and ${t.competitorId} is null and ${t.targetVersion} is null and ${t.sourceEvidenceId} is not null and ${t.sourceRevision} is not null)`,
    ),
  ],
);

export const intelligenceBatchObservations = pgTable(
  "intelligence_batch_observations",
  {
    workspaceId: tenantId(),
    batchId: uuid("batch_id").notNull(),
    evidenceId: uuid("evidence_id").notNull(),
    revision: integer("revision").notNull(),
    targetType: varchar("target_type", { length: 16 }).notNull(),
    targetId: uuid("target_id").notNull(),
    competitorId: uuid("competitor_id"),
    targetVersion: integer("target_version").notNull(),
    capturedAt: created(),
  },
  (t) => [
    primaryKey({
      columns: [
        t.workspaceId,
        t.batchId,
        t.evidenceId,
        t.revision,
        t.targetType,
        t.targetId,
        t.targetVersion,
      ],
    }),
    foreignKey({
      columns: [t.workspaceId, t.batchId],
      foreignColumns: [
        intelligenceResearchBatches.workspaceId,
        intelligenceResearchBatches.id,
      ],
      name: "intelligence_observation_batch_fk",
    }),
    foreignKey({
      columns: [t.workspaceId, t.evidenceId, t.revision],
      foreignColumns: [
        intelligenceEvidenceRevisions.workspaceId,
        intelligenceEvidenceRevisions.evidenceId,
        intelligenceEvidenceRevisions.revision,
      ],
      name: "intelligence_observation_revision_fk",
    }),
    foreignKey({
      columns: [t.workspaceId, t.competitorId],
      foreignColumns: [
        intelligenceCompetitors.workspaceId,
        intelligenceCompetitors.id,
      ],
      name: "intelligence_observation_competitor_fk",
    }),
    check(
      "intelligence_observation_target_ck",
      sql`(${t.targetType}='competitor' and ${t.competitorId}=${t.targetId}) or (${t.targetType}<>'competitor' and ${t.competitorId} is null)`,
    ),
    check("intelligence_observation_version_ck", sql`${t.targetVersion}>0`),
  ],
);

export const intelligenceMutationReceipts = pgTable(
  "intelligence_mutation_receipts",
  {
    workspaceId: tenantId(),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id),
    operation: varchar("operation", { length: 64 }).notNull(),
    key: varchar("key", { length: 128 }).notNull(),
    inputDigest: varchar("input_digest", { length: 128 }),
    state: varchar("state", { length: 16 }).default("committed").notNull(),
    result: jsonb("result").$type<Record<string, unknown> | null>(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: created(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.actorId, t.operation, t.key] }),
    check(
      "intelligence_receipt_state_ck",
      sql`${t.state} in ('committed','scrubbed')`,
    ),
    check(
      "intelligence_receipt_scrubbed_ck",
      sql`${t.state}<>'scrubbed' or (${t.inputDigest} is null and ${t.result} is null)`,
    ),
    check(
      "intelligence_receipt_state_ck",
      sql`${t.state} in ('committed','scrubbed')`,
    ),
  ],
);

export const intelligenceReceiptSources = pgTable(
  "intelligence_receipt_sources",
  {
    workspaceId: tenantId(),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id),
    operation: varchar("operation", { length: 64 }).notNull(),
    key: varchar("key", { length: 128 }).notNull(),
    evidenceId: uuid("evidence_id").notNull(),
    insightId: uuid("insight_id"),
  },
  (t) => [
    primaryKey({
      columns: [t.workspaceId, t.actorId, t.operation, t.key, t.evidenceId],
    }),
    foreignKey({
      columns: [t.workspaceId, t.actorId, t.operation, t.key],
      foreignColumns: [
        intelligenceMutationReceipts.workspaceId,
        intelligenceMutationReceipts.actorId,
        intelligenceMutationReceipts.operation,
        intelligenceMutationReceipts.key,
      ],
      name: "intelligence_receipt_source_receipt_fk",
    }),
    foreignKey({
      columns: [t.workspaceId, t.evidenceId],
      foreignColumns: [
        intelligenceEvidence.workspaceId,
        intelligenceEvidence.id,
      ],
      name: "intelligence_receipt_source_evidence_fk",
    }),
    foreignKey({
      columns: [t.workspaceId, t.insightId],
      foreignColumns: [
        intelligenceInsights.workspaceId,
        intelligenceInsights.id,
      ],
      name: "intelligence_receipt_source_insight_fk",
    }),
  ],
);

export const intelligenceInvalidationOutbox = pgTable(
  "intelligence_invalidation_outbox",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: tenantId(),
    generation: integer("generation").notNull(),
    eventType: varchar("event_type", { length: 16 }).notNull(),
    evidenceId: uuid("evidence_id"),
    insightId: uuid("insight_id"),
    destination: varchar("destination", { length: 48 }).notNull(),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    consumerReceiptId: varchar("consumer_receipt_id", { length: 256 }),
    consumerGeneration: integer("consumer_generation"),
    attempts: integer("attempts").default(0).notNull(),
    safeError: varchar("safe_error", { length: 64 }),
    createdAt: created(),
  },
  (t) => [
    index("intelligence_outbox_pending_idx")
      .on(t.createdAt)
      .where(sql`${t.acknowledgedAt} is null`),
    foreignKey({
      columns: [t.workspaceId, t.evidenceId],
      foreignColumns: [
        intelligenceEvidence.workspaceId,
        intelligenceEvidence.id,
      ],
      name: "intelligence_outbox_evidence_fk",
    }),
    foreignKey({
      columns: [t.workspaceId, t.insightId],
      foreignColumns: [
        intelligenceInsights.workspaceId,
        intelligenceInsights.id,
      ],
      name: "intelligence_outbox_insight_fk",
    }),
    check(
      "intelligence_outbox_event_ck",
      sql`${t.eventType} in ('corrected','redacted')`,
    ),
    check(
      "intelligence_outbox_ack_receipt_ck",
      sql`${t.acknowledgedAt} is null or (${t.consumerReceiptId} is not null and ${t.consumerGeneration} >= ${t.generation})`,
    ),
    foreignKey({
      columns: [t.workspaceId, t.evidenceId],
      foreignColumns: [
        intelligenceEvidence.workspaceId,
        intelligenceEvidence.id,
      ],
      name: "intelligence_outbox_evidence_fk",
    }),
    foreignKey({
      columns: [t.workspaceId, t.insightId],
      foreignColumns: [
        intelligenceInsights.workspaceId,
        intelligenceInsights.id,
      ],
      name: "intelligence_outbox_insight_fk",
    }),
  ],
);

export const intelligenceResearchSettlementEvidence = pgTable(
  "intelligence_research_settlement_evidence",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: tenantId(),
    jobId: uuid("job_id").notNull(),
    reservationId: uuid("reservation_id").notNull(),
    batchId: uuid("batch_id").notNull(),
    catalogAction: varchar("catalog_action", { length: 48 }).notNull(),
    provider: varchar("provider", { length: 48 }).notNull(),
    purpose: varchar("purpose", { length: 32 }).notNull(),
    configRevision: varchar("config_revision", { length: 128 }).notNull(),
    generation: integer("generation").notNull(),
    committedGeneration: integer("committed_generation").notNull(),
    fenceToken: uuid("fence_token").notNull(),
    fenceVersion: integer("fence_version").notNull(),
    providerRequestId: varchar("provider_request_id", { length: 256 }),
    usageReference: varchar("usage_reference", { length: 256 }),
    providerUnits: varchar("provider_units", { length: 16 }),
    outcome: varchar("outcome", { length: 16 }).notNull(),
    createdAt: created(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    uniqueIndex("intelligence_research_settlement_job_uq").on(t.workspaceId, t.jobId),
    uniqueIndex("intelligence_research_settlement_reservation_uq").on(t.reservationId),
    foreignKey({
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [intelligenceResearchJobs.workspaceId, intelligenceResearchJobs.id],
      name: "intelligence_research_settlement_job_fk",
    }),
    foreignKey({
      columns: [t.workspaceId, t.batchId],
      foreignColumns: [intelligenceResearchBatches.workspaceId, intelligenceResearchBatches.id],
      name: "intelligence_research_settlement_batch_fk",
    }),
    check("intelligence_research_settlement_action_ck", sql`${t.catalogAction}='intelligence.research'`),
    check("intelligence_research_settlement_outcome_ck", sql`${t.outcome} in ('billable','unknown')`),
    check("intelligence_research_settlement_generation_ck", sql`${t.generation}>0 and ${t.committedGeneration}>=${t.generation} and ${t.fenceVersion}>0`),
    check(
      "intelligence_research_settlement_provider_units_ck",
      sql`${t.providerUnits} is null or ${t.providerUnits} ~ '^[1-9][0-9]{0,2}$' or ${t.providerUnits}='1000'`,
    ),
    check(
      "intelligence_research_settlement_usage_ck",
      sql`${t.outcome}<>'billable' or (${t.providerRequestId} is not null and ${t.usageReference} is not null and ${t.providerRequestId}=${t.usageReference} and ${t.providerUnits} is not null)`,
    ),
  ],
);
