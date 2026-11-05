import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import {
  creativeGenerationReceipts,
  creativeJobs,
  creativeMedia,
  creativeMediaEffects,
} from "@/modules/creative/infrastructure/schema";
import {
  identityAuditEvents,
  identityOperations,
  identityWorkspaces,
} from "@/modules/identity/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";

const usageOpeningSnapshotRef: AnyPgColumn[] = [];
const allocationCurrentGenerationRef: AnyPgColumn[] = [];
const generationCurrentEffectRef: AnyPgColumn[] = [];
const generationCurrentStorageEffectRef: AnyPgColumn[] = [];
const generatedOutputCurrentEffectRef: AnyPgColumn[] = [];
// The cyclic constraints, including the generated-output current-effect FK, are
// DEFERRABLE INITIALLY DEFERRED in pilot-schema.sql. Drizzle's ForeignKeyBuilder
// has no deferrability API; these SQL-only attributes are verified by PGlite.

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).defaultNow().notNull();

export const billingPilotPolicies = pgTable(
  "billing_pilot_policies",
  {
    policyVersion: varchar("policy_version", { length: 80 }).primaryKey(),
    policyHash: varchar("policy_hash", { length: 64 }).notNull(),
    policyDocument: jsonb("policy_document").notNull(),
    installedAt: timestamp("installed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    check(
      "billing_pilot_policies_hash_check",
      sql`${t.policyHash} ~ '^[0-9a-f]{64}$'`,
    ),
    unique("billing_pilot_policies_version_hash_unique").on(
      t.policyVersion,
      t.policyHash,
    ),
  ],
);

export const billingPilotGrants = pgTable(
  "billing_pilot_grants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    policyVersion: varchar("policy_version", { length: 80 }).notNull(),
    policyHash: varchar("policy_hash", { length: 64 }).notNull(),
    state: varchar("state", { length: 16 }).notNull().default("active"),
    source: varchar("source", { length: 32 }).notNull(),
    sourceOperationId: uuid("source_operation_id").notNull(),
    issuedBy: uuid("issued_by").notNull(),
    createdAt: createdAt(),
    creationTransactionId: bigint("creation_transaction_id", { mode: "bigint" })
      .notNull()
      .default(sql`txid_current()`),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
      name: "billing_pilot_grants_workspace_id_fkey",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.policyVersion],
      foreignColumns: [billingPilotPolicies.policyVersion],
      name: "billing_pilot_grants_policy_version_fkey",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.issuedBy],
      foreignColumns: [users.id],
      name: "billing_pilot_grants_issued_by_fkey",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.policyVersion, t.policyHash],
      foreignColumns: [
        billingPilotPolicies.policyVersion,
        billingPilotPolicies.policyHash,
      ],
      name: "billing_pilot_grants_policy_tuple_fk",
    }).onDelete("restrict"),
    unique("billing_pilot_grants_workspace_unique").on(t.workspaceId),
    unique("billing_pilot_grants_id_workspace_unique").on(t.id, t.workspaceId),
    unique("billing_pilot_grants_id_workspace_policy_unique").on(
      t.id,
      t.workspaceId,
      t.policyVersion,
      t.policyHash,
    ),
    unique("billing_pilot_grants_id_workspace_issuer_unique").on(
      t.id,
      t.workspaceId,
      t.issuedBy,
    ),
    check(
      "billing_pilot_grants_state_check",
      sql`(${t.state} = 'active' AND ${t.revokedAt} IS NULL) OR (${t.state} = 'revoked' AND ${t.revokedAt} IS NOT NULL AND ${t.revokedAt} >= ${t.createdAt})`,
    ),
    check(
      "billing_pilot_grants_source_check",
      sql`${t.source} IN ('workspace_create', 'owner_enrollment')`,
    ),
  ],
);

export const billingPilotActorSlots = pgTable(
  "billing_pilot_actor_slots",
  {
    actorId: uuid("actor_id").notNull(),
    policyVersion: varchar("policy_version", { length: 80 }).notNull(),
    slotOrdinal: smallint("slot_ordinal").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    grantId: uuid("grant_id").notNull(),
    sourceOperationId: uuid("source_operation_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.actorId],
      foreignColumns: [users.id],
      name: "billing_pilot_actor_slots_actor_id_fkey",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.policyVersion],
      foreignColumns: [billingPilotPolicies.policyVersion],
      name: "billing_pilot_actor_slots_policy_version_fkey",
    }).onDelete("restrict"),
    primaryKey({
      name: "billing_pilot_actor_slots_pk",
      columns: [t.actorId, t.policyVersion, t.slotOrdinal],
    }),
    unique("billing_pilot_actor_slots_workspace_unique").on(t.workspaceId),
    unique("billing_pilot_actor_slots_grant_unique").on(t.grantId),
    foreignKey({
      columns: [t.grantId, t.workspaceId, t.actorId],
      foreignColumns: [
        billingPilotGrants.id,
        billingPilotGrants.workspaceId,
        billingPilotGrants.issuedBy,
      ],
      name: "billing_pilot_actor_slots_grant_fk",
    }).onDelete("restrict"),
    check(
      "billing_pilot_actor_slots_ordinal_check",
      sql`${t.slotOrdinal} IN (1, 2)`,
    ),
  ],
);

export const billingPilotUsage = pgTable(
  "billing_pilot_usage",
  {
    grantId: uuid("grant_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    meter: varchar("meter", { length: 80 }).notNull(),
    meterKind: varchar("meter_kind", { length: 16 }).notNull(),
    meterLimit: bigint("meter_limit", { mode: "bigint" }).notNull(),
    used: bigint("used", { mode: "bigint" }),
    held: bigint("held", { mode: "bigint" }),
    version: bigint("version", { mode: "bigint" }).notNull().default(sql`1`),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    totalsState: varchar("totals_state", { length: 16 })
      .notNull()
      .default("verified"),
    knownUsedLowerBound: bigint("known_used_lower_bound", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    knownHeldLowerBound: bigint("known_held_lower_bound", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    unavailableReason: varchar("unavailable_reason", { length: 64 }),
    openingHeaderId: uuid("opening_header_id"),
    openingMeterSequence: bigint("opening_meter_sequence", { mode: "bigint" }),
    creationTransactionId: bigint("creation_transaction_id", { mode: "bigint" })
      .notNull()
      .default(sql`txid_current()`),
  },
  (t) => [
    primaryKey({
      name: "billing_pilot_usage_pk",
      columns: [t.grantId, t.meter],
    }),
    foreignKey({
      columns: [t.grantId, t.workspaceId],
      foreignColumns: [billingPilotGrants.id, billingPilotGrants.workspaceId],
      name: "billing_pilot_usage_tenant_fk",
    }).onDelete("restrict"),
    unique("billing_pilot_usage_grant_workspace_meter_unique").on(
      t.grantId,
      t.workspaceId,
      t.meter,
    ),
    foreignKey({
      columns: [
        t.openingHeaderId,
        t.workspaceId,
        t.grantId,
        t.meter,
        t.openingMeterSequence,
      ],
      foreignColumns: usageOpeningSnapshotRef as [
        AnyPgColumn,
        AnyPgColumn,
        AnyPgColumn,
        AnyPgColumn,
        AnyPgColumn,
      ],
      name: "billing_pilot_usage_opening_snapshot_fk",
    }).onDelete("restrict"),
    check(
      "billing_pilot_usage_meter_check",
      sql`${t.meter} IN ('creative.static', 'creative.video', 'intelligence.research', 'intelligence.competitors', 'planning.relay', 'storage.bytes', 'publishing.connections', 'publishing.posts', 'planning.campaigns', 'advertising.campaigns')`,
    ),
    check(
      "billing_pilot_usage_kind_check",
      sql`(${t.meter} IN ('creative.static','creative.video','intelligence.research','planning.relay','publishing.posts') AND ${t.meterKind}='lifetime') OR (${t.meter} IN ('intelligence.competitors','storage.bytes','publishing.connections','planning.campaigns','advertising.campaigns') AND ${t.meterKind}='capacity')`,
    ),
    check(
      "billing_pilot_usage_limit_check",
      sql`(${t.meter}='creative.static' AND ${t.meterLimit}=50) OR (${t.meter}='creative.video' AND ${t.meterLimit}=10) OR (${t.meter}='intelligence.research' AND ${t.meterLimit}=20) OR (${t.meter}='intelligence.competitors' AND ${t.meterLimit}=10) OR (${t.meter}='planning.relay' AND ${t.meterLimit}=100) OR (${t.meter}='storage.bytes' AND ${t.meterLimit}=1073741824) OR (${t.meter}='publishing.connections' AND ${t.meterLimit}=5) OR (${t.meter}='publishing.posts' AND ${t.meterLimit}=50) OR (${t.meter}='planning.campaigns' AND ${t.meterLimit}=10) OR (${t.meter}='advertising.campaigns' AND ${t.meterLimit}=10)`,
    ),
    check(
      "billing_pilot_usage_bounds_check",
      sql`${t.meterLimit} >= 0 AND ${t.version} >= 1 AND ${t.knownUsedLowerBound} BETWEEN 0 AND 9000000000000000 AND ${t.knownHeldLowerBound} BETWEEN 0 AND 9000000000000000 AND ((${t.used} IS NULL AND ${t.held} IS NULL) OR (${t.used} IS NOT NULL AND ${t.held} IS NOT NULL AND ${t.used} BETWEEN 0 AND 9000000000000000 AND ${t.held} BETWEEN 0 AND 9000000000000000 AND ${t.used}+${t.held}<=9000000000000000)) AND ((${t.meterKind}='lifetime' AND ${t.totalsState}='verified' AND ${t.used} IS NOT NULL AND ${t.held} IS NOT NULL AND ${t.used}+${t.held}<=${t.meterLimit} AND ${t.knownUsedLowerBound}=${t.used} AND ${t.knownHeldLowerBound}=${t.held} AND ${t.unavailableReason} IS NULL AND ${t.openingHeaderId} IS NULL AND ${t.openingMeterSequence} IS NULL) OR (${t.meterKind}='capacity' AND ${t.openingHeaderId} IS NOT NULL AND ${t.openingMeterSequence} IS NOT NULL AND ${t.openingMeterSequence} BETWEEN 1 AND 9000000000000000 AND ((${t.totalsState}='verified' AND ${t.used} IS NOT NULL AND ${t.held} IS NOT NULL AND ${t.knownUsedLowerBound}=${t.used} AND ${t.knownHeldLowerBound}=${t.held} AND ${t.unavailableReason} IS NULL) OR (${t.totalsState}='unavailable' AND ${t.used} IS NULL AND ${t.held} IS NULL AND ${t.unavailableReason} IS NOT NULL AND ${t.unavailableReason} IN ('missing_source_binding','ambiguous_backing','missing_measurement','unconfirmed_deletion','legacy_quota_mismatch','inventory_limit_exceeded','reconciliation_required','missing_baseline'))))`,
    ),
  ],
);

export const billingPilotReservations = pgTable(
  "billing_pilot_reservations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    grantId: uuid("grant_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    producer: varchar("producer", { length: 24 }).notNull(),
    operationId: uuid("operation_id").notNull(),
    jobOrResourceId: text("job_or_resource_id").notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull(),
    intentJson: jsonb("intent_json").notNull(),
    intentHash: varchar("intent_hash", { length: 64 }).notNull(),
    policyHash: varchar("policy_hash", { length: 64 }).notNull(),
    state: varchar("state", { length: 16 }).notNull().default("held"),
    version: bigint("version", { mode: "bigint" }).notNull().default(sql`1`),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.grantId, t.workspaceId],
      foreignColumns: [billingPilotGrants.id, billingPilotGrants.workspaceId],
      name: "billing_pilot_reservations_scope_fk",
    }).onDelete("restrict"),
    unique("billing_pilot_reservations_idempotency_unique").on(
      t.grantId,
      t.producer,
      t.idempotencyKey,
    ),
    unique("billing_pilot_reservations_operation_unique").on(
      t.grantId,
      t.operationId,
    ),
    unique("billing_pilot_reservations_id_workspace_unique").on(
      t.id,
      t.workspaceId,
    ),
    unique("billing_pilot_reservations_id_workspace_grant_unique").on(
      t.id,
      t.workspaceId,
      t.grantId,
    ),
    check(
      "billing_pilot_reservations_producer_check",
      sql`${t.producer} IN ('creative', 'intelligence', 'planning', 'publishing', 'advertising')`,
    ),
    check(
      "billing_pilot_reservations_state_check",
      sql`${t.state} IN ('held', 'partial', 'captured', 'released')`,
    ),
    check("billing_pilot_reservations_version_check", sql`${t.version} >= 1`),
    check(
      "billing_pilot_reservations_hash_check",
      sql`${t.intentHash} ~ '^[0-9a-f]{64}$' AND ${t.policyHash} ~ '^[0-9a-f]{64}$'`,
    ),
    index("billing_pilot_reservations_workspace_created_idx").on(
      t.workspaceId,
      t.createdAt,
    ),
  ],
);

export const billingPilotReservationLines = pgTable(
  "billing_pilot_reservation_lines",
  {
    reservationId: uuid("reservation_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    meter: varchar("meter", { length: 80 }).notNull(),
    requested: bigint("requested", { mode: "bigint" }).notNull(),
    committed: bigint("committed", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    held: bigint("held", { mode: "bigint" }).notNull(),
    released: bigint("released", { mode: "bigint" }).notNull().default(sql`0`),
    version: bigint("version", { mode: "bigint" }).notNull().default(sql`1`),
    approvedGrowth: bigint("approved_growth", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    producerVersion: bigint("producer_version", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    evidenceRevision: text("evidence_revision"),
    resultHash: varchar("result_hash", { length: 64 }),
    resourceId: text("resource_id"),
    evidenceId: text("evidence_id"),
  },
  (t) => [
    primaryKey({
      name: "billing_pilot_reservation_lines_pk",
      columns: [t.reservationId, t.meter],
    }),
    foreignKey({
      columns: [t.reservationId, t.workspaceId],
      foreignColumns: [
        billingPilotReservations.id,
        billingPilotReservations.workspaceId,
      ],
      name: "billing_pilot_reservation_lines_reservation_fk",
    }).onDelete("restrict"),
    check(
      "billing_pilot_reservation_lines_meter_check",
      sql`${t.meter} IN ('creative.static', 'creative.video', 'intelligence.research', 'intelligence.competitors', 'planning.relay', 'storage.bytes', 'publishing.connections', 'publishing.posts', 'planning.campaigns', 'advertising.campaigns')`,
    ),
    check(
      "billing_pilot_reservation_lines_bounds_check",
      sql`${t.requested} > 0 AND ${t.committed} >= 0 AND ${t.held} >= 0 AND ${t.released} >= 0 AND ${t.approvedGrowth} >= 0 AND ${t.committed} + ${t.held} + ${t.released} = ${t.requested} + ${t.approvedGrowth} AND ${t.version} >= 1 AND ${t.producerVersion} >= 0 AND ((${t.producerVersion} = 0 AND ${t.approvedGrowth} = 0 AND ${t.committed} = 0 AND ${t.held} = ${t.requested} AND ${t.released} = 0 AND ${t.evidenceRevision} IS NULL AND ${t.resultHash} IS NULL AND ${t.resourceId} IS NULL AND ${t.evidenceId} IS NULL) OR (${t.producerVersion} > 0 AND ${t.evidenceRevision} IS NOT NULL AND ${t.resultHash} IS NOT NULL AND ${t.resultHash} ~ '^[0-9a-f]{64}$' AND ${t.evidenceId} IS NOT NULL))`,
    ),
    unique("billing_pilot_reservation_lines_revision_unique").on(
      t.reservationId,
      t.meter,
      t.evidenceRevision,
    ),
    unique("billing_pilot_reservation_lines_workspace_meter_unique").on(
      t.reservationId,
      t.workspaceId,
      t.meter,
    ),
  ],
);

export const billingPilotSettlementEvidence = pgTable(
  "billing_pilot_settlement_evidence",
  {
    reservationId: uuid("reservation_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    evidenceVersion: bigint("evidence_version", { mode: "bigint" }).notNull(),
    producer: varchar("producer", { length: 24 }).notNull(),
    producerOperationId: uuid("producer_operation_id").notNull(),
    evidenceRevision: text("evidence_revision").notNull(),
    resultHash: varchar("result_hash", { length: 64 }).notNull(),
    outcome: varchar("outcome", { length: 16 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({
      name: "billing_pilot_settlement_evidence_pk",
      columns: [t.reservationId, t.evidenceVersion],
    }),
    unique("billing_pilot_settlement_evidence_revision_unique").on(
      t.reservationId,
      t.evidenceRevision,
    ),
    unique("billing_pilot_settlement_evidence_operation_revision_unique").on(
      t.producer,
      t.producerOperationId,
      t.evidenceRevision,
    ),
    foreignKey({
      columns: [t.reservationId, t.workspaceId],
      foreignColumns: [
        billingPilotReservations.id,
        billingPilotReservations.workspaceId,
      ],
      name: "billing_pilot_settlement_evidence_reservation_fk",
    }).onDelete("restrict"),
    check(
      "billing_pilot_settlement_evidence_producer_check",
      sql`${t.producer} IN ('creative', 'intelligence', 'planning', 'publishing', 'advertising')`,
    ),
    check(
      "billing_pilot_settlement_evidence_version_check",
      sql`${t.evidenceVersion} >= 1`,
    ),
    check(
      "billing_pilot_settlement_evidence_result_hash_check",
      sql`${t.resultHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "billing_pilot_settlement_evidence_outcome_check",
      sql`${t.outcome} IN ('capture', 'release')`,
    ),
  ],
);

export const billingPilotOpeningHeaders = pgTable(
  "billing_pilot_opening_headers",
  {
    id: uuid("id").primaryKey(),
    grantId: uuid("grant_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    policyVersion: varchar("policy_version", { length: 80 }).notNull(),
    policyHash: varchar("policy_hash", { length: 64 }).notNull(),
    sequence: bigint("sequence", { mode: "bigint" }).notNull(),
    predecessorId: uuid("predecessor_id"),
    cutoverAt: timestamp("cutover_at", { withTimezone: true }).notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
    issuerActorId: uuid("issuer_actor_id").notNull(),
    sourceKind: varchar("source_kind", { length: 24 }).notNull(),
    collectorVersion: varchar("collector_version", { length: 80 }).notNull(),
    collectorSourceHash: varchar("collector_source_hash", {
      length: 64,
    }).notNull(),
    inventoryHash: varchar("inventory_hash", { length: 64 }).notNull(),
    provenance: jsonb("provenance").notNull(),
    auditId: uuid("audit_id").notNull(),
    recoveryOperationId: uuid("recovery_operation_id"),
    creationTransactionId: bigint("creation_transaction_id", { mode: "bigint" })
      .notNull()
      .default(sql`txid_current()`),
  },
  (t) => [
    foreignKey({
      columns: [t.grantId, t.workspaceId, t.policyVersion, t.policyHash],
      foreignColumns: [
        billingPilotGrants.id,
        billingPilotGrants.workspaceId,
        billingPilotGrants.policyVersion,
        billingPilotGrants.policyHash,
      ],
      name: "billing_pilot_opening_headers_grant_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.predecessorId, t.workspaceId, t.grantId],
      foreignColumns: [t.id, t.workspaceId, t.grantId],
      name: "billing_pilot_opening_headers_predecessor_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.issuerActorId],
      foreignColumns: [users.id],
      name: "billing_pilot_opening_headers_issuer_actor_id_fkey",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
      name: "billing_pilot_opening_headers_audit_id_fkey",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.issuerActorId, t.recoveryOperationId],
      foreignColumns: [
        identityOperations.actorUserId,
        identityOperations.operationId,
      ],
      name: "billing_pilot_opening_headers_recovery_operation_fk",
    }).onDelete("restrict"),
    unique("billing_pilot_opening_headers_grant_sequence_unique").on(
      t.grantId,
      t.sequence,
    ),
    unique("billing_pilot_opening_headers_scope_unique").on(
      t.id,
      t.workspaceId,
      t.grantId,
    ),
    unique("billing_pilot_opening_headers_sequence_scope_unique").on(
      t.id,
      t.workspaceId,
      t.grantId,
      t.sequence,
    ),
    unique("billing_pilot_opening_headers_audit_unique").on(t.auditId),
    uniqueIndex("billing_pilot_opening_headers_recovery_operation_unique")
      .on(t.issuerActorId, t.recoveryOperationId)
      .where(sql`${t.recoveryOperationId} IS NOT NULL`),
    uniqueIndex("billing_pilot_opening_headers_recovery_grant_unique")
      .on(t.grantId)
      .where(sql`${t.recoveryOperationId} IS NOT NULL`),
    check(
      "billing_pilot_opening_headers_sequence_check",
      sql`${t.sequence} BETWEEN 1 AND 9000000000000000`,
    ),
    check(
      "billing_pilot_opening_headers_source_check",
      sql`(${t.sequence}=1 AND ${t.predecessorId} IS NULL AND ${t.sourceKind}='initial_enrollment') OR (${t.sequence}>1 AND ${t.predecessorId} IS NOT NULL AND ${t.sourceKind}='reconciliation')`,
    ),
    check(
      "billing_pilot_opening_headers_hash_check",
      sql`${t.policyHash} ~ '^[0-9a-f]{64}$' AND ${t.collectorSourceHash} ~ '^[0-9a-f]{64}$' AND ${t.inventoryHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "billing_pilot_opening_headers_provenance_check",
      sql`octet_length(${t.provenance}::text) <= 32768`,
    ),
    check(
      "billing_pilot_opening_headers_time_check",
      sql`${t.capturedAt} >= ${t.cutoverAt}`,
    ),
  ],
);

export const billingPilotOpeningMeterSnapshots = pgTable(
  "billing_pilot_opening_meter_snapshots",
  {
    headerId: uuid("header_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    grantId: uuid("grant_id").notNull(),
    headerSequence: bigint("header_sequence", { mode: "bigint" }).notNull(),
    meter: varchar("meter", { length: 80 }).notNull(),
    totalsState: varchar("totals_state", { length: 16 }).notNull(),
    used: bigint("used", { mode: "bigint" }),
    held: bigint("held", { mode: "bigint" }),
    knownUsedLowerBound: bigint("known_used_lower_bound", {
      mode: "bigint",
    }).notNull(),
    knownHeldLowerBound: bigint("known_held_lower_bound", {
      mode: "bigint",
    }).notNull(),
    reason: varchar("reason", { length: 64 }),
    entryCount: integer("entry_count").notNull(),
    entryHash: varchar("entry_hash", { length: 64 }).notNull(),
    collectorVersion: varchar("collector_version", { length: 80 }).notNull(),
    sourceSummaryHash: varchar("source_summary_hash", { length: 64 }).notNull(),
  },
  (t) => [
    primaryKey({
      name: "billing_pilot_opening_meter_snapshots_pk",
      columns: [t.headerId, t.meter],
    }),
    unique("billing_pilot_opening_meter_snapshots_scope_unique").on(
      t.headerId,
      t.workspaceId,
      t.grantId,
      t.meter,
      t.headerSequence,
    ),
    unique("billing_pilot_opening_meter_snapshots_entries_scope_unique").on(
      t.headerId,
      t.workspaceId,
      t.grantId,
      t.meter,
    ),
    foreignKey({
      columns: [t.headerId, t.workspaceId, t.grantId, t.headerSequence],
      foreignColumns: [
        billingPilotOpeningHeaders.id,
        billingPilotOpeningHeaders.workspaceId,
        billingPilotOpeningHeaders.grantId,
        billingPilotOpeningHeaders.sequence,
      ],
      name: "billing_pilot_opening_meter_snapshots_header_fk",
    }).onDelete("restrict"),
    check(
      "billing_pilot_opening_meter_snapshots_meter_check",
      sql`${t.meter} IN ('intelligence.competitors','planning.campaigns','advertising.campaigns','publishing.connections','storage.bytes')`,
    ),
    check(
      "billing_pilot_opening_meter_snapshots_state_check",
      sql`(${t.totalsState}='verified' AND ${t.used} IS NOT NULL AND ${t.held} IS NOT NULL AND ${t.used} BETWEEN 0 AND 9000000000000000 AND ${t.held} BETWEEN 0 AND 9000000000000000 AND ${t.used}+${t.held}<=9000000000000000 AND ${t.knownUsedLowerBound}=${t.used} AND ${t.knownHeldLowerBound}=${t.held} AND ${t.reason} IS NULL) OR (${t.totalsState}='unavailable' AND ${t.used} IS NULL AND ${t.held} IS NULL AND ${t.knownUsedLowerBound} BETWEEN 0 AND 9000000000000000 AND ${t.knownHeldLowerBound} BETWEEN 0 AND 9000000000000000 AND ${t.reason} IS NOT NULL AND ${t.reason} IN ('missing_source_binding','ambiguous_backing','missing_measurement','unconfirmed_deletion','legacy_quota_mismatch','inventory_limit_exceeded','reconciliation_required','missing_baseline'))`,
    ),
    check(
      "billing_pilot_opening_meter_snapshots_count_check",
      sql`${t.entryCount} BETWEEN 0 AND 10000`,
    ),
    check(
      "billing_pilot_opening_meter_snapshots_hash_check",
      sql`${t.entryHash} ~ '^[0-9a-f]{64}$' AND ${t.sourceSummaryHash} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export const billingPilotOpeningEntries = pgTable(
  "billing_pilot_opening_entries",
  {
    headerId: uuid("header_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    grantId: uuid("grant_id").notNull(),
    meter: varchar("meter", { length: 80 }).notNull(),
    entryOrdinal: integer("entry_ordinal").notNull(),
    sourceKind: varchar("source_kind", { length: 32 }).notNull(),
    sourceId: uuid("source_id").notNull(),
    sourceFingerprint: varchar("source_fingerprint", { length: 64 }).notNull(),
    resourceKind: varchar("resource_kind", { length: 32 }),
    resourceId: uuid("resource_id"),
    classification: varchar("classification", { length: 16 }).notNull(),
    quantity: bigint("quantity", { mode: "bigint" }),
    knownLowerBound: bigint("known_lower_bound", { mode: "bigint" }).notNull(),
    knownUsedLowerBound: bigint("known_used_lower_bound", {
      mode: "bigint",
    }).notNull(),
    knownHeldLowerBound: bigint("known_held_lower_bound", {
      mode: "bigint",
    }).notNull(),
    backingProvenance: jsonb("backing_provenance").notNull(),
    sourceVersion: varchar("source_version", { length: 128 }).notNull(),
    backingHash: varchar("backing_hash", { length: 64 }).notNull(),
  },
  (t) => [
    primaryKey({
      name: "billing_pilot_opening_entries_pk",
      columns: [t.headerId, t.meter, t.entryOrdinal],
    }),
    unique("billing_pilot_opening_entries_source_unique").on(
      t.headerId,
      t.meter,
      t.sourceKind,
      t.sourceId,
    ),
    unique("billing_pilot_opening_entries_scope_unique").on(
      t.headerId,
      t.workspaceId,
      t.grantId,
      t.meter,
      t.entryOrdinal,
    ),
    foreignKey({
      columns: [t.headerId, t.workspaceId, t.grantId, t.meter],
      foreignColumns: [
        billingPilotOpeningMeterSnapshots.headerId,
        billingPilotOpeningMeterSnapshots.workspaceId,
        billingPilotOpeningMeterSnapshots.grantId,
        billingPilotOpeningMeterSnapshots.meter,
      ],
      name: "billing_pilot_opening_entries_snapshot_fk",
    }).onDelete("restrict"),
    check(
      "billing_pilot_opening_entries_ordinal_check",
      sql`${t.entryOrdinal} BETWEEN 0 AND 9999`,
    ),
    check(
      "billing_pilot_opening_entries_hash_check",
      sql`${t.sourceFingerprint} ~ '^[0-9a-f]{64}$' AND ${t.backingHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "billing_pilot_opening_entries_provenance_size_check",
      sql`octet_length(${t.backingProvenance}::text) <= 32768`,
    ),
    check(
      "billing_pilot_opening_entries_source_check",
      sql`(${t.sourceKind}='intelligence_competitor' AND ${t.meter}='intelligence.competitors') OR (${t.sourceKind}='planning_campaign' AND ${t.meter}='planning.campaigns') OR (${t.sourceKind}='advertising_campaign' AND ${t.meter}='advertising.campaigns') OR (${t.sourceKind} IN ('publishing_account','publishing_oauth_flow') AND ${t.meter}='publishing.connections') OR (${t.sourceKind} IN ('creative_media','creative_media_effect','creative_job') AND ${t.meter}='storage.bytes')`,
    ),
    check(
      "billing_pilot_opening_entries_resource_check",
      sql`(${t.resourceKind} IS NULL AND ${t.resourceId} IS NULL) OR (${t.meter}='intelligence.competitors' AND ${t.resourceKind}='competitor' AND ${t.resourceId} IS NOT NULL) OR (${t.meter}='planning.campaigns' AND ${t.resourceKind}='planning_campaign' AND ${t.resourceId} IS NOT NULL) OR (${t.meter}='advertising.campaigns' AND ${t.resourceKind}='advertising_campaign' AND ${t.resourceId} IS NOT NULL) OR (${t.meter}='publishing.connections' AND ${t.resourceKind}='publishing_connection' AND ${t.resourceId} IS NOT NULL) OR (${t.meter}='storage.bytes' AND ${t.resourceKind}='creative_media' AND ${t.resourceId} IS NOT NULL)`,
    ),
    check(
      "billing_pilot_opening_entries_quantity_check",
      sql`${t.knownLowerBound} BETWEEN 0 AND 9000000000000000 AND ${t.knownUsedLowerBound} BETWEEN 0 AND 9000000000000000 AND ${t.knownHeldLowerBound} BETWEEN 0 AND 9000000000000000 AND ${t.knownLowerBound}=${t.knownUsedLowerBound}+${t.knownHeldLowerBound} AND ((${t.classification}='used' AND ${t.resourceKind} IS NOT NULL AND ${t.quantity} IS NOT NULL AND ${t.quantity} BETWEEN 1 AND 9000000000000000 AND ${t.knownLowerBound}=${t.quantity} AND ${t.knownUsedLowerBound}=${t.quantity} AND ${t.knownHeldLowerBound}=0) OR (${t.classification}='held' AND ${t.resourceKind} IS NOT NULL AND ${t.quantity} IS NOT NULL AND ${t.quantity} BETWEEN 1 AND 9000000000000000 AND ${t.knownLowerBound}=${t.quantity} AND ${t.knownUsedLowerBound}=0 AND ${t.knownHeldLowerBound}=${t.quantity}) OR (${t.classification}='released' AND ${t.resourceKind} IS NOT NULL AND ${t.quantity} IS NOT NULL AND ${t.quantity} BETWEEN 1 AND 9000000000000000 AND ${t.knownLowerBound}=0 AND ${t.knownUsedLowerBound}=0 AND ${t.knownHeldLowerBound}=0) OR (${t.classification}='unresolved' AND ${t.quantity} IS NULL AND ${t.knownLowerBound}=${t.knownUsedLowerBound}+${t.knownHeldLowerBound}))`,
    ),
    check(
      "billing_pilot_opening_entries_classification_check",
      sql`${t.classification} IN ('used','held','released','unresolved')`,
    ),
  ],
);

export const billingPilotResourceAllocations = pgTable(
  "billing_pilot_resource_allocations",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    grantId: uuid("grant_id").notNull(),
    meter: varchar("meter", { length: 80 }).notNull(),
    producer: varchar("producer", { length: 24 }).notNull(),
    resourceKind: varchar("resource_kind", { length: 32 }).notNull(),
    resourceId: uuid("resource_id").notNull(),
    currentGeneration: bigint("current_generation", {
      mode: "bigint",
    }).notNull(),
    rowVersion: bigint("row_version", { mode: "bigint" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.grantId, t.workspaceId],
      foreignColumns: [billingPilotGrants.id, billingPilotGrants.workspaceId],
      name: "billing_pilot_resource_allocations_grant_fk",
    }).onDelete("restrict"),
    unique("billing_pilot_resource_allocations_resource_unique").on(
      t.workspaceId,
      t.grantId,
      t.meter,
      t.producer,
      t.resourceKind,
      t.resourceId,
    ),
    unique("billing_pilot_resource_allocations_scope_unique").on(
      t.id,
      t.workspaceId,
      t.grantId,
      t.meter,
    ),
    foreignKey({
      columns: [t.id, t.currentGeneration, t.workspaceId, t.grantId, t.meter],
      foreignColumns: allocationCurrentGenerationRef as [
        AnyPgColumn,
        AnyPgColumn,
        AnyPgColumn,
        AnyPgColumn,
        AnyPgColumn,
      ],
      name: "billing_pilot_resource_allocations_current_generation_fk",
    }).onDelete("restrict"),
    check(
      "billing_pilot_resource_allocations_generation_check",
      sql`${t.currentGeneration} BETWEEN 1 AND 9000000000000000 AND ${t.rowVersion} BETWEEN 1 AND 9000000000000000`,
    ),
    check(
      "billing_pilot_resource_allocations_kind_check",
      sql`(${t.meter}='intelligence.competitors' AND ${t.producer}='intelligence' AND ${t.resourceKind}='competitor') OR (${t.meter}='planning.campaigns' AND ${t.producer}='planning' AND ${t.resourceKind}='planning_campaign') OR (${t.meter}='advertising.campaigns' AND ${t.producer}='advertising' AND ${t.resourceKind}='advertising_campaign') OR (${t.meter}='publishing.connections' AND ${t.producer}='publishing' AND ${t.resourceKind}='publishing_connection') OR (${t.meter}='storage.bytes' AND ${t.producer}='creative' AND ${t.resourceKind}='creative_media')`,
    ),
  ],
);

export const billingPilotAllocationGenerations = pgTable(
  "billing_pilot_allocation_generations",
  {
    allocationId: uuid("allocation_id").notNull(),
    generation: bigint("generation", { mode: "bigint" }).notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    grantId: uuid("grant_id").notNull(),
    meter: varchar("meter", { length: 80 }).notNull(),
    backing: varchar("backing", { length: 24 }).notNull(),
    openingHeaderId: uuid("opening_header_id"),
    openingEntryOrdinal: integer("opening_entry_ordinal"),
    reservationId: uuid("reservation_id"),
    birthOperationId: uuid("birth_operation_id").notNull(),
    state: varchar("state", { length: 16 }).notNull(),
    quantity: bigint("quantity", { mode: "bigint" }).notNull(),
    currentEffectId: uuid("current_effect_id"),
    currentStorageEffectId: uuid("current_storage_effect_id"),
    rowVersion: bigint("row_version", { mode: "bigint" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({
      name: "billing_pilot_allocation_generations_pk",
      columns: [t.allocationId, t.generation],
    }),
    unique("billing_pilot_allocation_generations_scope_unique").on(
      t.allocationId,
      t.generation,
      t.workspaceId,
      t.grantId,
      t.meter,
    ),
    foreignKey({
      columns: [t.allocationId, t.workspaceId, t.grantId, t.meter],
      foreignColumns: [
        billingPilotResourceAllocations.id,
        billingPilotResourceAllocations.workspaceId,
        billingPilotResourceAllocations.grantId,
        billingPilotResourceAllocations.meter,
      ],
      name: "billing_pilot_allocation_generations_grant_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        t.openingHeaderId,
        t.workspaceId,
        t.grantId,
        t.meter,
        t.openingEntryOrdinal,
      ],
      foreignColumns: [
        billingPilotOpeningEntries.headerId,
        billingPilotOpeningEntries.workspaceId,
        billingPilotOpeningEntries.grantId,
        billingPilotOpeningEntries.meter,
        billingPilotOpeningEntries.entryOrdinal,
      ],
      name: "billing_pilot_allocation_generations_opening_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.reservationId, t.workspaceId, t.grantId],
      foreignColumns: [
        billingPilotReservations.id,
        billingPilotReservations.workspaceId,
        billingPilotReservations.grantId,
      ],
      name: "billing_pilot_allocation_generations_reservation_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.reservationId, t.workspaceId, t.meter],
      foreignColumns: [
        billingPilotReservationLines.reservationId,
        billingPilotReservationLines.workspaceId,
        billingPilotReservationLines.meter,
      ],
      name: "billing_pilot_allocation_generations_line_fk",
    }).onDelete("restrict"),
    unique("billing_pilot_allocation_generations_opening_unique").on(
      t.openingHeaderId,
      t.meter,
      t.openingEntryOrdinal,
    ),
    unique("billing_pilot_allocation_generations_reservation_unique").on(
      t.reservationId,
      t.meter,
    ),
    foreignKey({
      columns: [
        t.currentEffectId,
        t.allocationId,
        t.generation,
        t.workspaceId,
        t.grantId,
        t.meter,
      ],
      foreignColumns: generationCurrentEffectRef as [
        AnyPgColumn,
        AnyPgColumn,
        AnyPgColumn,
        AnyPgColumn,
        AnyPgColumn,
        AnyPgColumn,
      ],
      name: "billing_pilot_allocation_generations_current_effect_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        t.currentStorageEffectId,
        t.allocationId,
        t.generation,
        t.workspaceId,
        t.grantId,
        t.meter,
      ],
      foreignColumns: generationCurrentStorageEffectRef as [
        AnyPgColumn,
        AnyPgColumn,
        AnyPgColumn,
        AnyPgColumn,
        AnyPgColumn,
        AnyPgColumn,
      ],
      name: "billing_pilot_allocation_generations_storage_effect_fk",
    }).onDelete("restrict"),
    check(
      "billing_pilot_allocation_generations_meter_effect_check",
      sql`(${t.meter}='storage.bytes' AND ${t.currentEffectId} IS NULL) OR (${t.meter}<>'storage.bytes' AND ${t.currentStorageEffectId} IS NULL)`,
    ),
    check(
      "billing_pilot_allocation_generations_effect_backing_check",
      sql`(${t.backing}='opening_capacity' AND ${t.openingHeaderId} IS NOT NULL AND ${t.openingEntryOrdinal} IS NOT NULL AND ${t.reservationId} IS NULL) OR (${t.backing}='pilot_reservation' AND ${t.reservationId} IS NOT NULL AND ${t.openingHeaderId} IS NULL AND ${t.openingEntryOrdinal} IS NULL)`,
    ),
    check(
      "billing_pilot_allocation_generations_state_check",
      sql`${t.state} IN ('held','used','released') AND ${t.quantity} BETWEEN 1 AND 9000000000000000 AND ${t.rowVersion} BETWEEN 1 AND 9000000000000000 AND ${t.generation} BETWEEN 1 AND 9000000000000000`,
    ),
  ],
);

export const billingPilotCapacityEffects = pgTable(
  "billing_pilot_capacity_effects",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    grantId: uuid("grant_id").notNull(),
    allocationId: uuid("allocation_id").notNull(),
    generation: bigint("generation", { mode: "bigint" }).notNull(),
    meter: varchar("meter", { length: 80 }).notNull(),
    producer: varchar("producer", { length: 24 }).notNull(),
    operationId: uuid("operation_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    domainOperation: varchar("domain_operation", { length: 64 }).notNull(),
    requestKey: varchar("request_key", { length: 128 }).notNull(),
    requestDigest: varchar("request_digest", { length: 128 }).notNull(),
    intentHash: varchar("intent_hash", { length: 64 }).notNull(),
    effect: varchar("effect", { length: 16 }).notNull(),
    previousResourceVersion: bigint("previous_resource_version", {
      mode: "bigint",
    }),
    currentResourceVersion: bigint("current_resource_version", {
      mode: "bigint",
    }).notNull(),
    beforeState: varchar("before_state", { length: 16 }).notNull(),
    afterState: varchar("after_state", { length: 16 }).notNull(),
    units: bigint("units", { mode: "bigint" }).notNull(),
    auditId: uuid("audit_id").notNull(),
    evidenceRevision: varchar("evidence_revision", { length: 128 }).notNull(),
    resultHash: varchar("result_hash", { length: 64 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [
        t.allocationId,
        t.generation,
        t.workspaceId,
        t.grantId,
        t.meter,
      ],
      foreignColumns: [
        billingPilotAllocationGenerations.allocationId,
        billingPilotAllocationGenerations.generation,
        billingPilotAllocationGenerations.workspaceId,
        billingPilotAllocationGenerations.grantId,
        billingPilotAllocationGenerations.meter,
      ],
      name: "billing_pilot_capacity_effects_generation_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.actorId],
      foreignColumns: [users.id],
      name: "billing_pilot_capacity_effects_actor_id_fkey",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
      name: "billing_pilot_capacity_effects_audit_id_fkey",
    }).onDelete("restrict"),
    unique("billing_pilot_capacity_effects_scope_unique").on(
      t.id,
      t.allocationId,
      t.generation,
      t.workspaceId,
      t.grantId,
      t.meter,
    ),
    unique("billing_pilot_capacity_effects_request_scope_unique").on(
      t.id,
      t.allocationId,
      t.generation,
      t.workspaceId,
      t.grantId,
    ),
    unique("billing_pilot_capacity_effects_audit_unique").on(t.auditId),
    unique("billing_pilot_capacity_effects_operation_unique").on(
      t.workspaceId,
      t.producer,
      t.operationId,
    ),
    unique("billing_pilot_capacity_effects_generation_effect_unique").on(
      t.allocationId,
      t.generation,
      t.effect,
    ),
    check(
      "billing_pilot_capacity_effects_effect_check",
      sql`(${t.effect}='create' AND ${t.beforeState}='held' AND ${t.afterState}='used' AND ${t.previousResourceVersion} IS NULL) OR (${t.effect}='restore' AND ${t.beforeState}='held' AND ${t.afterState}='used' AND ${t.previousResourceVersion} IS NOT NULL AND ${t.currentResourceVersion}>${t.previousResourceVersion}) OR (${t.effect}='archive' AND ${t.beforeState}='used' AND ${t.afterState}='released' AND ${t.previousResourceVersion} IS NOT NULL AND ${t.currentResourceVersion}>${t.previousResourceVersion})`,
    ),
    check(
      "billing_pilot_capacity_effects_kind_check",
      sql`(${t.meter}='intelligence.competitors' AND ${t.producer}='intelligence' AND ${t.domainOperation} IN ('intelligence.competitor.create','intelligence.competitor.archive','intelligence.competitor.restore')) OR (${t.meter}='planning.campaigns' AND ${t.producer}='planning' AND ${t.domainOperation} IN ('planning.campaign.create','planning.campaign.archive','planning.campaign.restore')) OR (${t.meter}='advertising.campaigns' AND ${t.producer}='advertising' AND ${t.domainOperation} IN ('advertising.campaign.create','advertising.campaign.archive','advertising.campaign.restore'))`,
    ),
    check(
      "billing_pilot_capacity_effects_domain_effect_check",
      sql`(${t.effect}='create' AND ${t.domainOperation} IN ('intelligence.competitor.create','planning.campaign.create','advertising.campaign.create')) OR (${t.effect}='archive' AND ${t.domainOperation} IN ('intelligence.competitor.archive','planning.campaign.archive','advertising.campaign.archive')) OR (${t.effect}='restore' AND ${t.domainOperation} IN ('intelligence.competitor.restore','planning.campaign.restore','advertising.campaign.restore'))`,
    ),
    check(
      "billing_pilot_capacity_effects_value_check",
      sql`${t.generation} BETWEEN 1 AND 9000000000000000 AND ${t.currentResourceVersion} BETWEEN 1 AND 9000000000000000 AND (${t.previousResourceVersion} IS NULL OR ${t.previousResourceVersion} BETWEEN 1 AND 9000000000000000) AND ${t.units}=1`,
    ),
    check(
      "billing_pilot_capacity_effects_hash_check",
      sql`${t.intentHash} ~ '^[0-9a-f]{64}$' AND ${t.resultHash} ~ '^[0-9a-f]{64}$' AND ${t.requestDigest} ~ '^[0-9a-f]{64,128}$'`,
    ),
  ],
);

export const billingPilotCapacityRequestBindings = pgTable(
  "billing_pilot_capacity_request_bindings",
  {
    id: uuid("id").notNull().unique(),
    workspaceId: uuid("workspace_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    domainOperation: varchar("domain_operation", { length: 64 }).notNull(),
    requestKey: varchar("request_key", { length: 128 }).notNull(),
    requestDigest: varchar("request_digest", { length: 128 }),
    state: varchar("state", { length: 16 }).notNull(),
    grantId: uuid("grant_id").notNull(),
    allocationId: uuid("allocation_id"),
    generation: bigint("generation", { mode: "bigint" }),
    resourceId: uuid("resource_id"),
    operationId: uuid("operation_id"),
    effectId: uuid("effect_id"),
    auditId: uuid("audit_id").notNull(),
    scrubAuditId: uuid("scrub_audit_id"),
    createdAt: createdAt(),
    scrubbedAt: timestamp("scrubbed_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({
      name: "billing_pilot_capacity_request_bindings_pk",
      columns: [t.workspaceId, t.actorId, t.domainOperation, t.requestKey],
    }),
    foreignKey({
      columns: [t.actorId],
      foreignColumns: [users.id],
      name: "billing_pilot_capacity_request_bindings_actor_id_fkey",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.grantId, t.workspaceId],
      foreignColumns: [billingPilotGrants.id, billingPilotGrants.workspaceId],
      name: "billing_pilot_capacity_request_bindings_grant_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        t.effectId,
        t.allocationId,
        t.generation,
        t.workspaceId,
        t.grantId,
      ],
      foreignColumns: [
        billingPilotCapacityEffects.id,
        billingPilotCapacityEffects.allocationId,
        billingPilotCapacityEffects.generation,
        billingPilotCapacityEffects.workspaceId,
        billingPilotCapacityEffects.grantId,
      ],
      name: "billing_pilot_capacity_request_bindings_effect_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
      name: "billing_pilot_capacity_request_bindings_audit_id_fkey",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.scrubAuditId],
      foreignColumns: [identityAuditEvents.id],
      name: "billing_pilot_capacity_request_bindings_scrub_audit_id_fkey",
    }).onDelete("restrict"),
    unique("billing_pilot_capacity_request_bindings_audit_unique").on(
      t.auditId,
    ),
    unique("billing_pilot_capacity_request_bindings_scrub_audit_unique").on(
      t.scrubAuditId,
    ),
    check(
      "billing_pilot_capacity_request_bindings_domain_check",
      sql`${t.domainOperation} IN ('intelligence.competitor.create','intelligence.competitor.archive','intelligence.competitor.restore','planning.campaign.create','planning.campaign.archive','planning.campaign.restore','advertising.campaign.create','advertising.campaign.archive','advertising.campaign.restore')`,
    ),
    check(
      "billing_pilot_capacity_request_bindings_key_check",
      sql`length(${t.requestKey}) BETWEEN 16 AND 128 AND ${t.requestKey} !~ '[^!-~]'`,
    ),
    check(
      "billing_pilot_capacity_request_bindings_state_check",
      sql`(${t.state}='committed' AND ${t.requestDigest} IS NOT NULL AND ${t.requestDigest} ~ '^[0-9a-f]{64,128}$' AND ${t.allocationId} IS NOT NULL AND ${t.generation} IS NOT NULL AND ${t.resourceId} IS NOT NULL AND ${t.operationId} IS NOT NULL AND ${t.effectId} IS NOT NULL AND ${t.scrubAuditId} IS NULL AND ${t.scrubbedAt} IS NULL) OR (${t.state}='scrubbed' AND ${t.scrubbedAt} IS NOT NULL AND ((${t.allocationId} IS NULL AND ${t.generation} IS NULL AND ${t.resourceId} IS NULL AND ${t.operationId} IS NULL AND ${t.effectId} IS NULL) OR (${t.allocationId} IS NOT NULL AND ${t.generation} IS NOT NULL AND ${t.resourceId} IS NOT NULL AND ${t.operationId} IS NOT NULL AND ${t.effectId} IS NOT NULL)))`,
    ),
  ],
);

usageOpeningSnapshotRef.push(
  billingPilotOpeningMeterSnapshots.headerId,
  billingPilotOpeningMeterSnapshots.workspaceId,
  billingPilotOpeningMeterSnapshots.grantId,
  billingPilotOpeningMeterSnapshots.meter,
  billingPilotOpeningMeterSnapshots.headerSequence,
);
allocationCurrentGenerationRef.push(
  billingPilotAllocationGenerations.allocationId,
  billingPilotAllocationGenerations.generation,
  billingPilotAllocationGenerations.workspaceId,
  billingPilotAllocationGenerations.grantId,
  billingPilotAllocationGenerations.meter,
);
generationCurrentEffectRef.push(
  billingPilotCapacityEffects.id,
  billingPilotCapacityEffects.allocationId,
  billingPilotCapacityEffects.generation,
  billingPilotCapacityEffects.workspaceId,
  billingPilotCapacityEffects.grantId,
  billingPilotCapacityEffects.meter,
);

export const billingPilotStorageEffects = pgTable(
  "billing_pilot_storage_effects",
  {
    id: uuid("id").primaryKey(),
    allocationId: uuid("allocation_id").notNull(),
    generation: bigint("generation", { mode: "bigint" }).notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    grantId: uuid("grant_id").notNull(),
    meter: varchar("meter", { length: 80 }).notNull().default("storage.bytes"),
    producer: varchar("producer", { length: 24 }).notNull().default("creative"),
    mediaId: uuid("media_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    kind: varchar("kind", { length: 16 }).notNull(),
    beforeState: varchar("before_state", { length: 16 }),
    afterState: varchar("after_state", { length: 16 }).notNull(),
    units: bigint("units", { mode: "bigint" }).notNull(),
    bindingHash: varchar("binding_hash", { length: 64 }).notNull(),
    objectVersion: text("object_version"),
    checksumSha256: varchar("checksum_sha256", { length: 64 }),
    predecessorId: uuid("predecessor_id"),
    previousVersion: bigint("previous_version", { mode: "bigint" }).notNull(),
    sourceEffectId: uuid("source_effect_id"),
    auditId: uuid("audit_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("billing_pilot_storage_effects_audit_id_key").on(t.auditId),
    foreignKey({
      columns: [t.mediaId],
      foreignColumns: [creativeMedia.id],
      name: "billing_pilot_storage_effects_media_id_fkey",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.actorId],
      foreignColumns: [users.id],
      name: "billing_pilot_storage_effects_actor_id_fkey",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.sourceEffectId],
      foreignColumns: [creativeMediaEffects.id],
      name: "billing_pilot_storage_effects_source_effect_id_fkey",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
      name: "billing_pilot_storage_effects_audit_id_fkey",
    }).onDelete("restrict"),
    unique("billing_pilot_storage_effects_scope_unique").on(
      t.id,
      t.allocationId,
      t.generation,
      t.workspaceId,
      t.grantId,
      t.meter,
    ),
    unique("billing_pilot_storage_effects_kind_unique").on(
      t.allocationId,
      t.generation,
      t.kind,
    ),
    foreignKey({
      columns: [t.predecessorId],
      foreignColumns: [t.id],
      name: "billing_pilot_storage_effects_predecessor_id_fkey",
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        t.allocationId,
        t.generation,
        t.workspaceId,
        t.grantId,
        t.meter,
      ],
      foreignColumns: [
        billingPilotAllocationGenerations.allocationId,
        billingPilotAllocationGenerations.generation,
        billingPilotAllocationGenerations.workspaceId,
        billingPilotAllocationGenerations.grantId,
        billingPilotAllocationGenerations.meter,
      ],
      name: "billing_pilot_storage_effects_generation_fk",
    }).onDelete("restrict"),
    check(
      "billing_pilot_storage_effects_meter_check",
      sql`${t.meter}='storage.bytes' AND ${t.producer}='creative'`,
    ),
    check(
      "billing_pilot_storage_effects_units_check",
      sql`${t.units} BETWEEN 1 AND 9000000000000000 AND ${t.previousVersion}>=0 AND ${t.bindingHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "billing_pilot_storage_effects_capture_check",
      sql`(${t.kind}='capture' AND ${t.objectVersion} IS NOT NULL AND ${t.checksumSha256} IS NOT NULL AND ${t.checksumSha256} ~ '^[0-9a-f]{64}$') OR (${t.kind}<>'capture' AND ${t.objectVersion} IS NULL AND ${t.checksumSha256} IS NULL)`,
    ),
    check(
      "billing_pilot_storage_effects_state_check",
      sql`(${t.kind}='hold' AND ${t.beforeState} IS NULL AND ${t.afterState}='held' AND ${t.predecessorId} IS NULL AND ${t.sourceEffectId} IS NULL) OR (${t.kind}='capture' AND ${t.beforeState} IS NOT NULL AND ${t.beforeState}='held' AND ${t.afterState}='used' AND ${t.predecessorId} IS NOT NULL AND ${t.sourceEffectId} IS NULL) OR (${t.kind}='release_held' AND ${t.beforeState} IS NOT NULL AND ${t.beforeState}='held' AND ${t.afterState}='released' AND ${t.predecessorId} IS NOT NULL AND ${t.sourceEffectId} IS NOT NULL) OR (${t.kind}='release_used' AND ${t.beforeState} IS NOT NULL AND ${t.beforeState}='used' AND ${t.afterState}='released' AND ${t.predecessorId} IS NOT NULL AND ${t.sourceEffectId} IS NOT NULL)`,
    ),
  ],
);
generationCurrentStorageEffectRef.push(
  billingPilotStorageEffects.id,
  billingPilotStorageEffects.allocationId,
  billingPilotStorageEffects.generation,
  billingPilotStorageEffects.workspaceId,
  billingPilotStorageEffects.grantId,
  billingPilotStorageEffects.meter,
);

/** Job allocation on the existing storage.bytes meter; it is not a media/upload row. */
export const billingPilotGeneratedOutputAllocations = pgTable(
  "billing_pilot_generated_output_allocations",
  {
    id: uuid("id").primaryKey(),
    reservationId: uuid("reservation_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    grantId: uuid("grant_id").notNull(),
    jobId: uuid("job_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    inputHash: varchar("input_hash", { length: 64 }).notNull(),
    operation: varchar("operation", { length: 24 }).notNull(),
    requestedBytes: bigint("requested_bytes", { mode: "bigint" }).notNull(),
    actualBytes: bigint("actual_bytes", { mode: "bigint" }),
    state: varchar("state", { length: 16 }).notNull(),
    bindingHash: varchar("binding_hash", { length: 64 }).notNull(),
    currentEffectId: uuid("current_effect_id"),
    version: bigint("version", { mode: "bigint" }).notNull().default(sql`0`),
    createdAt: createdAt(),
  },
  (t) => [
    unique("billing_pilot_generated_output_allocations_reservation_uq").on(
      t.reservationId,
    ),
    unique("billing_pilot_generated_output_allocations_job_uq").on(
      t.workspaceId,
      t.grantId,
      t.jobId,
    ),
    unique("billing_pilot_generated_output_allocations_scope_uq").on(
      t.id,
      t.reservationId,
      t.workspaceId,
      t.grantId,
      t.jobId,
    ),
    foreignKey({
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [creativeJobs.workspaceId, creativeJobs.id],
      name: "billing_pilot_generated_output_allocations_job_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.grantId, t.workspaceId],
      foreignColumns: [billingPilotGrants.id, billingPilotGrants.workspaceId],
      name: "billing_pilot_generated_output_allocations_grant_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.reservationId, t.workspaceId, t.grantId],
      foreignColumns: [
        billingPilotReservations.id,
        billingPilotReservations.workspaceId,
        billingPilotReservations.grantId,
      ],
      name: "billing_pilot_generated_output_allocations_reservation_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.actorId],
      foreignColumns: [users.id],
      name: "billing_pilot_generated_output_allocations_actor_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.id, t.currentEffectId],
      foreignColumns: generatedOutputCurrentEffectRef as [
        AnyPgColumn,
        AnyPgColumn,
      ],
      name: "billing_pilot_generated_output_current_effect_fk",
    }).onDelete("restrict"),
    check(
      "billing_pilot_generated_output_allocations_terminal_state_check",
      sql`(${t.state}='held' AND ${t.actualBytes} IS NULL) OR (${t.state}='used' AND ${t.actualBytes} BETWEEN 1 AND ${t.requestedBytes}) OR (${t.state}='released' AND (${t.actualBytes} IS NULL OR ${t.actualBytes} BETWEEN 1 AND ${t.requestedBytes}))`,
    ),
    check(
      "billing_pilot_generated_output_allocations_bounds_check",
      sql`${t.inputHash} ~ '^[0-9a-f]{64}$' AND ${t.bindingHash} ~ '^[0-9a-f]{64}$' AND ((${t.operation} IN ('image','persona_base') AND ${t.requestedBytes}=10485760) OR (${t.operation}='video' AND ${t.requestedBytes}=52428800)) AND (${t.actualBytes} IS NULL OR ${t.actualBytes} BETWEEN 1 AND ${t.requestedBytes}) AND ${t.state} IN ('held','used','released') AND ${t.version} BETWEEN 0 AND 9000000000000000`,
    ),
  ],
);

export const billingPilotGeneratedOutputEffects = pgTable(
  "billing_pilot_generated_output_effects",
  {
    id: uuid("id").primaryKey(),
    allocationId: uuid("allocation_id").notNull(),
    reservationId: uuid("reservation_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    grantId: uuid("grant_id").notNull(),
    jobId: uuid("job_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    inputHash: varchar("input_hash", { length: 64 }).notNull(),
    operation: varchar("operation", { length: 24 }).notNull(),
    kind: varchar("kind", { length: 16 }).notNull(),
    beforeState: varchar("before_state", { length: 16 }),
    afterState: varchar("after_state", { length: 16 }).notNull(),
    requestedBytes: bigint("requested_bytes", { mode: "bigint" }).notNull(),
    actualBytes: bigint("actual_bytes", { mode: "bigint" }),
    bindingHash: varchar("binding_hash", { length: 64 }).notNull(),
    objectKey: text("object_key"),
    objectVersion: text("object_version"),
    checksumSha256: varchar("checksum_sha256", { length: 64 }),
    outputEffectId: uuid("output_effect_id"),
    noOutputEffectId: uuid("no_output_effect_id"),
    deletionEffectId: uuid("deletion_effect_id"),
    providerRequestId: text("provider_request_id"),
    terminalReceiptId: uuid("terminal_receipt_id"),
    terminalReceiptHash: varchar("terminal_receipt_hash", { length: 64 }),
    jobClaimToken: uuid("job_claim_token"),
    evidenceRevision: varchar("evidence_revision", { length: 128 }).notNull(),
    jobFence: bigint("job_fence", { mode: "bigint" }).notNull(),
    previousEffectId: uuid("previous_effect_id"),
    previousVersion: bigint("previous_version", { mode: "bigint" }).notNull(),
    auditId: uuid("audit_id").notNull(),
    resultHash: varchar("result_hash", { length: 64 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("billing_pilot_generated_output_effects_kind_uq").on(
      t.allocationId,
      t.kind,
    ),
    unique("billing_pilot_generated_output_effects_audit_uq").on(t.auditId),
    unique("billing_pilot_generated_output_effects_allocation_id_uq").on(
      t.allocationId,
      t.id,
    ),
    foreignKey({
      columns: [
        t.allocationId,
        t.reservationId,
        t.workspaceId,
        t.grantId,
        t.jobId,
      ],
      foreignColumns: [
        billingPilotGeneratedOutputAllocations.id,
        billingPilotGeneratedOutputAllocations.reservationId,
        billingPilotGeneratedOutputAllocations.workspaceId,
        billingPilotGeneratedOutputAllocations.grantId,
        billingPilotGeneratedOutputAllocations.jobId,
      ],
      name: "billing_pilot_generated_output_effects_allocation_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.actorId],
      foreignColumns: [users.id],
      name: "billing_pilot_generated_output_effects_actor_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
      name: "billing_pilot_generated_output_effects_audit_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.previousEffectId],
      foreignColumns: [t.id],
      name: "billing_pilot_generated_output_effects_predecessor_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.workspaceId, t.jobId, t.terminalReceiptId],
      foreignColumns: [
        creativeGenerationReceipts.workspaceId,
        creativeGenerationReceipts.jobId,
        creativeGenerationReceipts.id,
      ],
      name: "billing_pilot_generated_output_terminal_receipt_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.workspaceId, t.jobId, t.outputEffectId],
      foreignColumns: [
        creativeGenerationReceipts.workspaceId,
        creativeGenerationReceipts.jobId,
        creativeGenerationReceipts.id,
      ],
      name: "billing_pilot_generated_output_source_receipt_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.workspaceId, t.jobId, t.noOutputEffectId],
      foreignColumns: [
        creativeGenerationReceipts.workspaceId,
        creativeGenerationReceipts.jobId,
        creativeGenerationReceipts.id,
      ],
      name: "billing_pilot_generated_output_no_output_receipt_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.workspaceId, t.jobId, t.deletionEffectId],
      foreignColumns: [
        creativeGenerationReceipts.workspaceId,
        creativeGenerationReceipts.jobId,
        creativeGenerationReceipts.id,
      ],
      name: "billing_pilot_generated_output_delete_receipt_fk",
    }).onDelete("restrict"),
    check(
      "billing_pilot_generated_output_effects_transition_check",
      sql`(${t.kind}='hold' AND ${t.beforeState} IS NULL AND ${t.afterState}='held' AND ${t.actualBytes} IS NULL AND ${t.objectKey} IS NULL AND ${t.objectVersion} IS NULL AND ${t.checksumSha256} IS NULL AND ${t.outputEffectId} IS NULL AND ${t.noOutputEffectId} IS NULL AND ${t.deletionEffectId} IS NULL AND ${t.providerRequestId} IS NULL AND ${t.previousEffectId} IS NULL AND ${t.previousVersion}=0 AND ${t.terminalReceiptId} IS NULL AND ${t.terminalReceiptHash} IS NULL AND ${t.jobClaimToken} IS NULL) OR (${t.kind}='capture' AND ${t.beforeState}='held' AND ${t.afterState}='used' AND ${t.actualBytes} BETWEEN 1 AND ${t.requestedBytes} AND ${t.objectKey} IS NOT NULL AND ${t.objectKey}<>'' AND ${t.objectVersion} IS NOT NULL AND ${t.objectVersion}<>'' AND ${t.checksumSha256} ~ '^[0-9a-f]{64}$' AND ${t.outputEffectId} IS NOT NULL AND ${t.noOutputEffectId} IS NULL AND ${t.providerRequestId} IS NOT NULL AND ${t.terminalReceiptId} IS NOT NULL AND ${t.terminalReceiptHash} ~ '^[0-9a-f]{64}$' AND ${t.jobClaimToken} IS NOT NULL) OR (${t.kind}='release_held' AND ${t.beforeState}='held' AND ${t.afterState}='released' AND ${t.actualBytes} IS NULL AND ${t.noOutputEffectId} IS NOT NULL AND ${t.outputEffectId} IS NULL AND ${t.terminalReceiptId} IS NOT NULL AND ${t.terminalReceiptHash} ~ '^[0-9a-f]{64}$' AND ${t.jobClaimToken} IS NOT NULL) OR (${t.kind}='release_used' AND ${t.beforeState}='used' AND ${t.afterState}='released' AND ${t.actualBytes} BETWEEN 1 AND ${t.requestedBytes} AND ${t.objectKey} IS NOT NULL AND ${t.objectKey}<>'' AND ${t.objectVersion} IS NOT NULL AND ${t.objectVersion}<>'' AND ${t.checksumSha256} ~ '^[0-9a-f]{64}$' AND ${t.deletionEffectId} IS NOT NULL AND ${t.outputEffectId} IS NOT NULL AND ${t.noOutputEffectId} IS NULL AND ${t.terminalReceiptId} IS NOT NULL AND ${t.terminalReceiptHash} ~ '^[0-9a-f]{64}$' AND ${t.jobClaimToken} IS NOT NULL)`,
    ),
    check(
      "billing_pilot_generated_output_effects_job_fence_check",
      sql`(${t.kind}='hold' AND ${t.jobFence}=0 AND ${t.previousVersion}=0) OR (${t.kind}<>'hold' AND ${t.jobFence} BETWEEN 1 AND 9000000000000000 AND ${t.previousVersion}>=1)`,
    ),
    check(
      "billing_pilot_generated_output_effects_binding_check",
      sql`${t.inputHash} ~ '^[0-9a-f]{64}$' AND ${t.bindingHash} ~ '^[0-9a-f]{64}$' AND ${t.resultHash} ~ '^[0-9a-f]{64}$' AND ((${t.operation} IN ('image','persona_base') AND ${t.requestedBytes}=10485760) OR (${t.operation}='video' AND ${t.requestedBytes}=52428800)) AND ((${t.operation} IN ('image','persona_base') AND (${t.objectKey} IS NULL OR ${t.objectKey}<>'') AND (${t.checksumSha256} IS NULL OR ${t.checksumSha256} ~ '^[0-9a-f]{64}$')) OR ${t.operation}='video')`,
    ),
  ],
);
generatedOutputCurrentEffectRef.push(
  billingPilotGeneratedOutputEffects.allocationId,
  billingPilotGeneratedOutputEffects.id,
);
