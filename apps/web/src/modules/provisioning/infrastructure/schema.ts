import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  timestamp,
  unique,
  uniqueIndex,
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
    id: uuid("id").defaultRandom().primaryKey(),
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
  (t) => [
    unique("provisioning_offers_supplier_external_uq").on(
      t.supplierId,
      t.externalOfferId,
    ),
    check("provisioning_offers_price_nonnegative", sql`${t.priceMinor} >= 0`),
    check("provisioning_offers_available_count", sql`${t.availableCount} >= 0`),
    check("provisioning_offers_currency", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      "provisioning_offers_validity",
      sql`${t.validUntil} > ${t.verifiedAt}`,
    ),
    check(
      "provisioning_offers_availability_mode",
      sql`${t.availabilityMode} in ('local', 'indicative')`,
    ),
    index("provisioning_offers_catalog_idx").on(
      t.platform,
      t.active,
      t.validUntil,
    ),
  ],
);

export const provisioningOrders = pgTable(
  "provisioning_orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    creatorActorId: varchar("creator_actor_id", { length: 128 }).notNull(),
    offerId: uuid("offer_id")
      .notNull()
      .references(() => provisioningOffers.id, { onDelete: "restrict" }),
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
  (t) => [
    unique("provisioning_orders_workspace_id_uq").on(t.workspaceId, t.id),
    check("provisioning_orders_quote_price", sql`${t.quotePriceMinor} >= 0`),
    check("provisioning_orders_quote_version", sql`${t.offerVersion} > 0`),
    check("provisioning_orders_version", sql`${t.version} > 0`),
    index("provisioning_orders_workspace_created_idx").on(
      t.workspaceId,
      t.createdAt.desc(),
    ),
  ],
);

export const provisioningUnits = pgTable(
  "provisioning_units",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    supplierId: varchar("supplier_id", { length: 64 }).notNull(),
    externalUnitId: varchar("external_unit_id", { length: 160 }).notNull(),
    offerId: uuid("offer_id")
      .notNull()
      .references(() => provisioningOffers.id, { onDelete: "restrict" }),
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
  (t) => [
    unique("provisioning_units_supplier_external_uq").on(
      t.supplierId,
      t.externalUnitId,
    ),
    unique("provisioning_units_origin_identity_uq").on(
      t.id,
      t.originWorkspaceId,
      t.originOrderId,
    ),
    check(
      "provisioning_units_state",
      sql`${t.state} in ('available', 'reserved', 'delivered', 'quarantined', 'retired')`,
    ),
    foreignKey({
      columns: [t.originOrderId, t.originWorkspaceId],
      foreignColumns: [provisioningOrders.id, provisioningOrders.workspaceId],
    }),
    index("provisioning_units_available_idx").on(t.platform, t.state),
  ],
);

export const provisioningReservations = pgTable(
  "provisioning_reservations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    orderId: uuid("order_id").notNull(),
    unitId: uuid("unit_id")
      .notNull()
      .references(() => provisioningUnits.id, { onDelete: "restrict" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releaseEvidenceRef: varchar("release_evidence_ref", { length: 256 }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.orderId, t.workspaceId],
      foreignColumns: [provisioningOrders.id, provisioningOrders.workspaceId],
    }),
    uniqueIndex("provisioning_reservations_active_unit_uq")
      .on(t.unitId)
      .where(sql`${t.releasedAt} is null`),
    uniqueIndex("provisioning_reservations_active_order_uq")
      .on(t.orderId)
      .where(sql`${t.releasedAt} is null`),
    index("provisioning_reservations_expiry_idx")
      .on(t.expiresAt)
      .where(sql`${t.releasedAt} is null`),
  ],
);

export const provisioningOperations = pgTable(
  "provisioning_operations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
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
  (t) => [
    foreignKey({
      columns: [t.orderId, t.workspaceId],
      foreignColumns: [provisioningOrders.id, provisioningOrders.workspaceId],
    }),
    unique("provisioning_operations_semantic_uq").on(
      t.orderId,
      t.kind,
      t.generation,
    ),
    unique("provisioning_operations_operation_id_uq").on(t.operationId),
    check(
      "provisioning_operations_kind",
      sql`${t.kind} in ('checkout', 'submit', 'cancel', 'refund', 'lookup', 'handoff')`,
    ),
    check(
      "provisioning_operations_status",
      sql`${t.dispatchStatus} in ('queued', 'dispatching', 'unknown', 'confirmed', 'failed')`,
    ),
    check("provisioning_operations_attempts", sql`${t.attempts} >= 0`),
    index("provisioning_operations_recovery_idx").on(
      t.dispatchStatus,
      t.nextAttemptAt,
    ),
  ],
);

export const provisioningEvents = pgTable(
  "provisioning_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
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
  (t) => [
    unique("provisioning_events_provider_event_uq").on(
      t.providerNamespace,
      t.eventId,
    ),
    check(
      "provisioning_events_status",
      sql`${t.processingStatus} in ('pending', 'processing', 'processed', 'awaiting_prerequisite', 'quarantined')`,
    ),
    index("provisioning_events_replay_idx").on(
      t.processingStatus,
      t.receivedAt,
    ),
  ],
);

export const provisioningAssignments = pgTable(
  "provisioning_assignments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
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
  (t) => [
    foreignKey({
      columns: [t.orderId, t.workspaceId],
      foreignColumns: [provisioningOrders.id, provisioningOrders.workspaceId],
    }),
    foreignKey({
      columns: [t.unitId, t.workspaceId, t.orderId],
      foreignColumns: [
        provisioningUnits.id,
        provisioningUnits.originWorkspaceId,
        provisioningUnits.originOrderId,
      ],
    }),
    uniqueIndex("provisioning_assignments_active_unit_uq")
      .on(t.unitId)
      .where(sql`${t.releasedAt} is null`),
    uniqueIndex("provisioning_assignments_active_order_uq")
      .on(t.orderId)
      .where(sql`${t.releasedAt} is null`),
    check("provisioning_assignments_version", sql`${t.version} > 0`),
  ],
);

export const provisioningRequests = pgTable(
  "provisioning_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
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
  (t) => [
    unique("provisioning_requests_dedupe_uq").on(
      t.workspaceId,
      t.actorId,
      t.action,
      t.clientKey,
    ),
    check(
      "provisioning_requests_status",
      sql`${t.status} in ('started', 'completed', 'failed')`,
    ),
    index("provisioning_requests_resource_idx").on(t.workspaceId, t.resourceId),
  ],
);

export const provisioningOutbox = pgTable(
  "provisioning_outbox",
  {
    id: uuid("id").defaultRandom().primaryKey(),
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
  (t) => [
    unique("provisioning_outbox_event_id_uq").on(t.eventId),
    unique("provisioning_outbox_idempotency_uq").on(t.idempotencyKey),
    check(
      "provisioning_outbox_status",
      sql`${t.status} in ('pending', 'leased', 'delivered', 'dead_letter')`,
    ),
    index("provisioning_outbox_pending_idx").on(
      t.status,
      t.nextAttemptAt,
      t.createdAt,
    ),
  ],
);
