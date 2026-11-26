import { sql as paritySql } from "drizzle-orm";
import {
  boolean,
  integer,
  jsonb,
  type PgTableExtraConfigValue as ParityExtraConfig,
  check as parityCheck,
  foreignKey as parityForeignKey,
  index as parityIndex,
  primaryKey as parityPrimaryKey,
  unique as parityUnique,
  uniqueIndex as parityUniqueIndex,
  pgEnum,
  pgTable,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export const fulfillmentState = pgEnum("provisioning_fulfillment_state", [
  "pending",
  "submitted",
  "accepted",
  "fulfilled",
  "cancelled",
  "rejected",
  "expired",
]);
export const paymentState = pgEnum("provisioning_payment_state", [
  "pending",
  "confirmed",
  "failed",
  "refund_pending",
  "refunded",
]);
export const recoveryState = pgEnum("provisioning_recovery_state", [
  "clear",
  "confirmation_pending",
  "reconciliation_required",
]);
export const platform = pgEnum("provisioning_platform", [
  "tiktok",
  "instagram",
]);

export const provisioningOffers = pgTable(
  "provisioning_offers",
  {
    id: uuid("id").defaultRandom().notNull(),
    supplierId: varchar("supplier_id", { length: 64 }).notNull(),
    externalOfferId: varchar("external_offer_id", { length: 160 }).notNull(),
    platform: platform("platform").notNull(),
    version: integer("version").notNull().default(1),
    attributes: jsonb("attributes")
      .$type<Record<string, string | number | boolean>>()
      .notNull()
      .default({}),
    priceMinor: integer("price_minor").notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    availableCount: integer("available_count").notNull().default(0),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
    validUntil: timestamp("valid_until", { withTimezone: true }).notNull(),
    active: boolean("active").notNull().default(true),
    sourceEvidenceRef: varchar("source_evidence_ref", {
      length: 256,
    }).notNull(),
    availabilityMode: varchar("availability_mode", { length: 16 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "provisioning_offers_availability_mode_check",
      paritySql.raw(
        "availability_mode::text = ANY (ARRAY['local'::character varying, 'indicative'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "provisioning_offers_available_count_check",
      paritySql.raw("available_count >= 0"),
    ),
    parityCheck(
      "provisioning_offers_check",
      paritySql.raw("valid_until > verified_at"),
    ),
    parityCheck(
      "provisioning_offers_currency_check",
      paritySql.raw("currency::text ~ '^[A-Z]{3}$'::text"),
    ),
    parityPrimaryKey({ name: "provisioning_offers_pkey", columns: [t.id] }),
    parityCheck(
      "provisioning_offers_price_minor_check",
      paritySql.raw("price_minor >= 0"),
    ),
    parityUnique("provisioning_offers_supplier_external_uq").on(
      t.supplierId,
      t.externalOfferId,
    ),
    parityCheck(
      "provisioning_offers_version_check",
      paritySql.raw("version > 0"),
    ),
    parityIndex("provisioning_offers_catalog_idx").using(
      "btree",
      paritySql.raw("platform"),
      paritySql.raw("active"),
      paritySql.raw("valid_until"),
    ),
  ],
);

export const provisioningOrders = pgTable(
  "provisioning_orders",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    creatorActorId: varchar("creator_actor_id", { length: 128 }).notNull(),
    offerId: uuid("offer_id").notNull(),
    offerVersion: integer("offer_version").notNull(),
    quotePriceMinor: integer("quote_price_minor").notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    quoteSnapshot: jsonb("quote_snapshot")
      .$type<Record<string, unknown>>()
      .notNull(),
    billingAuthorizationRef: varchar("billing_authorization_ref", {
      length: 256,
    }),
    billingAuthorizationExpiresAt: timestamp(
      "billing_authorization_expires_at",
      {
        withTimezone: true,
      },
    ),
    fulfillment: fulfillmentState("fulfillment_state")
      .notNull()
      .default("pending"),
    payment: paymentState("payment_state").notNull().default("pending"),
    recovery: recoveryState("recovery_state").notNull().default("clear"),
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "provisioning_orders_currency_check",
      paritySql.raw("currency::text ~ '^[A-Z]{3}$'::text"),
    ),
    parityForeignKey({
      name: "provisioning_orders_offer_id_fkey",
      columns: [t.offerId],
      foreignColumns: [provisioningOffers.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "provisioning_orders_offer_version_check",
      paritySql.raw("offer_version > 0"),
    ),
    parityPrimaryKey({ name: "provisioning_orders_pkey", columns: [t.id] }),
    parityCheck(
      "provisioning_orders_quote_price_minor_check",
      paritySql.raw("quote_price_minor >= 0"),
    ),
    parityCheck(
      "provisioning_orders_version_check",
      paritySql.raw("version > 0"),
    ),
    parityUnique("provisioning_orders_workspace_id_uq").on(t.workspaceId, t.id),
    parityIndex("provisioning_orders_workspace_created_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("created_at DESC"),
    ),
  ],
);

export const provisioningUnits = pgTable(
  "provisioning_units",
  {
    id: uuid("id").defaultRandom().notNull(),
    supplierId: varchar("supplier_id", { length: 64 }).notNull(),
    externalUnitId: varchar("external_unit_id", { length: 160 }).notNull(),
    offerId: uuid("offer_id").notNull(),
    platform: platform("platform").notNull(),
    state: varchar("state", { length: 16 }).notNull().default("available"),
    sourceEvidenceRef: varchar("source_evidence_ref", {
      length: 256,
    }).notNull(),
    secretRef: varchar("secret_ref", { length: 256 }),
    originWorkspaceId: uuid("origin_workspace_id"),
    originOrderId: uuid("origin_order_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "provisioning_units_offer_id_fkey",
      columns: [t.offerId],
      foreignColumns: [provisioningOffers.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("provisioning_units_origin_identity_uq").on(
      t.id,
      t.originWorkspaceId,
      t.originOrderId,
    ),
    parityForeignKey({
      name: "provisioning_units_origin_order_fk",
      columns: [t.originOrderId, t.originWorkspaceId],
      foreignColumns: [provisioningOrders.id, provisioningOrders.workspaceId],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityPrimaryKey({ name: "provisioning_units_pkey", columns: [t.id] }),
    parityCheck(
      "provisioning_units_state_check",
      paritySql.raw(
        "state::text = ANY (ARRAY['available'::character varying, 'reserved'::character varying, 'delivered'::character varying, 'quarantined'::character varying, 'retired'::character varying]::text[])",
      ),
    ),
    parityUnique("provisioning_units_supplier_external_uq").on(
      t.supplierId,
      t.externalUnitId,
    ),
    parityIndex("provisioning_units_available_idx").using(
      "btree",
      paritySql.raw("platform"),
      paritySql.raw("state"),
    ),
  ],
);

export const provisioningReservations = pgTable(
  "provisioning_reservations",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    orderId: uuid("order_id").notNull(),
    unitId: uuid("unit_id").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releaseEvidenceRef: varchar("release_evidence_ref", { length: 256 }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "provisioning_reservations_order_workspace_fk",
      columns: [t.orderId, t.workspaceId],
      foreignColumns: [provisioningOrders.id, provisioningOrders.workspaceId],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "provisioning_reservations_pkey",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "provisioning_reservations_unit_id_fkey",
      columns: [t.unitId],
      foreignColumns: [provisioningUnits.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUniqueIndex("provisioning_reservations_active_order_uq")
      .using("btree", paritySql.raw("order_id"))
      .where(paritySql.raw("released_at IS NULL")),
    parityUniqueIndex("provisioning_reservations_active_unit_uq")
      .using("btree", paritySql.raw("unit_id"))
      .where(paritySql.raw("released_at IS NULL")),
    parityIndex("provisioning_reservations_expiry_idx")
      .using("btree", paritySql.raw("expires_at"))
      .where(paritySql.raw("released_at IS NULL")),
  ],
);

export const provisioningOperations = pgTable(
  "provisioning_operations",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    orderId: uuid("order_id").notNull(),
    kind: varchar("kind", { length: 16 }).notNull(),
    operationId: uuid("operation_id").notNull().defaultRandom(),
    generation: integer("generation").notNull().default(1),
    providerNamespace: varchar("provider_namespace", { length: 64 }).notNull(),
    externalReference: varchar("external_reference", { length: 256 }),
    requestHash: varchar("request_hash", { length: 128 }).notNull(),
    dispatchStatus: varchar("dispatch_status", { length: 16 })
      .notNull()
      .default("queued"),
    leaseOwner: varchar("lease_owner", { length: 128 }),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    fenceVersion: integer("fence_version").notNull().default(1),
    evidenceRef: varchar("evidence_ref", { length: 256 }),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "provisioning_operations_attempts_check",
      paritySql.raw("attempts >= 0"),
    ),
    parityCheck(
      "provisioning_operations_dispatch_status_check",
      paritySql.raw(
        "dispatch_status::text = ANY (ARRAY['queued'::character varying, 'dispatching'::character varying, 'unknown'::character varying, 'confirmed'::character varying, 'failed'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "provisioning_operations_fence_version_check",
      paritySql.raw("fence_version > 0"),
    ),
    parityCheck(
      "provisioning_operations_generation_check",
      paritySql.raw("generation > 0"),
    ),
    parityCheck(
      "provisioning_operations_kind_check",
      paritySql.raw(
        "kind::text = ANY (ARRAY['checkout'::character varying, 'submit'::character varying, 'cancel'::character varying, 'refund'::character varying, 'lookup'::character varying, 'handoff'::character varying]::text[])",
      ),
    ),
    parityUnique("provisioning_operations_operation_id_uq").on(t.operationId),
    parityForeignKey({
      name: "provisioning_operations_order_workspace_fk",
      columns: [t.orderId, t.workspaceId],
      foreignColumns: [provisioningOrders.id, provisioningOrders.workspaceId],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityPrimaryKey({ name: "provisioning_operations_pkey", columns: [t.id] }),
    parityUnique("provisioning_operations_semantic_uq").on(
      t.orderId,
      t.kind,
      t.generation,
    ),
    parityIndex("provisioning_operations_recovery_idx").using(
      "btree",
      paritySql.raw("dispatch_status"),
      paritySql.raw("next_attempt_at"),
    ),
  ],
);

export const provisioningEvents = pgTable(
  "provisioning_events",
  {
    id: uuid("id").defaultRandom().notNull(),
    providerNamespace: varchar("provider_namespace", { length: 64 }).notNull(),
    eventId: varchar("event_id", { length: 256 }).notNull(),
    payloadDigest: varchar("payload_digest", { length: 128 }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    sanitizedPayload: jsonb("sanitized_payload")
      .$type<Record<string, unknown>>()
      .notNull(),
    evidenceRef: varchar("evidence_ref", { length: 256 }),
    authenticationMetadata: jsonb("authentication_metadata")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    operationId: uuid("operation_id"),
    sourceVersion: varchar("source_version", { length: 128 }),
    processingStatus: varchar("processing_status", { length: 24 })
      .notNull()
      .default("pending"),
    processingReason: varchar("processing_reason", { length: 256 }),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({ name: "provisioning_events_pkey", columns: [t.id] }),
    parityCheck(
      "provisioning_events_processing_status_check",
      paritySql.raw(
        "processing_status::text = ANY (ARRAY['pending'::character varying, 'processing'::character varying, 'processed'::character varying, 'awaiting_prerequisite'::character varying, 'quarantined'::character varying]::text[])",
      ),
    ),
    parityUnique("provisioning_events_provider_event_uq").on(
      t.providerNamespace,
      t.eventId,
    ),
    parityIndex("provisioning_events_replay_idx").using(
      "btree",
      paritySql.raw("processing_status"),
      paritySql.raw("received_at"),
    ),
  ],
);

export const provisioningAssignments = pgTable(
  "provisioning_assignments",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    orderId: uuid("order_id").notNull(),
    unitId: uuid("unit_id").notNull(),
    activatedByActorId: varchar("activated_by_actor_id", {
      length: 128,
    }).notNull(),
    activatedAt: timestamp("activated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releasedByActorId: varchar("released_by_actor_id", { length: 128 }),
    releaseReason: varchar("release_reason", { length: 256 }),
    version: integer("version").notNull().default(1),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "provisioning_assignments_order_workspace_fk",
      columns: [t.orderId, t.workspaceId],
      foreignColumns: [provisioningOrders.id, provisioningOrders.workspaceId],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "provisioning_assignments_pkey",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "provisioning_assignments_unit_origin_fk",
      columns: [t.unitId, t.workspaceId, t.orderId],
      foreignColumns: [
        provisioningUnits.id,
        provisioningUnits.originWorkspaceId,
        provisioningUnits.originOrderId,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "provisioning_assignments_version_check",
      paritySql.raw("version > 0"),
    ),
    parityUniqueIndex("provisioning_assignments_active_order_uq")
      .using("btree", paritySql.raw("order_id"))
      .where(paritySql.raw("released_at IS NULL")),
    parityUniqueIndex("provisioning_assignments_active_unit_uq")
      .using("btree", paritySql.raw("unit_id"))
      .where(paritySql.raw("released_at IS NULL")),
  ],
);

export const provisioningRequests = pgTable(
  "provisioning_requests",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    actorId: varchar("actor_id", { length: 128 }).notNull(),
    action: varchar("action", { length: 32 }).notNull(),
    clientKey: varchar("client_key", { length: 128 }).notNull(),
    inputHash: varchar("input_hash", { length: 128 }).notNull(),
    resourceId: uuid("resource_id"),
    result: jsonb("result").$type<Record<string, unknown>>(),
    status: varchar("status", { length: 16 }).notNull().default("started"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityUnique("provisioning_requests_dedupe_uq").on(
      t.workspaceId,
      t.actorId,
      t.action,
      t.clientKey,
    ),
    parityPrimaryKey({ name: "provisioning_requests_pkey", columns: [t.id] }),
    parityCheck(
      "provisioning_requests_status_check",
      paritySql.raw(
        "status::text = ANY (ARRAY['started'::character varying, 'completed'::character varying, 'failed'::character varying]::text[])",
      ),
    ),
    parityIndex("provisioning_requests_resource_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("resource_id"),
    ),
  ],
);

export const provisioningOutbox = pgTable(
  "provisioning_outbox",
  {
    id: uuid("id").defaultRandom().notNull(),
    eventId: uuid("event_id").notNull().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    orderId: uuid("order_id"),
    topic: varchar("topic", { length: 96 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 192 }).notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: varchar("status", { length: 16 }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    leaseOwner: varchar("lease_owner", { length: 128 }),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "provisioning_outbox_attempts_check",
      paritySql.raw("attempts >= 0"),
    ),
    parityUnique("provisioning_outbox_event_id_uq").on(t.eventId),
    parityUnique("provisioning_outbox_idempotency_uq").on(t.idempotencyKey),
    parityPrimaryKey({ name: "provisioning_outbox_pkey", columns: [t.id] }),
    parityCheck(
      "provisioning_outbox_status_check",
      paritySql.raw(
        "status::text = ANY (ARRAY['pending'::character varying, 'leased'::character varying, 'delivered'::character varying, 'dead_letter'::character varying]::text[])",
      ),
    ),
    parityIndex("provisioning_outbox_pending_idx").using(
      "btree",
      paritySql.raw("status"),
      paritySql.raw("next_attempt_at"),
      paritySql.raw("created_at"),
    ),
  ],
);
