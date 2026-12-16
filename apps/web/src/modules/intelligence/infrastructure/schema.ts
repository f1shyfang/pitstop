import { sql as paritySql } from "drizzle-orm";
import {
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
  smallint,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { identityWorkspaces } from "@/modules/identity/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";
import { intelligenceAudienceOpportunities } from "./audience-opportunity-schema";

const tenantId = () => uuid("workspace_id").notNull();
const created = (name = "created_at") =>
  timestamp(name, { withTimezone: true }).defaultNow().notNull();

export const intelligenceWorkspaceState = pgTable(
  "intelligence_workspace_state",
  {
    workspaceId: tenantId().notNull(),
    generation: integer("generation").default(1).notNull(),
    audienceSetVersion: integer("audience_set_version").default(1).notNull(),
    updatedAt: created("updated_at"),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "intelligence_state_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityCheck(
      "intelligence_workspace_state_audience_set_version_check",
      paritySql.raw("audience_set_version > 0"),
    ),
    parityCheck(
      "intelligence_workspace_state_generation_check",
      paritySql.raw("generation > 0"),
    ),
    parityPrimaryKey({
      name: "intelligence_workspace_state_pkey",
      columns: [t.workspaceId],
    }),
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
    updatedAt: created("updated_at"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "intelligence_competitor_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityCheck(
      "intelligence_competitors_meta_page_id_check",
      paritySql.raw(
        "meta_page_id IS NULL OR meta_page_id::text ~ '^[0-9]{1,32}$'::text",
      ),
    ),
    parityCheck(
      "intelligence_competitors_name_check",
      paritySql.raw(
        "length(btrim(name::text)) >= 1 AND length(btrim(name::text)) <= 160",
      ),
    ),
    parityCheck(
      "intelligence_competitors_normalized_website_check",
      paritySql.raw(
        "normalized_website IS NULL OR length(normalized_website::text) <= 2048",
      ),
    ),
    parityPrimaryKey({
      name: "intelligence_competitors_pkey",
      columns: [t.workspaceId, t.id],
    }),
    parityCheck(
      "intelligence_competitors_version_check",
      paritySql.raw("version > 0"),
    ),
    parityIndex("intelligence_competitors_active_idx")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("created_at"),
        paritySql.raw("id"),
      )
      .where(paritySql.raw("archived_at IS NULL")),
    parityUniqueIndex("intelligence_competitors_active_site_uq")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("normalized_website"),
      )
      .where(
        paritySql.raw("archived_at IS NULL AND normalized_website IS NOT NULL"),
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
    updatedAt: created("updated_at"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "intelligence_audience_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityCheck(
      "intelligence_audiences_name_check",
      paritySql.raw(
        "length(btrim(name::text)) >= 1 AND length(btrim(name::text)) <= 160",
      ),
    ),
    parityCheck(
      "intelligence_audiences_normalized_name_check",
      paritySql.raw(
        "length(btrim(normalized_name::text)) >= 1 AND length(btrim(normalized_name::text)) <= 320",
      ),
    ),
    parityPrimaryKey({
      name: "intelligence_audiences_pkey",
      columns: [t.workspaceId, t.id],
    }),
    parityCheck(
      "intelligence_audiences_position_check",
      paritySql.raw('"position" >= 0'),
    ),
    parityCheck(
      "intelligence_audiences_position_check1",
      paritySql.raw('"position" >= 0'),
    ),
    parityCheck(
      "intelligence_audiences_version_check",
      paritySql.raw("version > 0"),
    ),
    parityCheck(
      "intelligence_audiences_version_check1",
      paritySql.raw("version > 0"),
    ),
    parityUniqueIndex("intelligence_audiences_active_name_uq")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("normalized_name"),
      )
      .where(paritySql.raw("archived_at IS NULL")),
    parityIndex("intelligence_audiences_order_idx")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw('"position"'),
      )
      .where(paritySql.raw("archived_at IS NULL")),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "intelligence_evidence_current_revision_check",
      paritySql.raw("current_revision > 0"),
    ),
    parityCheck(
      "intelligence_evidence_kind_check",
      paritySql.raw(
        "kind::text = ANY (ARRAY['manual_customer'::character varying, 'competitor_ad'::character varying, 'trend_source'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "intelligence_evidence_origin_check",
      paritySql.raw(
        "origin::text = ANY (ARRAY['manual'::character varying, 'provider'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "intelligence_evidence_pkey",
      columns: [t.workspaceId, t.id],
    }),
    parityCheck(
      "intelligence_evidence_version_check",
      paritySql.raw("version > 0"),
    ),
    parityForeignKey({
      name: "intelligence_evidence_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityUniqueIndex("intelligence_evidence_digest_identity_uq")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("provider"),
        paritySql.raw("provider_version"),
        paritySql.raw("identity_digest"),
      )
      .where(
        paritySql.raw(
          "provider IS NOT NULL AND provider_version IS NOT NULL AND external_id IS NULL AND identity_digest IS NOT NULL",
        ),
      ),
    parityUniqueIndex("intelligence_evidence_provider_identity_uq")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("provider"),
        paritySql.raw("provider_version"),
        paritySql.raw("external_id"),
      )
      .where(
        paritySql.raw(
          "provider IS NOT NULL AND provider_version IS NOT NULL AND external_id IS NOT NULL",
        ),
      ),
  ],
);

// Historical observations without a window stay explicitly incomplete.
const observationPeriod = () => ({
  windowStart: timestamp("window_start", { withTimezone: true }),
  windowEnd: timestamp("window_end", { withTimezone: true }),
  limitations: varchar("limitations", { length: 2000 }),
});
const periodOrder = paritySql.raw(
  "(window_start IS NULL AND window_end IS NULL) OR (window_start IS NOT NULL AND window_end IS NOT NULL AND isfinite(window_start) AND isfinite(window_end) AND window_start <= window_end)",
);
const limitsPresent = paritySql.raw(
  "limitations IS NULL OR limitations::text ~ '[^[:space:]]'::text",
);

export const intelligenceEvidenceRevisions = pgTable(
  "intelligence_evidence_revisions",
  {
    workspaceId: tenantId(),
    evidenceId: uuid("evidence_id").notNull(),
    revision: integer("revision").notNull(),
    // Nullable only for historical revisions with unclassifiable provenance.
    // Canonical SQL requires an explicit, immutable class on new revisions.
    sourceClass: varchar("source_class", { length: 24 }),
    excerpt: varchar("excerpt", { length: 10000 }),
    payload: jsonb("payload").$type<Record<string, unknown> | null>(),
    referenceUrl: varchar("reference_url", { length: 2048 }),
    observedAt: timestamp("observed_at", { withTimezone: true }),
    capturedAt: created("captured_at"),
    origin: varchar("origin", { length: 16 }).notNull(),
    provider: varchar("provider", { length: 48 }),
    providerVersion: varchar("provider_version", { length: 64 }),
    externalId: varchar("external_id", { length: 256 }),
    dedupeDigest: varchar("dedupe_digest", { length: 128 }),
    ...observationPeriod(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck("intelligence_revision_window_ck", periodOrder),
    parityCheck("intelligence_revision_limits_ck", limitsPresent),
    parityCheck(
      "intelligence_evidence_revisions_payload_check",
      paritySql.raw("payload IS NULL OR octet_length(payload::text) <= 65536"),
    ),
    parityPrimaryKey({
      name: "intelligence_evidence_revisions_pkey",
      columns: [t.workspaceId, t.evidenceId, t.revision],
    }),
    parityCheck(
      "intelligence_evidence_revisions_revision_check",
      paritySql.raw("revision > 0"),
    ),
    parityForeignKey({
      name: "intelligence_evidence_revisions_workspace_id_evidence_id_fkey",
      columns: [t.workspaceId, t.evidenceId],
      foreignColumns: [
        intelligenceEvidence.workspaceId,
        intelligenceEvidence.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "intelligence_revision_source_class_ck",
      paritySql.raw(
        "source_class IS NULL OR (source_class::text = ANY (ARRAY['manual_review'::character varying, 'manual_observation'::character varying, 'discovered_source'::character varying, 'competitor_ad'::character varying]::text[]))",
      ),
    ),
    parityForeignKey({
      name: "intelligence_revision_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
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
    updatedAt: created("updated_at"),
    ...observationPeriod(),
    method: varchar("method", { length: 2000 }),
    sampleCount: integer("sample_count"),
  },
  (t): ParityExtraConfig[] => [
    parityCheck("intelligence_insight_window_ck", periodOrder),
    parityCheck("intelligence_insight_limits_ck", limitsPresent),
    parityCheck(
      "intelligence_insight_method_ck",
      paritySql.raw("method IS NULL OR method::text ~ '[^[:space:]]'::text"),
    ),
    parityCheck(
      "intelligence_insight_count_ck",
      paritySql.raw(
        "sample_count IS NULL OR (sample_count >= 1 AND sample_count <= 1000000)",
      ),
    ),
    parityCheck(
      "intelligence_insight_redacted_details_ck",
      paritySql.raw(
        "status::text <> 'redacted'::text OR (window_start IS NULL AND window_end IS NULL AND limitations IS NULL AND method IS NULL AND sample_count IS NULL)",
      ),
    ),
    parityForeignKey({
      name: "intelligence_insight_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityCheck(
      "intelligence_insights_derivation_check",
      paritySql.raw(
        "derivation::text = ANY (ARRAY['manual'::character varying, 'provider'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "intelligence_insights_kind_check",
      paritySql.raw(
        "kind::text = ANY (ARRAY['customer'::character varying, 'trend'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "intelligence_insights_pkey",
      columns: [t.workspaceId, t.id],
    }),
    parityCheck(
      "intelligence_insights_status_check",
      paritySql.raw(
        "status::text = ANY (ARRAY['draft'::character varying, 'accepted'::character varying, 'stale'::character varying, 'archived'::character varying, 'redacted'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "intelligence_insights_version_check",
      paritySql.raw("version > 0"),
    ),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "intelligence_insight_source_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "intelligence_insight_sources_pkey",
      columns: [t.workspaceId, t.insightId, t.evidenceId],
    }),
    parityForeignKey({
      name: "intelligence_insight_sources_workspace_id_evidence_id_revi_fkey",
      columns: [t.workspaceId, t.evidenceId, t.revision],
      foreignColumns: [
        intelligenceEvidenceRevisions.workspaceId,
        intelligenceEvidenceRevisions.evidenceId,
        intelligenceEvidenceRevisions.revision,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "intelligence_insight_sources_workspace_id_insight_id_fkey",
      columns: [t.workspaceId, t.insightId],
      foreignColumns: [
        intelligenceInsights.workspaceId,
        intelligenceInsights.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
  ],
);

export const intelligenceResearchJobs = pgTable(
  "intelligence_research_jobs",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: tenantId(),
    requestedBy: uuid("requested_by").notNull(),
    type: varchar("type", { length: 32 }).notNull(),
    accountingProtocol: varchar("accounting_protocol", { length: 32 })
      .default("legacy")
      .notNull(),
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
    queuedAt: created("queued_at"),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "intelligence_job_lifecycle_ck",
      paritySql.raw(
        "state::text = 'queued'::text AND started_at IS NULL AND finished_at IS NULL OR state::text = 'running'::text AND started_at IS NOT NULL AND finished_at IS NULL OR (state::text = ANY (ARRAY['succeeded'::character varying, 'partial'::character varying, 'failed'::character varying, 'cancelled'::character varying]::text[])) AND finished_at IS NOT NULL",
      ),
    ),
    parityForeignKey({
      name: "intelligence_job_requester_fk",
      columns: [t.requestedBy],
      foreignColumns: [users.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "intelligence_job_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityCheck(
      "intelligence_jobs_accounting_protocol_ck",
      paritySql.raw(
        "accounting_protocol::text = ANY (ARRAY['legacy'::character varying, 'pilot_research_v1'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "intelligence_jobs_pilot_intent_ck",
      paritySql.raw(
        "accounting_protocol::text <> 'pilot_research_v1'::text OR generation > 0 AND config_revision::text ~ '^[0-9a-f]{64}$'::text",
      ),
    ),
    parityCheck(
      "intelligence_research_jobs_attempt_check",
      paritySql.raw("attempt >= 0 AND attempt <= 1"),
    ),
    parityPrimaryKey({
      name: "intelligence_research_jobs_pkey",
      columns: [t.workspaceId, t.id],
    }),
    parityCheck(
      "intelligence_research_jobs_state_check",
      paritySql.raw(
        "state::text = ANY (ARRAY['queued'::character varying, 'running'::character varying, 'succeeded'::character varying, 'partial'::character varying, 'failed'::character varying, 'cancelled'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "intelligence_research_jobs_type_check",
      paritySql.raw(
        "type::text = ANY (ARRAY['competitor_ads'::character varying, 'customer_analysis'::character varying, 'trends'::character varying, 'customer_sources'::character varying, 'trend_sources'::character varying]::text[])",
      ),
    ),
    parityUniqueIndex("intelligence_jobs_active_scope_uq")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("type"),
        paritySql.raw("scope_hash"),
      )
      .where(
        paritySql.raw(
          "state::text = ANY (ARRAY['queued'::character varying, 'running'::character varying]::text[])",
        ),
      ),
    parityIndex("intelligence_jobs_queue_idx")
      .using("btree", paritySql.raw("queued_at"))
      .where(
        paritySql.raw(
          "state::text = ANY (ARRAY['queued'::character varying, 'running'::character varying]::text[])",
        ),
      ),
  ],
);

export const intelligenceResearchBatches = pgTable(
  "intelligence_research_batches",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: tenantId(),
    jobId: uuid("job_id").notNull(),
    childOrdinal: smallint("child_ordinal"),
    outcome: varchar("outcome", { length: 16 }).notNull(),
    receivedAt: created("received_at"),
    returnedCount: integer("returned_count").notNull(),
    insertedCount: integer("inserted_count").notNull(),
    incompleteReason: varchar("incomplete_reason", { length: 64 }),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "intelligence_batch_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityCheck(
      "intelligence_research_batches_inserted_count_check",
      paritySql.raw("inserted_count >= 0 AND inserted_count <= 100"),
    ),
    parityCheck(
      "intelligence_research_batches_outcome_check",
      paritySql.raw(
        "outcome::text = ANY (ARRAY['succeeded'::character varying, 'partial'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "intelligence_research_batches_pkey",
      columns: [t.workspaceId, t.id],
    }),
    parityCheck(
      "intelligence_research_batches_returned_count_check",
      paritySql.raw("returned_count >= 0 AND returned_count <= 100"),
    ),
    parityForeignKey({
      name: "intelligence_research_batches_workspace_id_job_id_fkey",
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [
        intelligenceResearchJobs.workspaceId,
        intelligenceResearchJobs.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique("intelligence_research_batches_child_uq")
      .on(t.workspaceId, t.jobId, t.childOrdinal)
      .nullsNotDistinct(),
    parityCheck(
      "intelligence_research_batches_child_ck",
      paritySql.raw(
        "child_ordinal IS NULL OR (child_ordinal >= 0 AND child_ordinal <= 9)",
      ),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "intelligence_job_input_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityForeignKey({
      name: "intelligence_research_job_inp_workspace_id_source_evidence_fkey",
      columns: [t.workspaceId, t.sourceEvidenceId, t.sourceRevision],
      foreignColumns: [
        intelligenceEvidenceRevisions.workspaceId,
        intelligenceEvidenceRevisions.evidenceId,
        intelligenceEvidenceRevisions.revision,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "intelligence_research_job_input_workspace_id_competitor_id_fkey",
      columns: [t.workspaceId, t.competitorId],
      foreignColumns: [
        intelligenceCompetitors.workspaceId,
        intelligenceCompetitors.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "intelligence_research_job_inputs_check",
      paritySql.raw(
        "target_type::text = 'competitor'::text AND competitor_id IS NOT NULL AND target_version IS NOT NULL AND source_evidence_id IS NULL AND source_revision IS NULL OR target_type::text = 'source'::text AND competitor_id IS NULL AND target_version IS NULL AND source_evidence_id IS NOT NULL AND source_revision IS NOT NULL",
      ),
    ),
    parityPrimaryKey({
      name: "intelligence_research_job_inputs_pkey",
      columns: [t.workspaceId, t.jobId, t.position],
    }),
    parityCheck(
      "intelligence_research_job_inputs_position_check",
      paritySql.raw('"position" >= 0'),
    ),
    parityForeignKey({
      name: "intelligence_research_job_inputs_workspace_id_job_id_fkey",
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [
        intelligenceResearchJobs.workspaceId,
        intelligenceResearchJobs.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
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
    capturedAt: created("captured_at"),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "intelligence_batch_observatio_workspace_id_evidence_id_rev_fkey",
      columns: [t.workspaceId, t.evidenceId, t.revision],
      foreignColumns: [
        intelligenceEvidenceRevisions.workspaceId,
        intelligenceEvidenceRevisions.evidenceId,
        intelligenceEvidenceRevisions.revision,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "intelligence_batch_observations_check",
      paritySql.raw(
        "target_type::text = 'competitor'::text AND competitor_id = target_id OR target_type::text <> 'competitor'::text AND competitor_id IS NULL",
      ),
    ),
    parityPrimaryKey({
      name: "intelligence_batch_observations_pkey",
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
    parityCheck(
      "intelligence_batch_observations_target_version_check",
      paritySql.raw("target_version > 0"),
    ),
    parityForeignKey({
      name: "intelligence_batch_observations_workspace_id_batch_id_fkey",
      columns: [t.workspaceId, t.batchId],
      foreignColumns: [
        intelligenceResearchBatches.workspaceId,
        intelligenceResearchBatches.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "intelligence_batch_observations_workspace_id_competitor_id_fkey",
      columns: [t.workspaceId, t.competitorId],
      foreignColumns: [
        intelligenceCompetitors.workspaceId,
        intelligenceCompetitors.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "intelligence_observation_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "intelligence_mutation_receipts_check",
      paritySql.raw(
        "state::text <> 'scrubbed'::text OR input_digest IS NULL AND result IS NULL",
      ),
    ),
    parityPrimaryKey({
      name: "intelligence_mutation_receipts_pkey",
      columns: [t.workspaceId, t.actorId, t.operation, t.key],
    }),
    parityCheck(
      "intelligence_mutation_receipts_state_check",
      paritySql.raw(
        "state::text = ANY (ARRAY['committed'::character varying, 'scrubbed'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "intelligence_receipt_actor_fk",
      columns: [t.actorId],
      foreignColumns: [users.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "intelligence_receipt_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "intelligence_receipt_source_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "intelligence_receipt_sources_pkey",
      columns: [t.workspaceId, t.actorId, t.operation, t.key, t.evidenceId],
    }),
    parityForeignKey({
      name: "intelligence_receipt_sources_workspace_id_actor_id_operati_fkey",
      columns: [t.workspaceId, t.actorId, t.operation, t.key],
      foreignColumns: [
        intelligenceMutationReceipts.workspaceId,
        intelligenceMutationReceipts.actorId,
        intelligenceMutationReceipts.operation,
        intelligenceMutationReceipts.key,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "intelligence_receipt_sources_workspace_id_evidence_id_fkey",
      columns: [t.workspaceId, t.evidenceId],
      foreignColumns: [
        intelligenceEvidence.workspaceId,
        intelligenceEvidence.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "intelligence_receipt_sources_workspace_id_insight_id_fkey",
      columns: [t.workspaceId, t.insightId],
      foreignColumns: [
        intelligenceInsights.workspaceId,
        intelligenceInsights.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
  ],
);

export const intelligenceInvalidationOutbox = pgTable(
  "intelligence_invalidation_outbox",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: tenantId(),
    generation: integer("generation").notNull(),
    researchBatchId: uuid("research_batch_id"),
    eventProtocol: varchar("event_protocol", { length: 24 })
      .default("research_use_v1")
      .notNull(),
    audienceId: uuid("audience_id"),
    opportunityId: uuid("opportunity_id"),
    eventType: varchar("event_type", { length: 16 }).notNull(),
    evidenceId: uuid("evidence_id"),
    insightId: uuid("insight_id"),
    destination: varchar("destination", { length: 48 }).notNull(),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    consumerReceiptId: varchar("consumer_receipt_id", { length: 256 }),
    consumerGeneration: integer("consumer_generation"),
    attempts: integer("attempts").default(0).notNull(),
    safeError: varchar("safe_error", { length: 64 }),
    nextAttemptAt: created("next_attempt_at"),
    createdAt: created(),
  },
  (t): ParityExtraConfig[] => [
    parityUniqueIndex("intelligence_outbox_research_generation_uq")
      .on(t.workspaceId, t.generation)
      .where(paritySql`${t.researchBatchId} IS NOT NULL`),
    parityForeignKey({
      name: "intelligence_outbox_research_batch_fk",
      columns: [t.workspaceId, t.researchBatchId],
      foreignColumns: [
        intelligenceResearchBatches.workspaceId,
        intelligenceResearchBatches.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "intelligence_outbox_research_batch_ck",
      paritySql`${t.researchBatchId} IS NULL OR (${t.eventProtocol}='research_use_v1' AND ${t.eventType}='corrected' AND ${t.destination}='planning' AND ${t.evidenceId} IS NOT NULL)`,
    ),
    parityUniqueIndex("intelligence_outbox_tenant_event_uq").on(
      t.workspaceId,
      t.id,
    ),
    parityIndex("intelligence_outbox_planning_retry_due_idx")
      .on(t.nextAttemptAt, t.attempts, t.createdAt, t.id)
      .where(
        paritySql`${t.acknowledgedAt} IS NULL AND ${t.destination}::text = 'planning'::text`,
      ),
    parityCheck(
      "intelligence_outbox_protocol_ck",
      paritySql`${t.eventProtocol} IN ('legacy','research_use_v1')`,
    ),
    parityCheck(
      "intelligence_outbox_v1_locator_ck",
      paritySql`${t.eventProtocol}='legacy' OR (num_nonnulls(${t.evidenceId},${t.insightId},${t.audienceId},${t.opportunityId})=1 AND ((${t.eventType} IN ('corrected','redacted') AND (${t.evidenceId} IS NOT NULL OR ${t.insightId} IS NOT NULL)) OR (${t.eventType}='invalidated' AND (${t.insightId} IS NOT NULL OR ${t.audienceId} IS NOT NULL OR ${t.opportunityId} IS NOT NULL))))`,
    ),
    parityForeignKey({
      name: "intelligence_outbox_audience_fk",
      columns: [t.workspaceId, t.audienceId],
      foreignColumns: [
        intelligenceAudiences.workspaceId,
        intelligenceAudiences.id,
      ],
    }),
    parityForeignKey({
      name: "intelligence_outbox_opportunity_fk",
      columns: [t.workspaceId, t.opportunityId],
      foreignColumns: [
        intelligenceAudienceOpportunities.workspaceId,
        intelligenceAudienceOpportunities.id,
      ],
    }),

    parityCheck(
      "intelligence_invalidation_outbox_check",
      paritySql.raw(
        "acknowledged_at IS NULL OR consumer_receipt_id IS NOT NULL AND consumer_generation >= generation",
      ),
    ),
    parityCheck(
      "intelligence_outbox_event_ck",
      paritySql.raw(
        "event_type::text = ANY (ARRAY['corrected'::character varying, 'redacted'::character varying, 'invalidated'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "intelligence_invalidation_outbox_pkey",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "intelligence_outbox_evidence_fk",
      columns: [t.workspaceId, t.evidenceId],
      foreignColumns: [
        intelligenceEvidence.workspaceId,
        intelligenceEvidence.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "intelligence_outbox_insight_fk",
      columns: [t.workspaceId, t.insightId],
      foreignColumns: [
        intelligenceInsights.workspaceId,
        intelligenceInsights.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "intelligence_outbox_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityIndex("intelligence_outbox_pending_idx")
      .using("btree", paritySql.raw("created_at"))
      .where(paritySql.raw("acknowledged_at IS NULL")),
  ],
);

export const intelligenceEvidenceErasures = pgTable(
  "intelligence_evidence_erasures",
  {
    workspaceId: tenantId(),
    evidenceId: uuid("evidence_id").notNull(),
    keyId: varchar("key_id", { length: 64 }).notNull(),
    protocol: varchar("protocol", { length: 32 })
      .default("intelligence-erasure-v1")
      .notNull(),
    reason: varchar("reason", { length: 24 }).default("redacted").notNull(),
    createdAt: created(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "intelligence_evidence_erasures_pkey",
      columns: [t.workspaceId, t.evidenceId],
    }),
    parityUnique("intelligence_erasure_key_binding_uq").on(
      t.workspaceId,
      t.evidenceId,
      t.keyId,
    ),
    parityForeignKey({
      name: "intelligence_erasure_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    }).onDelete("cascade"),
    parityForeignKey({
      name: "intelligence_erasure_evidence_fk",
      columns: [t.workspaceId, t.evidenceId],
      foreignColumns: [
        intelligenceEvidence.workspaceId,
        intelligenceEvidence.id,
      ],
    }).onDelete("cascade"),
    parityCheck(
      "intelligence_erasure_key_check",
      paritySql.raw("key_id ~ '^[0-9a-f]{64}$'"),
    ),
    parityCheck(
      "intelligence_erasure_protocol_check",
      paritySql.raw("protocol = 'intelligence-erasure-v1'"),
    ),
    parityCheck(
      "intelligence_erasure_reason_check",
      paritySql.raw("reason = 'redacted'"),
    ),
    parityIndex("intelligence_erasure_required_keys_idx").on(
      t.workspaceId,
      t.keyId,
    ),
  ],
);

export const intelligenceErasureTombstones = pgTable(
  "intelligence_erasure_tombstones",
  {
    workspaceId: tenantId(),
    evidenceId: uuid("evidence_id").notNull(),
    keyId: varchar("key_id", { length: 64 }).notNull(),
    tokenKind: varchar("token_kind", { length: 24 }).notNull(),
    provider: varchar("provider", { length: 48 }).default("").notNull(),
    providerVersion: varchar("provider_version", { length: 64 })
      .default("")
      .notNull(),
    digest: varchar("digest", { length: 64 }).notNull(),
    createdAt: created(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "intelligence_erasure_tombstones_pkey",
      columns: [
        t.workspaceId,
        t.evidenceId,
        t.tokenKind,
        t.provider,
        t.providerVersion,
        t.digest,
      ],
    }),
    parityForeignKey({
      name: "intelligence_tombstone_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    }).onDelete("cascade"),
    parityForeignKey({
      name: "intelligence_tombstone_coverage_fk",
      columns: [t.workspaceId, t.evidenceId, t.keyId],
      foreignColumns: [
        intelligenceEvidenceErasures.workspaceId,
        intelligenceEvidenceErasures.evidenceId,
        intelligenceEvidenceErasures.keyId,
      ],
    }).onDelete("cascade"),
    parityCheck(
      "intelligence_tombstone_key_check",
      paritySql.raw("key_id ~ '^[0-9a-f]{64}$'"),
    ),
    parityCheck(
      "intelligence_tombstone_digest_check",
      paritySql.raw("digest ~ '^[0-9a-f]{64}$'"),
    ),
    parityCheck(
      "intelligence_tombstone_kind_check",
      paritySql.raw(
        "token_kind IN ('external_id','source_url','excerpt','content')",
      ),
    ),
    parityCheck(
      "intelligence_tombstone_scope_check",
      paritySql.raw(
        "(token_kind = 'external_id' AND length(provider) > 0) OR (token_kind <> 'external_id' AND provider = '' AND provider_version = '')",
      ),
    ),
    parityIndex("intelligence_tombstone_lookup_idx").on(
      t.workspaceId,
      t.keyId,
      t.tokenKind,
      t.provider,
      t.digest,
    ),
  ],
);

export * from "./audience-opportunity-schema";
export * from "./pilot-research-schema";
