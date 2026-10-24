import { sql } from "drizzle-orm";
import {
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

const tenantId = () => uuid("workspace_id").notNull();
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
  ],
);

export const intelligenceEvidence = pgTable(
  "intelligence_evidence",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: tenantId(),
    kind: varchar("kind", { length: 32 }).notNull(),
    origin: varchar("origin", { length: 16 }).notNull(),
    currentRevision: integer("current_revision").default(1).notNull(),
    version: integer("version").default(1).notNull(),
    redactedAt: timestamp("redacted_at", { withTimezone: true }),
    createdAt: created(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.id] })],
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
  (t) => [primaryKey({ columns: [t.workspaceId, t.evidenceId, t.revision] })],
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
  (t) => [primaryKey({ columns: [t.workspaceId, t.id] })],
);

export const intelligenceInsightSources = pgTable(
  "intelligence_insight_sources",
  {
    workspaceId: tenantId(),
    insightId: uuid("insight_id").notNull(),
    evidenceId: uuid("evidence_id").notNull(),
    revision: integer("revision").notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.insightId, t.evidenceId] })],
);

export const intelligenceResearchJobs = pgTable(
  "intelligence_research_jobs",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: tenantId(),
    requestedBy: uuid("requested_by").notNull(),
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
    index("intelligence_jobs_queue_idx")
      .on(t.queuedAt)
      .where(sql`${t.state} in ('queued','running')`),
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
  ],
);

export const intelligenceMutationReceipts = pgTable(
  "intelligence_mutation_receipts",
  {
    workspaceId: tenantId(),
    actorId: uuid("actor_id").notNull(),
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
  ],
);

export const intelligenceReceiptSources = pgTable(
  "intelligence_receipt_sources",
  {
    workspaceId: tenantId(),
    actorId: uuid("actor_id").notNull(),
    operation: varchar("operation", { length: 64 }).notNull(),
    key: varchar("key", { length: 128 }).notNull(),
    evidenceId: uuid("evidence_id").notNull(),
    insightId: uuid("insight_id"),
  },
  (t) => [
    primaryKey({
      columns: [t.workspaceId, t.actorId, t.operation, t.key, t.evidenceId],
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
    attempts: integer("attempts").default(0).notNull(),
    safeError: varchar("safe_error", { length: 64 }),
    createdAt: created(),
  },
  (t) => [
    index("intelligence_outbox_pending_idx")
      .on(t.createdAt)
      .where(sql`${t.acknowledgedAt} is null`),
  ],
);
