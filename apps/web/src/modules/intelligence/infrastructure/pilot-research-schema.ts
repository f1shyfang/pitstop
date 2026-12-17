import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  integer,
  type PgTableExtraConfigValue,
  pgTable,
  primaryKey,
  smallint,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { billingPilotReservations } from "@/modules/billing/infrastructure/pilot-schema";
import { users } from "@/modules/users/infrastructure/schema";
import {
  intelligenceBatchObservations,
  intelligenceCompetitors,
  intelligenceResearchJobs,
} from "./schema";

const workspaceId = () => uuid("workspace_id").notNull();
const producerVersion = () =>
  bigint("producer_version", { mode: "bigint" }).notNull();
const reconciliationEpoch = () =>
  bigint("reconciliation_epoch", { mode: "bigint" }).notNull();
const creationTransactionId = () =>
  bigint("creation_transaction_id", { mode: "bigint" })
    .default(sql`txid_current()`)
    .notNull();
const clockTime = (name: string) =>
  timestamp(name, { withTimezone: true })
    .default(sql`clock_timestamp()`)
    .notNull();

// Canonical SQL owns deferred FKs, transition/COMMIT guards and proof immutability.
// Drizzle models the FK identities but cannot express their required deferrability.
export const intelligencePilotResearchOperations = pgTable(
  "intelligence_pilot_research_operations",
  {
    workspaceId: workspaceId(),
    jobId: uuid("job_id").notNull(),
    reservationId: uuid("reservation_id").notNull(),
    grantId: uuid("grant_id").notNull(),
    protocol: varchar("protocol", { length: 32 }).notNull(),
    policyHash: varchar("policy_hash", { length: 64 }).notNull(),
    intentHash: varchar("intent_hash", { length: 64 }).notNull(),
    planHash: varchar("plan_hash", { length: 64 }).notNull(),
    plannedCount: smallint("planned_count").notNull(),
    semanticScopeHash: varchar("semantic_scope_hash", { length: 64 }).notNull(),
    scopeKeyId: varchar("scope_key_id", { length: 64 }).notNull(),
    producerVersion: producerVersion().default(sql`1`),
    reconciliationEpoch: reconciliationEpoch().default(sql`0`),
    reconciliationToken: uuid("reconciliation_token"),
    reconciliationLeaseUntil: timestamp("reconciliation_lease_until", {
      withTimezone: true,
    }),
    creationTransactionId: creationTransactionId(),
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
    finalRevisionId: uuid("final_revision_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  // Explicit return type breaks the operations ↔ aggregates inference cycle.
  (t): PgTableExtraConfigValue[] => [
    primaryKey({
      name: "intelligence_pilot_research_operations_pk",
      columns: [t.workspaceId, t.jobId],
    }),
    unique("intelligence_pilot_research_reservation_uq").on(t.reservationId),
    uniqueIndex("intelligence_pilot_research_unresolved_scope_uq")
      .on(t.workspaceId, t.semanticScopeHash)
      .where(sql`${t.finalRevisionId} IS NULL`),
    foreignKey({
      name: "intelligence_pilot_research_job_fk",
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [
        intelligenceResearchJobs.workspaceId,
        intelligenceResearchJobs.id,
      ],
    }),
    foreignKey({
      name: "intelligence_pilot_research_reservation_fk",
      columns: [t.reservationId, t.workspaceId, t.grantId],
      foreignColumns: [
        billingPilotReservations.id,
        billingPilotReservations.workspaceId,
        billingPilotReservations.grantId,
      ],
    }),
    foreignKey({
      name: "intelligence_pilot_research_final_revision_fk",
      columns: [t.workspaceId, t.jobId, t.finalRevisionId],
      foreignColumns: [
        intelligenceResearchAggregates.workspaceId,
        intelligenceResearchAggregates.jobId,
        intelligenceResearchAggregates.revisionId,
      ],
    }),
    check(
      "intelligence_pilot_research_protocol_ck",
      sql`${t.protocol}='pilot_research_v1'`,
    ),
    check(
      "intelligence_pilot_research_hashes_ck",
      sql`${t.policyHash} ~ '^[0-9a-f]{64}$' AND ${t.intentHash} ~ '^[0-9a-f]{64}$' AND ${t.planHash} ~ '^[0-9a-f]{64}$' AND ${t.semanticScopeHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "intelligence_pilot_research_scope_key_ck",
      sql`${t.scopeKeyId} ~ '^[A-Za-z0-9._-]{1,64}$'`,
    ),
    check(
      "intelligence_pilot_research_count_ck",
      sql`${t.plannedCount} BETWEEN 1 AND 10`,
    ),
    check(
      "intelligence_pilot_research_versions_ck",
      sql`${t.producerVersion} BETWEEN 1 AND 9000000000000000 AND ${t.reconciliationEpoch} BETWEEN 0 AND 9000000000000000`,
    ),
    check(
      "intelligence_pilot_research_lease_ck",
      sql`(${t.reconciliationToken} IS NULL AND ${t.reconciliationLeaseUntil} IS NULL) OR (${t.reconciliationToken} IS NOT NULL AND ${t.reconciliationLeaseUntil} IS NOT NULL)`,
    ),
  ],
);

export const intelligenceResearchChildren = pgTable(
  "intelligence_research_children",
  {
    workspaceId: workspaceId(),
    jobId: uuid("job_id").notNull(),
    // The pure plan calls this ordinal; persisted protocol keys use child_ordinal.
    ordinal: smallint("child_ordinal").notNull(),
    provider: varchar("provider", { length: 48 }).notNull(),
    adapterProtocol: varchar("adapter_protocol", { length: 64 }).notNull(),
    targetKind: varchar("target_kind", { length: 16 }).notNull(),
    competitorId: uuid("competitor_id"),
    targetVersion: integer("target_version"),
    queryDigest: varchar("query_digest", { length: 64 }),
    digestKeyId: varchar("digest_key_id", { length: 64 }).notNull(),
    requestDigest: varchar("request_digest", { length: 64 }).notNull(),
  },
  (t) => [
    primaryKey({
      name: "intelligence_research_children_pk",
      columns: [t.workspaceId, t.jobId, t.ordinal],
    }),
    unique("intelligence_research_child_request_uq").on(
      t.workspaceId,
      t.jobId,
      t.requestDigest,
    ),
    unique("intelligence_research_child_competitor_uq").on(
      t.workspaceId,
      t.jobId,
      t.competitorId,
    ),
    foreignKey({
      name: "intelligence_research_child_operation_fk",
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [
        intelligencePilotResearchOperations.workspaceId,
        intelligencePilotResearchOperations.jobId,
      ],
    }),
    foreignKey({
      name: "intelligence_research_child_competitor_fk",
      columns: [t.workspaceId, t.competitorId],
      foreignColumns: [
        intelligenceCompetitors.workspaceId,
        intelligenceCompetitors.id,
      ],
    }),
    check(
      "intelligence_research_child_ordinal_ck",
      sql`${t.ordinal} BETWEEN 0 AND 9`,
    ),
    check(
      "intelligence_research_child_target_ck",
      sql`(${t.targetKind}='competitor' AND ${t.competitorId} IS NOT NULL AND ${t.targetVersion} IS NOT NULL AND ${t.targetVersion}>0 AND ${t.queryDigest} IS NULL AND ${t.provider}='meta_ad_library' AND ${t.adapterProtocol}='meta-ad-library/v1') OR (${t.targetKind}='source' AND ${t.competitorId} IS NULL AND ${t.targetVersion} IS NULL AND ${t.queryDigest} IS NOT NULL AND ${t.provider}='tavily' AND ${t.adapterProtocol}='tavily-source/v1')`,
    ),
    check(
      "intelligence_research_child_digests_ck",
      sql`${t.requestDigest} ~ '^[0-9a-f]{64}$' AND (${t.queryDigest} IS NULL OR ${t.queryDigest} ~ '^[0-9a-f]{64}$') AND ${t.digestKeyId} ~ '^[A-Za-z0-9._-]{1,64}$'`,
    ),
  ],
);

export const intelligenceResearchAuthorizations = pgTable(
  "intelligence_research_authorizations",
  {
    workspaceId: workspaceId(),
    jobId: uuid("job_id").notNull(),
    childOrdinal: smallint("child_ordinal").notNull(),
    dispatchId: uuid("dispatch_id").notNull(),
    attempt: smallint("attempt").notNull(),
    executionFence: uuid("execution_fence").notNull(),
    executionLeaseUntil: timestamp("execution_lease_until", {
      withTimezone: true,
    }).notNull(),
    creationTransactionId: creationTransactionId(),
    authorizedAt: clockTime("authorized_at"),
    requestDigest: varchar("request_digest", { length: 64 }).notNull(),
    producerVersion: producerVersion(),
  },
  (t) => [
    primaryKey({
      name: "intelligence_research_authorizations_pk",
      columns: [t.workspaceId, t.jobId, t.childOrdinal],
    }),
    unique("intelligence_research_authorization_dispatch_uq").on(
      t.workspaceId,
      t.dispatchId,
    ),
    unique("intelligence_research_authorization_child_dispatch_uq").on(
      t.workspaceId,
      t.jobId,
      t.childOrdinal,
      t.dispatchId,
    ),
    foreignKey({
      name: "intelligence_research_authorization_child_fk",
      columns: [t.workspaceId, t.jobId, t.childOrdinal],
      foreignColumns: [
        intelligenceResearchChildren.workspaceId,
        intelligenceResearchChildren.jobId,
        intelligenceResearchChildren.ordinal,
      ],
    }),
    check(
      "intelligence_research_authorization_attempt_ck",
      sql`${t.attempt}=1`,
    ),
    check(
      "intelligence_research_authorization_version_ck",
      sql`${t.producerVersion} BETWEEN 1 AND 9000000000000000`,
    ),
    check(
      "intelligence_research_authorization_digest_ck",
      sql`${t.requestDigest} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export const intelligenceResearchFinalities = pgTable(
  "intelligence_research_finalities",
  {
    workspaceId: workspaceId(),
    jobId: uuid("job_id").notNull(),
    childOrdinal: smallint("child_ordinal").notNull(),
    terminalId: uuid("terminal_id").notNull(),
    terminalKind: varchar("terminal_kind", { length: 24 }).notNull(),
    resultGeneration: integer("result_generation"),
    dispatchId: uuid("dispatch_id"),
    reasonCode: varchar("reason_code", { length: 64 }),
    adapterProtocol: varchar("adapter_protocol", { length: 64 }).notNull(),
    producerVersion: producerVersion(),
    reconciliationEpoch: reconciliationEpoch(),
    outcomeHash: varchar("outcome_hash", { length: 64 }).notNull(),
    recordedAt: clockTime("recorded_at"),
  },
  (t) => [
    primaryKey({
      name: "intelligence_research_finalities_pk",
      columns: [t.workspaceId, t.jobId, t.childOrdinal],
    }),
    unique("intelligence_research_finality_terminal_uq").on(
      t.workspaceId,
      t.terminalId,
    ),
    foreignKey({
      name: "intelligence_research_finality_child_fk",
      columns: [t.workspaceId, t.jobId, t.childOrdinal],
      foreignColumns: [
        intelligenceResearchChildren.workspaceId,
        intelligenceResearchChildren.jobId,
        intelligenceResearchChildren.ordinal,
      ],
    }),
    foreignKey({
      name: "intelligence_research_finality_authorization_fk",
      columns: [t.workspaceId, t.jobId, t.childOrdinal, t.dispatchId],
      foreignColumns: [
        intelligenceResearchAuthorizations.workspaceId,
        intelligenceResearchAuthorizations.jobId,
        intelligenceResearchAuthorizations.childOrdinal,
        intelligenceResearchAuthorizations.dispatchId,
      ],
    }),
    check(
      "intelligence_research_finality_dispatch_ck",
      sql`(${t.terminalKind}='not_submitted' AND ${t.dispatchId} IS NULL) OR (${t.terminalKind} IN ('result','definitive_failure') AND ${t.dispatchId} IS NOT NULL)`,
    ),
    check(
      "intelligence_research_finality_adapter_ck",
      sql`${t.adapterProtocol} IN ('tavily-source/v1','meta-ad-library/v1')`,
    ),
    // Exact admitted reason classifiers and their authority are enforced by canonical SQL/runtime.
    check(
      "intelligence_research_finality_reason_ck",
      sql`${t.reasonCode} IS NULL OR ${t.reasonCode} ~ '^[a-z][a-z0-9_]{0,63}$'`,
    ),
    check(
      "intelligence_research_finality_versions_ck",
      sql`${t.producerVersion} BETWEEN 1 AND 9000000000000000 AND ${t.reconciliationEpoch} BETWEEN 0 AND 9000000000000000`,
    ),
    check(
      "intelligence_research_finality_hash_ck",
      sql`${t.outcomeHash} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export const intelligenceResearchDeliveries = pgTable(
  "intelligence_research_deliveries",
  {
    workspaceId: workspaceId(),
    jobId: uuid("job_id").notNull(),
    childOrdinal: smallint("child_ordinal").notNull(),
    batchId: uuid("batch_id").notNull(),
    evidenceId: uuid("evidence_id").notNull(),
    revision: integer("revision").notNull(),
    targetType: varchar("target_type", { length: 16 }).notNull(),
    targetId: uuid("target_id").notNull(),
    targetVersion: integer("target_version").notNull(),
    deliveryId: uuid("delivery_id").notNull(),
    usabilityProtocol: varchar("usability_protocol", { length: 48 }).notNull(),
    producerVersion: producerVersion(),
    creationTransactionId: creationTransactionId(),
    deliveredAt: clockTime("delivered_at"),
  },
  (t) => [
    primaryKey({
      name: "intelligence_research_deliveries_pk",
      columns: [
        t.workspaceId,
        t.jobId,
        t.childOrdinal,
        t.batchId,
        t.evidenceId,
        t.revision,
        t.targetType,
        t.targetId,
        t.targetVersion,
      ],
    }),
    unique("intelligence_research_delivery_id_uq").on(
      t.workspaceId,
      t.deliveryId,
    ),
    foreignKey({
      name: "intelligence_research_delivery_child_fk",
      columns: [t.workspaceId, t.jobId, t.childOrdinal],
      foreignColumns: [
        intelligenceResearchChildren.workspaceId,
        intelligenceResearchChildren.jobId,
        intelligenceResearchChildren.ordinal,
      ],
    }),
    foreignKey({
      name: "intelligence_research_delivery_observation_fk",
      columns: [
        t.workspaceId,
        t.batchId,
        t.evidenceId,
        t.revision,
        t.targetType,
        t.targetId,
        t.targetVersion,
      ],
      foreignColumns: [
        intelligenceBatchObservations.workspaceId,
        intelligenceBatchObservations.batchId,
        intelligenceBatchObservations.evidenceId,
        intelligenceBatchObservations.revision,
        intelligenceBatchObservations.targetType,
        intelligenceBatchObservations.targetId,
        intelligenceBatchObservations.targetVersion,
      ],
    }),
    // Root's deferred owning-batch predicate checks batch.job_id=job_id; no redundant batch index.
    check(
      "intelligence_research_delivery_protocol_ck",
      sql`${t.usabilityProtocol}='persisted-source-observation/v1'`,
    ),
    check(
      "intelligence_research_delivery_version_ck",
      sql`${t.producerVersion} BETWEEN 1 AND 9000000000000000 AND ${t.revision}>0 AND ${t.targetVersion}>0`,
    ),
    check(
      "intelligence_research_delivery_target_ck",
      sql`${t.targetType} IN ('source','competitor')`,
    ),
  ],
);

export const intelligenceResearchAggregates = pgTable(
  "intelligence_research_aggregates",
  {
    workspaceId: workspaceId(),
    jobId: uuid("job_id").notNull(),
    revisionId: uuid("revision_id").notNull(),
    producerVersion: producerVersion(),
    reconciliationEpoch: reconciliationEpoch(),
    decision: varchar("decision", { length: 8 }).notNull(),
    resultHash: varchar("result_hash", { length: 64 }).notNull(),
    sealedAt: clockTime("sealed_at"),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({
      name: "intelligence_research_aggregates_pk",
      columns: [t.workspaceId, t.jobId],
    }),
    unique("intelligence_research_aggregate_job_revision_uq").on(
      t.workspaceId,
      t.jobId,
      t.revisionId,
    ),
    unique("intelligence_research_aggregate_revision_uq").on(
      t.workspaceId,
      t.revisionId,
    ),
    foreignKey({
      name: "intelligence_research_aggregate_operation_fk",
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [
        intelligencePilotResearchOperations.workspaceId,
        intelligencePilotResearchOperations.jobId,
      ],
    }),
    check(
      "intelligence_research_aggregate_decision_ck",
      sql`${t.decision} IN ('capture','release')`,
    ),
    check(
      "intelligence_research_aggregate_versions_ck",
      sql`${t.producerVersion} BETWEEN 1 AND 9000000000000000 AND ${t.reconciliationEpoch} BETWEEN 0 AND 9000000000000000`,
    ),
    check(
      "intelligence_research_aggregate_hash_ck",
      sql`${t.resultHash} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export const intelligenceResearchRequestBindings = pgTable(
  "intelligence_research_request_bindings",
  {
    workspaceId: workspaceId(),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id),
    requestKeyDigest: varchar("request_key_digest", { length: 64 }).notNull(),
    digestKeyId: varchar("digest_key_id", { length: 64 }).notNull(),
    commandDigest: varchar("command_digest", { length: 64 }),
    jobId: uuid("job_id").notNull(),
    state: varchar("state", { length: 8 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    primaryKey({
      name: "intelligence_research_request_bindings_pk",
      columns: [t.workspaceId, t.actorId, t.digestKeyId, t.requestKeyDigest],
    }),
    foreignKey({
      name: "intelligence_research_request_binding_job_fk",
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [
        intelligenceResearchJobs.workspaceId,
        intelligenceResearchJobs.id,
      ],
    }),
    check(
      "intelligence_research_request_binding_state_ck",
      sql`(${t.state}='bound' AND ${t.commandDigest} IS NOT NULL) OR ${t.state}='scrubbed'`,
    ),
    check(
      "intelligence_research_request_binding_digests_ck",
      sql`${t.requestKeyDigest} ~ '^[0-9a-f]{64}$' AND (${t.commandDigest} IS NULL OR ${t.commandDigest} ~ '^[0-9a-f]{64}$') AND ${t.digestKeyId} ~ '^[A-Za-z0-9._-]{1,64}$'`,
    ),
  ],
);
