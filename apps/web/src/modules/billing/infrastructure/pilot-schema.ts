import { sql as paritySql, sql } from "drizzle-orm";
import {
  bigint,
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
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import {
  creativeGenerationReceipts,
  creativeJobs,
  creativeMedia,
  creativeMediaEffects,
  creativeQuotes,
} from "@/modules/creative/infrastructure/schema";
import {
  identityAuditEvents,
  identityOperations,
  identityWorkspaces,
} from "@/modules/identity/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";

// The cyclic constraints, including the generated-output current-effect FK, are
// DEFERRABLE INITIALLY DEFERRED in pilot-schema.sql. Drizzle's ForeignKeyBuilder
// has no deferrability API; these SQL-only attributes are verified by PGlite.

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).defaultNow().notNull();

export const billingPilotPolicies = pgTable(
  "billing_pilot_policies",
  {
    policyVersion: varchar("policy_version", { length: 80 }).notNull(),
    policyHash: varchar("policy_hash", { length: 64 }).notNull(),
    policyDocument: jsonb("policy_document").notNull(),
    installedAt: timestamp("installed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "billing_pilot_policies_hash_check",
      paritySql.raw("policy_hash::text ~ '^[0-9a-f]{64}$'::text"),
    ),
    parityPrimaryKey({
      name: "billing_pilot_policies_pkey",
      columns: [t.policyVersion],
    }),
    parityUnique("billing_pilot_policies_version_hash_unique").on(
      t.policyVersion,
      t.policyHash,
    ),
  ],
);

export const billingPilotGrants = pgTable(
  "billing_pilot_grants",
  {
    id: uuid("id").defaultRandom().notNull(),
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
  (t): ParityExtraConfig[] => [
    parityUnique("billing_pilot_grants_id_workspace_issuer_unique").on(
      t.id,
      t.workspaceId,
      t.issuedBy,
    ),
    parityUnique("billing_pilot_grants_id_workspace_policy_unique").on(
      t.id,
      t.workspaceId,
      t.policyVersion,
      t.policyHash,
    ),
    parityUnique("billing_pilot_grants_id_workspace_unique").on(
      t.id,
      t.workspaceId,
    ),
    parityForeignKey({
      name: "billing_pilot_grants_issued_by_fkey",
      columns: [t.issuedBy],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityPrimaryKey({ name: "billing_pilot_grants_pkey", columns: [t.id] }),
    parityForeignKey({
      name: "billing_pilot_grants_policy_tuple_fk",
      columns: [t.policyVersion, t.policyHash],
      foreignColumns: [
        billingPilotPolicies.policyVersion,
        billingPilotPolicies.policyHash,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_pilot_grants_policy_version_fkey",
      columns: [t.policyVersion],
      foreignColumns: [billingPilotPolicies.policyVersion],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "billing_pilot_grants_source_check",
      paritySql.raw(
        "source::text = ANY (ARRAY['workspace_create'::character varying, 'owner_enrollment'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "billing_pilot_grants_state_check",
      paritySql.raw(
        "state::text = 'active'::text AND revoked_at IS NULL OR state::text = 'revoked'::text AND revoked_at IS NOT NULL AND revoked_at >= created_at",
      ),
    ),
    parityForeignKey({
      name: "billing_pilot_grants_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("billing_pilot_grants_workspace_unique").on(t.workspaceId),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_pilot_actor_slots_actor_id_fkey",
      columns: [t.actorId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_pilot_actor_slots_grant_fk",
      columns: [t.grantId, t.workspaceId, t.actorId],
      foreignColumns: [
        billingPilotGrants.id,
        billingPilotGrants.workspaceId,
        billingPilotGrants.issuedBy,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("billing_pilot_actor_slots_grant_unique").on(t.grantId),
    parityCheck(
      "billing_pilot_actor_slots_ordinal_check",
      paritySql.raw("slot_ordinal = ANY (ARRAY[1, 2])"),
    ),
    parityPrimaryKey({
      name: "billing_pilot_actor_slots_pk",
      columns: [t.actorId, t.policyVersion, t.slotOrdinal],
    }),
    parityForeignKey({
      name: "billing_pilot_actor_slots_policy_version_fkey",
      columns: [t.policyVersion],
      foreignColumns: [billingPilotPolicies.policyVersion],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("billing_pilot_actor_slots_workspace_unique").on(
      t.workspaceId,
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "billing_pilot_usage_bounds_check",
      paritySql.raw(
        "meter_limit >= 0 AND version >= 1 AND known_used_lower_bound >= 0 AND known_used_lower_bound <= '9000000000000000'::bigint AND known_held_lower_bound >= 0 AND known_held_lower_bound <= '9000000000000000'::bigint AND (known_used_lower_bound + known_held_lower_bound) <= '9000000000000000'::bigint AND (used IS NULL AND held IS NULL OR used IS NOT NULL AND held IS NOT NULL AND used >= 0 AND used <= '9000000000000000'::bigint AND held >= 0 AND held <= '9000000000000000'::bigint AND (used + held) <= '9000000000000000'::bigint) AND (meter_kind::text = 'lifetime'::text AND totals_state::text = 'verified'::text AND used IS NOT NULL AND held IS NOT NULL AND (used + held) <= meter_limit AND known_used_lower_bound = used AND known_held_lower_bound = held AND unavailable_reason IS NULL AND opening_header_id IS NULL AND opening_meter_sequence IS NULL OR meter_kind::text = 'capacity'::text AND opening_header_id IS NOT NULL AND opening_meter_sequence IS NOT NULL AND opening_meter_sequence >= 1 AND opening_meter_sequence <= '9000000000000000'::bigint AND (totals_state::text = 'verified'::text AND used IS NOT NULL AND held IS NOT NULL AND known_used_lower_bound = used AND known_held_lower_bound = held AND unavailable_reason IS NULL OR totals_state::text = 'unavailable'::text AND used IS NULL AND held IS NULL AND unavailable_reason IS NOT NULL AND (unavailable_reason::text = ANY (ARRAY['missing_source_binding'::character varying, 'ambiguous_backing'::character varying, 'missing_measurement'::character varying, 'unconfirmed_deletion'::character varying, 'legacy_quota_mismatch'::character varying, 'inventory_limit_exceeded'::character varying, 'reconciliation_required'::character varying, 'missing_baseline'::character varying]::text[]))))",
      ),
    ),
    parityUnique("billing_pilot_usage_grant_workspace_meter_unique").on(
      t.grantId,
      t.workspaceId,
      t.meter,
    ),
    parityCheck(
      "billing_pilot_usage_kind_check",
      paritySql.raw(
        "(meter::text = ANY (ARRAY['creative.static'::character varying, 'creative.video'::character varying, 'intelligence.research'::character varying, 'planning.relay'::character varying, 'publishing.posts'::character varying]::text[])) AND meter_kind::text = 'lifetime'::text OR (meter::text = ANY (ARRAY['intelligence.competitors'::character varying, 'storage.bytes'::character varying, 'publishing.connections'::character varying, 'planning.campaigns'::character varying, 'advertising.campaigns'::character varying]::text[])) AND meter_kind::text = 'capacity'::text",
      ),
    ),
    parityCheck(
      "billing_pilot_usage_limit_check",
      paritySql.raw(
        "meter::text = 'creative.static'::text AND meter_limit = 50 OR meter::text = 'creative.video'::text AND meter_limit = 10 OR meter::text = 'intelligence.research'::text AND meter_limit = 20 OR meter::text = 'intelligence.competitors'::text AND meter_limit = 10 OR meter::text = 'planning.relay'::text AND meter_limit = 100 OR meter::text = 'storage.bytes'::text AND meter_limit = 1073741824 OR meter::text = 'publishing.connections'::text AND meter_limit = 5 OR meter::text = 'publishing.posts'::text AND meter_limit = 50 OR meter::text = 'planning.campaigns'::text AND meter_limit = 10 OR meter::text = 'advertising.campaigns'::text AND meter_limit = 10",
      ),
    ),
    parityCheck(
      "billing_pilot_usage_meter_check",
      paritySql.raw(
        "meter::text = ANY (ARRAY['creative.static'::character varying, 'creative.video'::character varying, 'intelligence.research'::character varying, 'intelligence.competitors'::character varying, 'planning.relay'::character varying, 'storage.bytes'::character varying, 'publishing.connections'::character varying, 'publishing.posts'::character varying, 'planning.campaigns'::character varying, 'advertising.campaigns'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "billing_pilot_usage_opening_snapshot_fk",
      columns: [
        t.openingHeaderId,
        t.workspaceId,
        t.grantId,
        t.meter,
        t.openingMeterSequence,
      ],
      foreignColumns: [
        billingPilotOpeningMeterSnapshots.headerId,
        billingPilotOpeningMeterSnapshots.workspaceId,
        billingPilotOpeningMeterSnapshots.grantId,
        billingPilotOpeningMeterSnapshots.meter,
        billingPilotOpeningMeterSnapshots.headerSequence,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "billing_pilot_usage_pk",
      columns: [t.grantId, t.meter],
    }),
    parityForeignKey({
      name: "billing_pilot_usage_tenant_fk",
      columns: [t.grantId, t.workspaceId],
      foreignColumns: [billingPilotGrants.id, billingPilotGrants.workspaceId],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
  ],
);

export const billingPilotReservations = pgTable(
  "billing_pilot_reservations",
  {
    id: uuid("id").defaultRandom().notNull(),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "billing_pilot_reservations_hash_check",
      paritySql.raw(
        "intent_hash::text ~ '^[0-9a-f]{64}$'::text AND policy_hash::text ~ '^[0-9a-f]{64}$'::text",
      ),
    ),
    parityUnique("billing_pilot_reservations_id_workspace_grant_unique").on(
      t.id,
      t.workspaceId,
      t.grantId,
    ),
    parityUnique("billing_pilot_reservations_id_workspace_unique").on(
      t.id,
      t.workspaceId,
    ),
    parityUnique("billing_pilot_reservations_idempotency_unique").on(
      t.grantId,
      t.producer,
      t.idempotencyKey,
    ),
    parityUnique("billing_pilot_reservations_operation_unique").on(
      t.grantId,
      t.operationId,
    ),
    parityPrimaryKey({
      name: "billing_pilot_reservations_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "billing_pilot_reservations_producer_check",
      paritySql.raw(
        "producer::text = ANY (ARRAY['creative'::character varying, 'intelligence'::character varying, 'planning'::character varying, 'publishing'::character varying, 'advertising'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "billing_pilot_reservations_scope_fk",
      columns: [t.grantId, t.workspaceId],
      foreignColumns: [billingPilotGrants.id, billingPilotGrants.workspaceId],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "billing_pilot_reservations_state_check",
      paritySql.raw(
        "state::text = ANY (ARRAY['held'::character varying, 'partial'::character varying, 'captured'::character varying, 'released'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "billing_pilot_reservations_version_check",
      paritySql.raw("version >= 1"),
    ),
    parityIndex("billing_pilot_reservations_workspace_created_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("created_at"),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "billing_pilot_reservation_lines_bounds_check",
      paritySql.raw(
        "requested > 0 AND committed >= 0 AND held >= 0 AND released >= 0 AND (committed + held + released) = (requested + approved_growth) AND approved_growth >= 0 AND version >= 1 AND producer_version >= 0 AND (producer_version = 0 AND approved_growth = 0 AND committed = 0 AND held = requested AND released = 0 AND evidence_revision IS NULL AND result_hash IS NULL AND resource_id IS NULL AND evidence_id IS NULL OR producer_version > 0 AND evidence_revision IS NOT NULL AND result_hash IS NOT NULL AND result_hash::text ~ '^[0-9a-f]{64}$'::text AND evidence_id IS NOT NULL)",
      ),
    ),
    parityCheck(
      "billing_pilot_reservation_lines_meter_check",
      paritySql.raw(
        "meter::text = ANY (ARRAY['creative.static'::character varying, 'creative.video'::character varying, 'intelligence.research'::character varying, 'intelligence.competitors'::character varying, 'planning.relay'::character varying, 'storage.bytes'::character varying, 'publishing.connections'::character varying, 'publishing.posts'::character varying, 'planning.campaigns'::character varying, 'advertising.campaigns'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "billing_pilot_reservation_lines_pk",
      columns: [t.reservationId, t.meter],
    }),
    parityForeignKey({
      name: "billing_pilot_reservation_lines_reservation_fk",
      columns: [t.reservationId, t.workspaceId],
      foreignColumns: [
        billingPilotReservations.id,
        billingPilotReservations.workspaceId,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("billing_pilot_reservation_lines_revision_unique").on(
      t.reservationId,
      t.meter,
      t.evidenceRevision,
    ),
    parityUnique("billing_pilot_reservation_lines_workspace_meter_unique").on(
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
  (t): ParityExtraConfig[] => [
    parityUnique(
      "billing_pilot_settlement_evidence_operation_revision_unique",
    ).on(t.producer, t.producerOperationId, t.evidenceRevision),
    parityCheck(
      "billing_pilot_settlement_evidence_outcome_check",
      paritySql.raw(
        "outcome::text = ANY (ARRAY['capture'::character varying, 'release'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "billing_pilot_settlement_evidence_pk",
      columns: [t.reservationId, t.evidenceVersion],
    }),
    parityCheck(
      "billing_pilot_settlement_evidence_producer_check",
      paritySql.raw(
        "producer::text = ANY (ARRAY['creative'::character varying, 'intelligence'::character varying, 'planning'::character varying, 'publishing'::character varying, 'advertising'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "billing_pilot_settlement_evidence_reservation_fk",
      columns: [t.reservationId, t.workspaceId],
      foreignColumns: [
        billingPilotReservations.id,
        billingPilotReservations.workspaceId,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "billing_pilot_settlement_evidence_result_hash_check",
      paritySql.raw("result_hash::text ~ '^[0-9a-f]{64}$'::text"),
    ),
    parityUnique("billing_pilot_settlement_evidence_revision_unique").on(
      t.reservationId,
      t.evidenceRevision,
    ),
    parityCheck(
      "billing_pilot_settlement_evidence_version_check",
      paritySql.raw("evidence_version >= 1"),
    ),
  ],
);

export const billingPilotOpeningHeaders = pgTable(
  "billing_pilot_opening_headers",
  {
    id: uuid("id").notNull(),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_pilot_opening_headers_audit_id_fkey",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("billing_pilot_opening_headers_audit_unique").on(t.auditId),
    parityForeignKey({
      name: "billing_pilot_opening_headers_grant_fk",
      columns: [t.grantId, t.workspaceId, t.policyVersion, t.policyHash],
      foreignColumns: [
        billingPilotGrants.id,
        billingPilotGrants.workspaceId,
        billingPilotGrants.policyVersion,
        billingPilotGrants.policyHash,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("billing_pilot_opening_headers_grant_sequence_unique").on(
      t.grantId,
      t.sequence,
    ),
    parityCheck(
      "billing_pilot_opening_headers_hash_check",
      paritySql.raw(
        "policy_hash::text ~ '^[0-9a-f]{64}$'::text AND collector_source_hash::text ~ '^[0-9a-f]{64}$'::text AND inventory_hash::text ~ '^[0-9a-f]{64}$'::text",
      ),
    ),
    parityForeignKey({
      name: "billing_pilot_opening_headers_issuer_actor_id_fkey",
      columns: [t.issuerActorId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "billing_pilot_opening_headers_pkey",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "billing_pilot_opening_headers_predecessor_fk",
      columns: [t.predecessorId, t.workspaceId, t.grantId],
      foreignColumns: [
        billingPilotOpeningHeaders.id,
        billingPilotOpeningHeaders.workspaceId,
        billingPilotOpeningHeaders.grantId,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "billing_pilot_opening_headers_provenance_check",
      paritySql.raw("octet_length(provenance::text) <= 32768"),
    ),
    parityForeignKey({
      name: "billing_pilot_opening_headers_recovery_operation_fk",
      columns: [t.issuerActorId, t.recoveryOperationId],
      foreignColumns: [
        identityOperations.actorUserId,
        identityOperations.operationId,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("billing_pilot_opening_headers_scope_unique").on(
      t.id,
      t.workspaceId,
      t.grantId,
    ),
    parityCheck(
      "billing_pilot_opening_headers_sequence_check",
      paritySql.raw("sequence >= 1 AND sequence <= '9000000000000000'::bigint"),
    ),
    parityUnique("billing_pilot_opening_headers_sequence_scope_unique").on(
      t.id,
      t.workspaceId,
      t.grantId,
      t.sequence,
    ),
    parityCheck(
      "billing_pilot_opening_headers_source_check",
      paritySql.raw(
        "sequence = 1 AND predecessor_id IS NULL AND source_kind::text = 'initial_enrollment'::text OR sequence > 1 AND predecessor_id IS NOT NULL AND source_kind::text = 'reconciliation'::text",
      ),
    ),
    parityCheck(
      "billing_pilot_opening_headers_time_check",
      paritySql.raw("captured_at >= cutover_at"),
    ),
    parityUniqueIndex("billing_pilot_opening_headers_recovery_grant_unique")
      .using("btree", paritySql.raw("grant_id"))
      .where(paritySql.raw("recovery_operation_id IS NOT NULL")),
    parityUniqueIndex("billing_pilot_opening_headers_recovery_operation_unique")
      .using(
        "btree",
        paritySql.raw("issuer_actor_id"),
        paritySql.raw("recovery_operation_id"),
      )
      .where(paritySql.raw("recovery_operation_id IS NOT NULL")),
    parityUniqueIndex("billing_pilot_publishing_recovery_operation_uq")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("(provenance ->> 'operation_id'::text)"),
      )
      .where(
        paritySql.raw(
          "(provenance ->> 'protocol'::text) = 'mvp-current-publishing-connections-v1'::text",
        ),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "billing_pilot_opening_meter_snapshots_count_check",
      paritySql.raw("entry_count >= 0 AND entry_count <= 10000"),
    ),
    parityUnique(
      "billing_pilot_opening_meter_snapshots_entries_scope_unique",
    ).on(t.headerId, t.workspaceId, t.grantId, t.meter),
    parityCheck(
      "billing_pilot_opening_meter_snapshots_hash_check",
      paritySql.raw(
        "entry_hash::text ~ '^[0-9a-f]{64}$'::text AND source_summary_hash::text ~ '^[0-9a-f]{64}$'::text",
      ),
    ),
    parityForeignKey({
      name: "billing_pilot_opening_meter_snapshots_header_fk",
      columns: [t.headerId, t.workspaceId, t.grantId, t.headerSequence],
      foreignColumns: [
        billingPilotOpeningHeaders.id,
        billingPilotOpeningHeaders.workspaceId,
        billingPilotOpeningHeaders.grantId,
        billingPilotOpeningHeaders.sequence,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "billing_pilot_opening_meter_snapshots_lower_bound_sum_check",
      paritySql.raw(
        "(known_used_lower_bound + known_held_lower_bound) <= '9000000000000000'::bigint",
      ),
    ),
    parityCheck(
      "billing_pilot_opening_meter_snapshots_meter_check",
      paritySql.raw(
        "meter::text = ANY (ARRAY['intelligence.competitors'::character varying, 'planning.campaigns'::character varying, 'advertising.campaigns'::character varying, 'publishing.connections'::character varying, 'storage.bytes'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "billing_pilot_opening_meter_snapshots_pk",
      columns: [t.headerId, t.meter],
    }),
    parityUnique("billing_pilot_opening_meter_snapshots_scope_unique").on(
      t.headerId,
      t.workspaceId,
      t.grantId,
      t.meter,
      t.headerSequence,
    ),
    parityCheck(
      "billing_pilot_opening_meter_snapshots_state_check",
      paritySql.raw(
        "totals_state::text = 'verified'::text AND used IS NOT NULL AND held IS NOT NULL AND used >= 0 AND used <= '9000000000000000'::bigint AND held >= 0 AND held <= '9000000000000000'::bigint AND (used + held) <= '9000000000000000'::bigint AND known_used_lower_bound = used AND known_held_lower_bound = held AND reason IS NULL OR totals_state::text = 'unavailable'::text AND used IS NULL AND held IS NULL AND known_used_lower_bound >= 0 AND known_used_lower_bound <= '9000000000000000'::bigint AND known_held_lower_bound >= 0 AND known_held_lower_bound <= '9000000000000000'::bigint AND reason IS NOT NULL AND (reason::text = ANY (ARRAY['missing_source_binding'::character varying, 'ambiguous_backing'::character varying, 'missing_measurement'::character varying, 'unconfirmed_deletion'::character varying, 'legacy_quota_mismatch'::character varying, 'inventory_limit_exceeded'::character varying, 'reconciliation_required'::character varying, 'missing_baseline'::character varying]::text[]))",
      ),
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
  (t): ParityExtraConfig[] => [
    parityCheck(
      "billing_pilot_opening_entries_classification_check",
      paritySql.raw(
        "classification::text = ANY (ARRAY['used'::character varying, 'held'::character varying, 'released'::character varying, 'unresolved'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "billing_pilot_opening_entries_hash_check",
      paritySql.raw(
        "source_fingerprint::text ~ '^[0-9a-f]{64}$'::text AND backing_hash::text ~ '^[0-9a-f]{64}$'::text",
      ),
    ),
    parityCheck(
      "billing_pilot_opening_entries_ordinal_check",
      paritySql.raw("entry_ordinal >= 0 AND entry_ordinal <= 9999"),
    ),
    parityPrimaryKey({
      name: "billing_pilot_opening_entries_pk",
      columns: [t.headerId, t.meter, t.entryOrdinal],
    }),
    parityCheck(
      "billing_pilot_opening_entries_provenance_size_check",
      paritySql.raw("octet_length(backing_provenance::text) <= 32768"),
    ),
    parityCheck(
      "billing_pilot_opening_entries_quantity_check",
      paritySql.raw(
        "known_lower_bound >= 0 AND known_lower_bound <= '9000000000000000'::bigint AND known_used_lower_bound >= 0 AND known_used_lower_bound <= '9000000000000000'::bigint AND known_held_lower_bound >= 0 AND known_held_lower_bound <= '9000000000000000'::bigint AND (known_used_lower_bound + known_held_lower_bound) <= '9000000000000000'::bigint AND known_lower_bound = (known_used_lower_bound + known_held_lower_bound) AND (classification::text = 'used'::text AND resource_kind IS NOT NULL AND quantity IS NOT NULL AND quantity >= 1 AND quantity <= '9000000000000000'::bigint AND known_lower_bound = quantity AND known_used_lower_bound = quantity AND known_held_lower_bound = 0 OR classification::text = 'held'::text AND resource_kind IS NOT NULL AND quantity IS NOT NULL AND quantity >= 1 AND quantity <= '9000000000000000'::bigint AND known_lower_bound = quantity AND known_used_lower_bound = 0 AND known_held_lower_bound = quantity OR classification::text = 'released'::text AND resource_kind IS NOT NULL AND quantity IS NOT NULL AND quantity >= 1 AND quantity <= '9000000000000000'::bigint AND known_lower_bound = 0 AND known_used_lower_bound = 0 AND known_held_lower_bound = 0 OR classification::text = 'unresolved'::text AND quantity IS NULL AND known_lower_bound = (known_used_lower_bound + known_held_lower_bound))",
      ),
    ),
    parityCheck(
      "billing_pilot_opening_entries_resource_check",
      paritySql.raw(
        "resource_kind IS NULL AND resource_id IS NULL OR resource_kind IS NOT NULL AND resource_id IS NOT NULL AND (meter::text = 'intelligence.competitors'::text AND resource_kind::text = 'competitor'::text OR meter::text = 'planning.campaigns'::text AND resource_kind::text = 'planning_campaign'::text OR meter::text = 'advertising.campaigns'::text AND resource_kind::text = 'advertising_campaign'::text OR meter::text = 'publishing.connections'::text AND resource_kind::text = 'publishing_connection'::text OR meter::text = 'storage.bytes'::text AND resource_kind::text = 'creative_media'::text)",
      ),
    ),
    parityUnique("billing_pilot_opening_entries_scope_unique").on(
      t.headerId,
      t.workspaceId,
      t.grantId,
      t.meter,
      t.entryOrdinal,
    ),
    parityForeignKey({
      name: "billing_pilot_opening_entries_snapshot_fk",
      columns: [t.headerId, t.workspaceId, t.grantId, t.meter],
      foreignColumns: [
        billingPilotOpeningMeterSnapshots.headerId,
        billingPilotOpeningMeterSnapshots.workspaceId,
        billingPilotOpeningMeterSnapshots.grantId,
        billingPilotOpeningMeterSnapshots.meter,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "billing_pilot_opening_entries_source_check",
      paritySql.raw(
        "source_kind::text = 'intelligence_competitor'::text AND meter::text = 'intelligence.competitors'::text OR source_kind::text = 'planning_campaign'::text AND meter::text = 'planning.campaigns'::text OR source_kind::text = 'advertising_campaign'::text AND meter::text = 'advertising.campaigns'::text OR (source_kind::text = ANY (ARRAY['publishing_account'::character varying, 'publishing_oauth_flow'::character varying]::text[])) AND meter::text = 'publishing.connections'::text OR (source_kind::text = ANY (ARRAY['creative_media'::character varying, 'creative_media_effect'::character varying, 'creative_job'::character varying]::text[])) AND meter::text = 'storage.bytes'::text",
      ),
    ),
    parityUnique("billing_pilot_opening_entries_source_unique").on(
      t.headerId,
      t.meter,
      t.sourceKind,
      t.sourceId,
    ),
  ],
);

export const billingPilotResourceAllocations = pgTable(
  "billing_pilot_resource_allocations",
  {
    id: uuid("id").notNull(),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_pilot_resource_allocations_current_generation_fk",
      columns: [t.id, t.currentGeneration, t.workspaceId, t.grantId, t.meter],
      foreignColumns: [
        billingPilotAllocationGenerations.allocationId,
        billingPilotAllocationGenerations.generation,
        billingPilotAllocationGenerations.workspaceId,
        billingPilotAllocationGenerations.grantId,
        billingPilotAllocationGenerations.meter,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "billing_pilot_resource_allocations_generation_check",
      paritySql.raw(
        "current_generation >= 1 AND current_generation <= '9000000000000000'::bigint AND row_version >= 1 AND row_version <= '9000000000000000'::bigint",
      ),
    ),
    parityForeignKey({
      name: "billing_pilot_resource_allocations_grant_fk",
      columns: [t.grantId, t.workspaceId],
      foreignColumns: [billingPilotGrants.id, billingPilotGrants.workspaceId],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "billing_pilot_resource_allocations_kind_check",
      paritySql.raw(
        "meter::text = 'intelligence.competitors'::text AND producer::text = 'intelligence'::text AND resource_kind::text = 'competitor'::text OR meter::text = 'planning.campaigns'::text AND producer::text = 'planning'::text AND resource_kind::text = 'planning_campaign'::text OR meter::text = 'advertising.campaigns'::text AND producer::text = 'advertising'::text AND resource_kind::text = 'advertising_campaign'::text OR meter::text = 'publishing.connections'::text AND producer::text = 'publishing'::text AND resource_kind::text = 'publishing_connection'::text OR meter::text = 'storage.bytes'::text AND producer::text = 'creative'::text AND resource_kind::text = 'creative_media'::text",
      ),
    ),
    parityPrimaryKey({
      name: "billing_pilot_resource_allocations_pkey",
      columns: [t.id],
    }),
    parityUnique("billing_pilot_resource_allocations_resource_unique").on(
      t.workspaceId,
      t.grantId,
      t.meter,
      t.producer,
      t.resourceKind,
      t.resourceId,
    ),
    parityUnique("billing_pilot_resource_allocations_scope_unique").on(
      t.id,
      t.workspaceId,
      t.grantId,
      t.meter,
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_pilot_allocation_generations_current_effect_fk",
      columns: [
        t.currentEffectId,
        t.allocationId,
        t.generation,
        t.workspaceId,
        t.grantId,
        t.meter,
      ],
      foreignColumns: [
        billingPilotCapacityEffects.id,
        billingPilotCapacityEffects.allocationId,
        billingPilotCapacityEffects.generation,
        billingPilotCapacityEffects.workspaceId,
        billingPilotCapacityEffects.grantId,
        billingPilotCapacityEffects.meter,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "billing_pilot_allocation_generations_effect_backing_check",
      paritySql.raw(
        "backing::text = 'opening_capacity'::text AND opening_header_id IS NOT NULL AND opening_entry_ordinal IS NOT NULL AND reservation_id IS NULL OR backing::text = 'pilot_reservation'::text AND reservation_id IS NOT NULL AND opening_header_id IS NULL AND opening_entry_ordinal IS NULL",
      ),
    ),
    parityForeignKey({
      name: "billing_pilot_allocation_generations_grant_fk",
      columns: [t.allocationId, t.workspaceId, t.grantId, t.meter],
      foreignColumns: [
        billingPilotResourceAllocations.id,
        billingPilotResourceAllocations.workspaceId,
        billingPilotResourceAllocations.grantId,
        billingPilotResourceAllocations.meter,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_pilot_allocation_generations_line_fk",
      columns: [t.reservationId, t.workspaceId, t.meter],
      foreignColumns: [
        billingPilotReservationLines.reservationId,
        billingPilotReservationLines.workspaceId,
        billingPilotReservationLines.meter,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "billing_pilot_allocation_generations_meter_effect_check",
      paritySql.raw(
        "meter::text = 'storage.bytes'::text AND current_effect_id IS NULL OR meter::text <> 'storage.bytes'::text AND current_storage_effect_id IS NULL",
      ),
    ),
    parityForeignKey({
      name: "billing_pilot_allocation_generations_opening_fk",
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
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("billing_pilot_allocation_generations_opening_unique").on(
      t.openingHeaderId,
      t.meter,
      t.openingEntryOrdinal,
    ),
    parityPrimaryKey({
      name: "billing_pilot_allocation_generations_pk",
      columns: [t.allocationId, t.generation],
    }),
    parityForeignKey({
      name: "billing_pilot_allocation_generations_reservation_fk",
      columns: [t.reservationId, t.workspaceId, t.grantId],
      foreignColumns: [
        billingPilotReservations.id,
        billingPilotReservations.workspaceId,
        billingPilotReservations.grantId,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("billing_pilot_allocation_generations_reservation_unique").on(
      t.reservationId,
      t.meter,
    ),
    parityUnique("billing_pilot_allocation_generations_scope_unique").on(
      t.allocationId,
      t.generation,
      t.workspaceId,
      t.grantId,
      t.meter,
    ),
    parityCheck(
      "billing_pilot_allocation_generations_state_check",
      paritySql.raw(
        "(state::text = ANY (ARRAY['held'::character varying, 'used'::character varying, 'released'::character varying]::text[])) AND quantity >= 1 AND quantity <= '9000000000000000'::bigint AND row_version >= 1 AND row_version <= '9000000000000000'::bigint AND generation >= 1 AND generation <= '9000000000000000'::bigint",
      ),
    ),
    parityForeignKey({
      name: "billing_pilot_allocation_generations_storage_effect_fk",
      columns: [
        t.currentStorageEffectId,
        t.allocationId,
        t.generation,
        t.workspaceId,
        t.grantId,
        t.meter,
      ],
      foreignColumns: [
        billingPilotStorageEffects.id,
        billingPilotStorageEffects.allocationId,
        billingPilotStorageEffects.generation,
        billingPilotStorageEffects.workspaceId,
        billingPilotStorageEffects.grantId,
        billingPilotStorageEffects.meter,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
  ],
);

export const billingPilotCapacityEffects = pgTable(
  "billing_pilot_capacity_effects",
  {
    id: uuid("id").notNull(),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_pilot_capacity_effects_actor_id_fkey",
      columns: [t.actorId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_pilot_capacity_effects_audit_id_fkey",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("billing_pilot_capacity_effects_audit_unique").on(t.auditId),
    parityCheck(
      "billing_pilot_capacity_effects_domain_effect_check",
      paritySql.raw(
        "effect::text = 'create'::text AND (domain_operation::text = ANY (ARRAY['intelligence.competitor.create'::character varying, 'planning.campaign.create'::character varying, 'advertising.campaign.create'::character varying, 'publishing.connection.attach'::character varying]::text[])) OR effect::text = 'restore'::text AND (domain_operation::text = ANY (ARRAY['intelligence.competitor.restore'::character varying, 'planning.campaign.restore'::character varying, 'advertising.campaign.restore'::character varying, 'publishing.connection.restore'::character varying]::text[])) OR effect::text = 'archive'::text AND (domain_operation::text = ANY (ARRAY['intelligence.competitor.archive'::character varying, 'planning.campaign.archive'::character varying, 'advertising.campaign.archive'::character varying, 'publishing.connection.disconnect'::character varying]::text[])) OR effect::text = 'fail'::text AND domain_operation::text = 'publishing.connection.fail'::text OR effect::text = 'refresh'::text AND domain_operation::text = 'publishing.connection.refresh'::text",
      ),
    ),
    parityCheck(
      "billing_pilot_capacity_effects_effect_check",
      paritySql.raw(
        "effect::text = 'create'::text AND before_state::text = 'held'::text AND after_state::text = 'used'::text AND previous_resource_version IS NULL OR effect::text = 'restore'::text AND before_state::text = 'held'::text AND after_state::text = 'used'::text AND previous_resource_version IS NOT NULL AND current_resource_version > previous_resource_version OR effect::text = 'archive'::text AND before_state::text = 'used'::text AND after_state::text = 'released'::text AND previous_resource_version IS NOT NULL AND current_resource_version > previous_resource_version OR meter::text = 'publishing.connections'::text AND producer::text = 'publishing'::text AND effect::text = 'fail'::text AND before_state::text = 'held'::text AND after_state::text = 'released'::text AND previous_resource_version IS NULL OR meter::text = 'publishing.connections'::text AND producer::text = 'publishing'::text AND effect::text = 'refresh'::text AND before_state::text = 'used'::text AND after_state::text = 'used'::text AND previous_resource_version IS NOT NULL AND current_resource_version > previous_resource_version",
      ),
    ),
    parityForeignKey({
      name: "billing_pilot_capacity_effects_generation_fk",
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
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "billing_pilot_capacity_effects_hash_check",
      paritySql.raw(
        "intent_hash::text ~ '^[0-9a-f]{64}$'::text AND result_hash::text ~ '^[0-9a-f]{64}$'::text AND request_digest::text ~ '^[0-9a-f]{64,128}$'::text",
      ),
    ),
    parityCheck(
      "billing_pilot_capacity_effects_kind_check",
      paritySql.raw(
        "meter::text = 'intelligence.competitors'::text AND producer::text = 'intelligence'::text AND (domain_operation::text = ANY (ARRAY['intelligence.competitor.create'::character varying, 'intelligence.competitor.archive'::character varying, 'intelligence.competitor.restore'::character varying]::text[])) OR meter::text = 'planning.campaigns'::text AND producer::text = 'planning'::text AND (domain_operation::text = ANY (ARRAY['planning.campaign.create'::character varying, 'planning.campaign.archive'::character varying, 'planning.campaign.restore'::character varying]::text[])) OR meter::text = 'advertising.campaigns'::text AND producer::text = 'advertising'::text AND (domain_operation::text = ANY (ARRAY['advertising.campaign.create'::character varying, 'advertising.campaign.archive'::character varying, 'advertising.campaign.restore'::character varying]::text[])) OR meter::text = 'publishing.connections'::text AND producer::text = 'publishing'::text AND (domain_operation::text = ANY (ARRAY['publishing.connection.attach'::character varying, 'publishing.connection.restore'::character varying, 'publishing.connection.fail'::character varying, 'publishing.connection.refresh'::character varying, 'publishing.connection.disconnect'::character varying]::text[]))",
      ),
    ),
    parityUnique("billing_pilot_capacity_effects_operation_unique").on(
      t.workspaceId,
      t.producer,
      t.operationId,
    ),
    parityPrimaryKey({
      name: "billing_pilot_capacity_effects_pkey",
      columns: [t.id],
    }),
    parityUnique("billing_pilot_capacity_effects_request_scope_unique").on(
      t.id,
      t.allocationId,
      t.generation,
      t.workspaceId,
      t.grantId,
    ),
    parityUnique("billing_pilot_capacity_effects_scope_unique").on(
      t.id,
      t.allocationId,
      t.generation,
      t.workspaceId,
      t.grantId,
      t.meter,
    ),
    parityCheck(
      "billing_pilot_capacity_effects_value_check",
      paritySql.raw(
        "generation >= 1 AND generation <= '9000000000000000'::bigint AND current_resource_version >= 1 AND current_resource_version <= '9000000000000000'::bigint AND (previous_resource_version IS NULL OR previous_resource_version >= 1 AND previous_resource_version <= '9000000000000000'::bigint) AND units = 1",
      ),
    ),
    parityUniqueIndex("billing_pilot_capacity_terminal_effect_uq")
      .using(
        "btree",
        paritySql.raw("allocation_id"),
        paritySql.raw("generation"),
        paritySql.raw("effect"),
      )
      .where(paritySql.raw("effect::text <> 'refresh'::text")),
  ],
);

export const billingPilotCapacityRequestBindings = pgTable(
  "billing_pilot_capacity_request_bindings",
  {
    id: uuid("id").notNull(),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_pilot_capacity_request_bindings_actor_id_fkey",
      columns: [t.actorId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_pilot_capacity_request_bindings_audit_id_fkey",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("billing_pilot_capacity_request_bindings_audit_unique").on(
      t.auditId,
    ),
    parityCheck(
      "billing_pilot_capacity_request_bindings_domain_check",
      paritySql.raw(
        "domain_operation::text = ANY (ARRAY['intelligence.competitor.create'::character varying, 'intelligence.competitor.archive'::character varying, 'intelligence.competitor.restore'::character varying, 'planning.campaign.create'::character varying, 'planning.campaign.archive'::character varying, 'planning.campaign.restore'::character varying, 'advertising.campaign.create'::character varying, 'advertising.campaign.archive'::character varying, 'advertising.campaign.restore'::character varying, 'publishing.connection.attach'::character varying, 'publishing.connection.restore'::character varying, 'publishing.connection.fail'::character varying, 'publishing.connection.refresh'::character varying, 'publishing.connection.disconnect'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "billing_pilot_capacity_request_bindings_effect_fk",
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
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_pilot_capacity_request_bindings_grant_fk",
      columns: [t.grantId, t.workspaceId],
      foreignColumns: [billingPilotGrants.id, billingPilotGrants.workspaceId],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("billing_pilot_capacity_request_bindings_id_key").on(t.id),
    parityCheck(
      "billing_pilot_capacity_request_bindings_key_check",
      paritySql.raw(
        "length(request_key::text) >= 16 AND length(request_key::text) <= 128 AND request_key::text !~ '[^!-~]'::text",
      ),
    ),
    parityPrimaryKey({
      name: "billing_pilot_capacity_request_bindings_pk",
      columns: [t.workspaceId, t.actorId, t.domainOperation, t.requestKey],
    }),
    parityForeignKey({
      name: "billing_pilot_capacity_request_bindings_scrub_audit_id_fkey",
      columns: [t.scrubAuditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique(
      "billing_pilot_capacity_request_bindings_scrub_audit_unique",
    ).on(t.scrubAuditId),
    parityCheck(
      "billing_pilot_capacity_request_bindings_state_check",
      paritySql.raw(
        "state::text = 'committed'::text AND request_digest IS NOT NULL AND request_digest::text ~ '^[0-9a-f]{64,128}$'::text AND allocation_id IS NOT NULL AND generation IS NOT NULL AND resource_id IS NOT NULL AND operation_id IS NOT NULL AND effect_id IS NOT NULL AND scrub_audit_id IS NULL AND scrubbed_at IS NULL OR state::text = 'scrubbed'::text AND scrubbed_at IS NOT NULL AND (allocation_id IS NULL AND generation IS NULL AND resource_id IS NULL AND operation_id IS NULL AND effect_id IS NULL OR allocation_id IS NOT NULL AND generation IS NOT NULL AND resource_id IS NOT NULL AND operation_id IS NOT NULL AND effect_id IS NOT NULL)",
      ),
    ),
  ],
);

export const billingPilotStorageEffects = pgTable(
  "billing_pilot_storage_effects",
  {
    id: uuid("id").notNull(),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_pilot_storage_effects_actor_id_fkey",
      columns: [t.actorId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_pilot_storage_effects_audit_id_fkey",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("billing_pilot_storage_effects_audit_id_key").on(t.auditId),
    parityCheck(
      "billing_pilot_storage_effects_capture_check",
      paritySql.raw(
        "kind::text = 'capture'::text AND object_version IS NOT NULL AND checksum_sha256 IS NOT NULL AND checksum_sha256::text ~ '^[0-9a-f]{64}$'::text OR kind::text <> 'capture'::text AND object_version IS NULL AND checksum_sha256 IS NULL",
      ),
    ),
    parityForeignKey({
      name: "billing_pilot_storage_effects_generation_fk",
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
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("billing_pilot_storage_effects_kind_unique").on(
      t.allocationId,
      t.generation,
      t.kind,
    ),
    parityForeignKey({
      name: "billing_pilot_storage_effects_media_id_fkey",
      columns: [t.mediaId],
      foreignColumns: [creativeMedia.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "billing_pilot_storage_effects_meter_check",
      paritySql.raw(
        "meter::text = 'storage.bytes'::text AND producer::text = 'creative'::text",
      ),
    ),
    parityPrimaryKey({
      name: "billing_pilot_storage_effects_pkey",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "billing_pilot_storage_effects_predecessor_id_fkey",
      columns: [t.predecessorId],
      foreignColumns: [billingPilotStorageEffects.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("billing_pilot_storage_effects_scope_unique").on(
      t.id,
      t.allocationId,
      t.generation,
      t.workspaceId,
      t.grantId,
      t.meter,
    ),
    parityForeignKey({
      name: "billing_pilot_storage_effects_source_effect_id_fkey",
      columns: [t.sourceEffectId],
      foreignColumns: [creativeMediaEffects.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "billing_pilot_storage_effects_state_check",
      paritySql.raw(
        "kind::text = 'hold'::text AND before_state IS NULL AND after_state::text = 'held'::text AND predecessor_id IS NULL AND source_effect_id IS NULL OR kind::text = 'capture'::text AND before_state IS NOT NULL AND before_state::text = 'held'::text AND after_state::text = 'used'::text AND predecessor_id IS NOT NULL AND source_effect_id IS NULL OR kind::text = 'release_held'::text AND before_state IS NOT NULL AND before_state::text = 'held'::text AND after_state::text = 'released'::text AND predecessor_id IS NOT NULL AND source_effect_id IS NOT NULL OR kind::text = 'release_used'::text AND before_state IS NOT NULL AND before_state::text = 'used'::text AND after_state::text = 'released'::text AND predecessor_id IS NOT NULL AND source_effect_id IS NOT NULL",
      ),
    ),
    parityCheck(
      "billing_pilot_storage_effects_units_check",
      paritySql.raw(
        "units >= 1 AND units <= '9000000000000000'::bigint AND previous_version >= 0 AND binding_hash::text ~ '^[0-9a-f]{64}$'::text",
      ),
    ),
  ],
);

/** Job allocation on the existing storage.bytes meter; it is not a media/upload row. */
export const billingPilotGeneratedOutputAllocations = pgTable(
  "billing_pilot_generated_output_allocations",
  {
    id: uuid("id").notNull(),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_pilot_generated_output_allocations_actor_fk",
      columns: [t.actorId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "billing_pilot_generated_output_allocations_bounds_check",
      paritySql.raw(
        "input_hash::text ~ '^[0-9a-f]{64}$'::text AND binding_hash::text ~ '^[0-9a-f]{64}$'::text AND ((operation::text = ANY (ARRAY['image'::character varying, 'persona_base'::character varying]::text[])) AND requested_bytes = 10485760 OR operation::text = 'video'::text AND requested_bytes = 52428800) AND (actual_bytes IS NULL OR actual_bytes >= 1 AND actual_bytes <= requested_bytes) AND (state::text = ANY (ARRAY['held'::character varying, 'used'::character varying, 'released'::character varying]::text[])) AND version >= 0 AND version <= '9000000000000000'::bigint",
      ),
    ),
    parityForeignKey({
      name: "billing_pilot_generated_output_allocations_grant_fk",
      columns: [t.grantId, t.workspaceId],
      foreignColumns: [billingPilotGrants.id, billingPilotGrants.workspaceId],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_pilot_generated_output_allocations_job_fk",
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [creativeJobs.workspaceId, creativeJobs.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("billing_pilot_generated_output_allocations_job_uq").on(
      t.workspaceId,
      t.grantId,
      t.jobId,
    ),
    parityPrimaryKey({
      name: "billing_pilot_generated_output_allocations_pkey",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "billing_pilot_generated_output_allocations_reservation_fk",
      columns: [t.reservationId, t.workspaceId, t.grantId],
      foreignColumns: [
        billingPilotReservations.id,
        billingPilotReservations.workspaceId,
        billingPilotReservations.grantId,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique(
      "billing_pilot_generated_output_allocations_reservation_uq",
    ).on(t.reservationId),
    parityUnique("billing_pilot_generated_output_allocations_scope_uq").on(
      t.id,
      t.reservationId,
      t.workspaceId,
      t.grantId,
      t.jobId,
    ),
    parityCheck(
      "billing_pilot_generated_output_allocations_terminal_state_check",
      paritySql.raw(
        "state::text = 'held'::text AND actual_bytes IS NULL OR state::text = 'used'::text AND actual_bytes >= 1 AND actual_bytes <= requested_bytes OR state::text = 'released'::text AND (actual_bytes IS NULL OR actual_bytes >= 1 AND actual_bytes <= requested_bytes)",
      ),
    ),
    parityForeignKey({
      name: "billing_pilot_generated_output_current_effect_fk",
      columns: [t.id, t.currentEffectId],
      foreignColumns: [
        billingPilotGeneratedOutputEffects.allocationId,
        billingPilotGeneratedOutputEffects.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
  ],
);

export const billingPilotGeneratedOutputEffects = pgTable(
  "billing_pilot_generated_output_effects",
  {
    id: uuid("id").notNull(),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_pilot_generated_output_delete_receipt_fk",
      columns: [t.workspaceId, t.jobId, t.deletionEffectId],
      foreignColumns: [
        creativeGenerationReceipts.workspaceId,
        creativeGenerationReceipts.jobId,
        creativeGenerationReceipts.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_pilot_generated_output_effects_actor_fk",
      columns: [t.actorId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_pilot_generated_output_effects_allocation_fk",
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
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("billing_pilot_generated_output_effects_allocation_id_uq").on(
      t.allocationId,
      t.id,
    ),
    parityForeignKey({
      name: "billing_pilot_generated_output_effects_audit_fk",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("billing_pilot_generated_output_effects_audit_uq").on(
      t.auditId,
    ),
    parityCheck(
      "billing_pilot_generated_output_effects_binding_check",
      paritySql.raw(
        "input_hash::text ~ '^[0-9a-f]{64}$'::text AND binding_hash::text ~ '^[0-9a-f]{64}$'::text AND result_hash::text ~ '^[0-9a-f]{64}$'::text AND ((operation::text = ANY (ARRAY['image'::character varying, 'persona_base'::character varying]::text[])) AND requested_bytes = 10485760 OR operation::text = 'video'::text AND requested_bytes = 52428800) AND (checksum_sha256 IS NULL OR checksum_sha256::text ~ '^[0-9a-f]{64}$'::text) AND (kind::text = ANY (ARRAY['hold'::character varying, 'capture'::character varying, 'release_held'::character varying, 'release_used'::character varying]::text[]))",
      ),
    ),
    parityCheck(
      "billing_pilot_generated_output_effects_job_fence_check",
      paritySql.raw(
        "kind::text = 'hold'::text AND job_fence = 0 AND previous_version = 0 OR kind::text <> 'hold'::text AND job_fence >= 1 AND job_fence <= '9000000000000000'::bigint AND previous_version >= 1",
      ),
    ),
    parityUnique("billing_pilot_generated_output_effects_kind_uq").on(
      t.allocationId,
      t.kind,
    ),
    parityPrimaryKey({
      name: "billing_pilot_generated_output_effects_pkey",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "billing_pilot_generated_output_effects_predecessor_fk",
      columns: [t.previousEffectId],
      foreignColumns: [billingPilotGeneratedOutputEffects.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "billing_pilot_generated_output_effects_transition_check",
      paritySql.raw(
        "kind::text = 'hold'::text AND before_state IS NULL AND after_state::text = 'held'::text AND actual_bytes IS NULL AND object_key IS NULL AND object_version IS NULL AND checksum_sha256 IS NULL AND output_effect_id IS NULL AND no_output_effect_id IS NULL AND deletion_effect_id IS NULL AND provider_request_id IS NULL AND previous_effect_id IS NULL AND previous_version = 0 AND terminal_receipt_id IS NULL AND terminal_receipt_hash IS NULL AND job_claim_token IS NULL OR kind::text = 'capture'::text AND before_state::text = 'held'::text AND after_state::text = 'used'::text AND actual_bytes >= 1 AND actual_bytes <= requested_bytes AND object_key IS NOT NULL AND object_key <> ''::text AND object_version IS NOT NULL AND object_version <> ''::text AND checksum_sha256::text ~ '^[0-9a-f]{64}$'::text AND output_effect_id IS NOT NULL AND no_output_effect_id IS NULL AND provider_request_id IS NOT NULL AND previous_version >= 1 AND terminal_receipt_id IS NOT NULL AND terminal_receipt_hash::text ~ '^[0-9a-f]{64}$'::text AND job_claim_token IS NOT NULL OR kind::text = 'release_held'::text AND before_state::text = 'held'::text AND after_state::text = 'released'::text AND actual_bytes IS NULL AND no_output_effect_id IS NOT NULL AND output_effect_id IS NULL AND previous_version >= 1 AND terminal_receipt_id IS NOT NULL AND terminal_receipt_hash::text ~ '^[0-9a-f]{64}$'::text AND job_claim_token IS NOT NULL OR kind::text = 'release_used'::text AND before_state::text = 'used'::text AND after_state::text = 'released'::text AND actual_bytes >= 1 AND actual_bytes <= requested_bytes AND object_key IS NOT NULL AND object_key <> ''::text AND object_version IS NOT NULL AND object_version <> ''::text AND checksum_sha256::text ~ '^[0-9a-f]{64}$'::text AND deletion_effect_id IS NOT NULL AND output_effect_id IS NOT NULL AND no_output_effect_id IS NULL AND previous_version >= 2 AND terminal_receipt_id IS NOT NULL AND terminal_receipt_hash::text ~ '^[0-9a-f]{64}$'::text AND job_claim_token IS NOT NULL",
      ),
    ),
    parityForeignKey({
      name: "billing_pilot_generated_output_no_output_receipt_fk",
      columns: [t.workspaceId, t.jobId, t.noOutputEffectId],
      foreignColumns: [
        creativeGenerationReceipts.workspaceId,
        creativeGenerationReceipts.jobId,
        creativeGenerationReceipts.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_pilot_generated_output_source_receipt_fk",
      columns: [t.workspaceId, t.jobId, t.outputEffectId],
      foreignColumns: [
        creativeGenerationReceipts.workspaceId,
        creativeGenerationReceipts.jobId,
        creativeGenerationReceipts.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_pilot_generated_output_terminal_receipt_fk",
      columns: [t.workspaceId, t.jobId, t.terminalReceiptId],
      foreignColumns: [
        creativeGenerationReceipts.workspaceId,
        creativeGenerationReceipts.jobId,
        creativeGenerationReceipts.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
  ],
);

// The job link is initially deferred by the registered SQL. Drizzle models
// the key and actions, while native parity records its SQL-only timing.
export const billingPilotCreativeOperations = pgTable(
  "billing_pilot_creative_operations",
  {
    id: uuid("id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    jobId: uuid("job_id").notNull(),
    quoteId: uuid("quote_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    grantId: uuid("grant_id").notNull(),
    reservationId: uuid("reservation_id").notNull(),
    protocol: text("protocol").notNull(),
    action: text("action").notNull(),
    units: bigint("units", { mode: "bigint" }).notNull(),
    inputHash: varchar("input_hash", { length: 64 }).notNull(),
    capabilityVersion: text("capability_version").notNull(),
    policyVersion: varchar("policy_version", { length: 80 }).notNull(),
    policyHash: varchar("policy_hash", { length: 64 }).notNull(),
    intentHash: varchar("intent_hash", { length: 64 }).notNull(),
    auditId: uuid("audit_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
    creationTransactionId: bigint("creation_transaction_id", { mode: "bigint" })
      .default(sql`txid_current()`)
      .notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "billing_pilot_creative_operations_action_check",
      paritySql.raw(
        "(action = ANY (ARRAY['creative.static'::text, 'creative.video'::text]))",
      ),
    ),
    parityCheck(
      "billing_pilot_creative_operations_capability_version_check",
      paritySql.raw("(length(capability_version) > 0)"),
    ),
    parityCheck(
      "billing_pilot_creative_operations_input_hash_check",
      paritySql.raw("((input_hash)::text ~ '^[a-f0-9]{64}$'::text)"),
    ),
    parityCheck(
      "billing_pilot_creative_operations_intent_hash_check",
      paritySql.raw("((intent_hash)::text ~ '^[a-f0-9]{64}$'::text)"),
    ),
    parityCheck(
      "billing_pilot_creative_operations_policy_hash_check",
      paritySql.raw("((policy_hash)::text ~ '^[a-f0-9]{64}$'::text)"),
    ),
    parityCheck(
      "billing_pilot_creative_operations_policy_version_check",
      paritySql.raw("((policy_version)::text = 'mvp-free-pilot-v1'::text)"),
    ),
    parityCheck(
      "billing_pilot_creative_operations_protocol_check",
      paritySql.raw("(protocol = 'pilot_creative_v1'::text)"),
    ),
    parityCheck(
      "billing_pilot_creative_operations_units_check",
      paritySql.raw("(units = 1)"),
    ),
    parityUnique("billing_pilot_creative_operations_reservation_id_key").on(
      t.reservationId,
    ),
    parityUnique("billing_pilot_creative_operations_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityUnique(
      "billing_pilot_creative_operations_workspace_id_job_id_id_key",
    ).on(t.workspaceId, t.jobId, t.id),
    parityUnique(
      "billing_pilot_creative_operations_workspace_id_job_id_key",
    ).on(t.workspaceId, t.jobId),
    parityUnique(
      "billing_pilot_creative_operations_workspace_id_quote_id_key",
    ).on(t.workspaceId, t.quoteId),
    parityPrimaryKey({
      name: "billing_pilot_creative_operations_pkey",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "billing_pilot_creative_operations_actor_id_fkey",
      columns: [t.actorId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_pilot_creative_operations_audit_id_fkey",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_pilot_creative_operations_workspace_id_job_id_fkey",
      columns: [t.workspaceId, t.jobId],
      foreignColumns: [creativeJobs.workspaceId, creativeJobs.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_pilot_creative_operations_workspace_id_quote_id_fkey",
      columns: [t.workspaceId, t.quoteId],
      foreignColumns: [creativeQuotes.workspaceId, creativeQuotes.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_pilot_creative_operat_grant_id_workspace_id_policy_fkey",
      columns: [t.grantId, t.workspaceId, t.policyVersion, t.policyHash],
      foreignColumns: [
        billingPilotGrants.id,
        billingPilotGrants.workspaceId,
        billingPilotGrants.policyVersion,
        billingPilotGrants.policyHash,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_pilot_creative_operat_reservation_id_workspace_id__fkey",
      columns: [t.reservationId, t.workspaceId, t.grantId],
      foreignColumns: [
        billingPilotReservations.id,
        billingPilotReservations.workspaceId,
        billingPilotReservations.grantId,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
  ],
);
