import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { identityWorkspaces } from "@/modules/identity/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";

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
    unique("billing_pilot_grants_workspace_unique").on(t.workspaceId),
    unique("billing_pilot_grants_id_workspace_unique").on(t.id, t.workspaceId),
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
    used: bigint("used", { mode: "bigint" }).notNull().default(sql`0`),
    held: bigint("held", { mode: "bigint" }).notNull().default(sql`0`),
    version: bigint("version", { mode: "bigint" }).notNull().default(sql`1`),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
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
    check(
      "billing_pilot_usage_meter_check",
      sql`${t.meter} IN ('creative.static', 'creative.video', 'intelligence.research', 'intelligence.competitors', 'planning.relay', 'storage.bytes', 'publishing.connections', 'publishing.posts', 'planning.campaigns', 'advertising.campaigns')`,
    ),
    check(
      "billing_pilot_usage_kind_check",
      sql`${t.meterKind} IN ('lifetime', 'capacity')`,
    ),
    check(
      "billing_pilot_usage_bounds_check",
      sql`${t.meterLimit} >= 0 AND ${t.used} >= 0 AND ${t.held} >= 0 AND ${t.used} + ${t.held} <= ${t.meterLimit} AND ${t.version} >= 1`,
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
