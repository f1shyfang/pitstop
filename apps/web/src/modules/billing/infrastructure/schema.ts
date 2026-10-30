import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).defaultNow().notNull();

export const billingAccounts = pgTable("billing_accounts", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerActorId: text("owner_actor_id").notNull(),
  state: varchar("state", { length: 24 }).notNull().default("active"),
  financialHold: boolean("financial_hold").notNull().default(false),
  version: integer("version").notNull().default(1),
  createdAt: createdAt(),
});

export const billingWorkspaceLinks = pgTable(
  "billing_workspace_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => billingAccounts.id),
    workspaceId: text("workspace_id").notNull(),
    ownershipVersion: text("ownership_version").notNull(),
    state: varchar("state", { length: 24 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("billing_workspace_active_unique")
      .on(t.workspaceId)
      .where(sql`${t.state} = 'active'`),
    uniqueIndex("billing_link_scope_unique").on(
      t.accountId,
      t.workspaceId,
      t.id,
    ),
  ],
);

export const billingCatalogVersions = pgTable("billing_catalog_versions", {
  id: uuid("id").defaultRandom().primaryKey(),
  version: varchar("version", { length: 80 }).notNull().unique(),
  snapshot: jsonb("snapshot").notNull(),
  sourceHash: varchar("source_hash", { length: 128 }).notNull(),
  approvedBy: text("approved_by"),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  enabledAt: timestamp("enabled_at", { withTimezone: true }),
  createdAt: createdAt(),
});

export const billingSubscriptions = pgTable(
  "billing_subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => billingAccounts.id),
    provider: varchar("provider", { length: 32 }).notNull(),
    providerCustomerId: text("provider_customer_id"),
    providerSubscriptionId: text("provider_subscription_id"),
    status: varchar("status", { length: 32 }).notNull(),
    catalogVersion: varchar("catalog_version", { length: 80 }).notNull(),
    planKey: varchar("plan_key", { length: 80 }).notNull().default(""),
    paidPeriodStart: timestamp("paid_period_start", { withTimezone: true }),
    paidPeriodEnd: timestamp("paid_period_end", { withTimezone: true }),
    cancelAtEnd: boolean("cancel_at_end").notNull().default(false),
    providerRevision: text("provider_revision"),
    updatedAt: createdAt(),
  },
  (t) => [
    uniqueIndex("billing_subscription_provider_id_unique")
      .on(t.provider, t.providerSubscriptionId)
      .where(sql`${t.providerSubscriptionId} is not null`),
    uniqueIndex("billing_subscription_one_live_account")
      .on(t.accountId)
      .where(
        sql`${t.status} in ('pending','active','past_due','cancel_at_end','unknown')`,
      ),
  ],
);

export const billingSubscriptionGrantSchedules = pgTable(
  "billing_subscription_grant_schedules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => billingSubscriptions.id),
    accountId: uuid("account_id")
      .notNull()
      .references(() => billingAccounts.id),
    providerInvoiceId: text("provider_invoice_id").notNull(),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
    grantStart: timestamp("grant_start", { withTimezone: true }).notNull(),
    units: bigint("units", { mode: "bigint" }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    sourceHash: varchar("source_hash", { length: 128 }).notNull(),
    state: varchar("state", { length: 16 }).notNull().default("pending"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("billing_subscription_grant_schedule_unique").on(
      t.subscriptionId,
      t.grantStart,
    ),
    index("billing_subscription_grants_due_idx")
      .on(t.grantStart)
      .where(sql`${t.state} = 'pending'`),
    check(
      "billing_subscription_grant_schedule_bounds",
      sql`${t.units} > 0 and ${t.periodStart} < ${t.periodEnd} and ${t.grantStart} >= ${t.periodStart} and ${t.grantStart} < ${t.periodEnd}`,
    ),
  ],
);

export const billingProviderReconciliationLeases = pgTable(
  "billing_provider_reconciliation_leases",
  {
    provider: varchar("provider", { length: 24 }).notNull(),
    resourceId: text("resource_id").notNull(),
    leaseToken: uuid("lease_token").notNull(),
    leaseUntil: timestamp("lease_until", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.resourceId] })],
);

export const billingCheckoutIntents = pgTable(
  "billing_checkout_intents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => billingAccounts.id),
    workspaceId: text("workspace_id").notNull(),
    actorId: text("actor_id").notNull(),
    targetKey: varchar("target_key", { length: 80 }).notNull(),
    catalogVersion: varchar("catalog_version", { length: 80 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull(),
    state: varchar("state", { length: 24 }).notNull(),
    providerSessionId: text("provider_session_id"),
    checkoutUrl: text("checkout_url"),
    createdAt: createdAt(),
    updatedAt: createdAt(),
  },
  (t) => [
    uniqueIndex("billing_checkout_intent_key_unique").on(
      t.accountId,
      t.idempotencyKey,
    ),
    uniqueIndex("billing_checkout_unresolved_account_unique")
      .on(t.accountId)
      .where(sql`${t.state} in ('pending','creating','open','unknown')`),
  ],
);

export const billingCreditLots = pgTable(
  "billing_credit_lots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => billingAccounts.id),
    originKind: varchar("origin_kind", { length: 32 }).notNull(),
    originKey: text("origin_key").notNull(),
    grantPeriod: text("grant_period").notNull(),
    units: bigint("units", { mode: "bigint" }).notNull(),
    available: bigint("available", { mode: "bigint" }).notNull(),
    reserved: bigint("reserved", { mode: "bigint" }).notNull().default(sql`0`),
    captured: bigint("captured", { mode: "bigint" }).notNull().default(sql`0`),
    expired: bigint("expired", { mode: "bigint" }).notNull().default(sql`0`),
    revoked: bigint("revoked", { mode: "bigint" }).notNull().default(sql`0`),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("billing_lot_economic_source_unique").on(
      t.accountId,
      t.originKind,
      t.originKey,
      t.grantPeriod,
    ),
    uniqueIndex("billing_lot_account_id_unique").on(t.accountId, t.id),
    check(
      "billing_lot_nonnegative_check",
      sql`${t.units} >= 0 and ${t.available} >= 0 and ${t.reserved} >= 0 and ${t.captured} >= 0 and ${t.expired} >= 0 and ${t.revoked} >= 0`,
    ),
    check(
      "billing_lot_conservation_check",
      sql`${t.available} + ${t.reserved} + ${t.captured} + ${t.expired} + ${t.revoked} = ${t.units}`,
    ),
  ],
);

export const billingOperations = pgTable(
  "billing_operations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => billingAccounts.id),
    workspaceId: text("workspace_id").notNull(),
    actorId: text("actor_id").notNull(),
    action: varchar("action", { length: 64 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull(),
    payloadHash: varchar("payload_hash", { length: 128 }).notNull(),
    state: varchar("state", { length: 32 }).notNull(),
    quoteId: uuid("quote_id"),
    units: bigint("units", { mode: "bigint" }).notNull().default(sql`0`),
    evidenceVersion: integer("evidence_version").notNull().default(0),
    reconciliationReason: text("reconciliation_reason"),
    createdAt: createdAt(),
    updatedAt: createdAt(),
  },
  (t) => [
    uniqueIndex("billing_operation_idempotency_unique").on(
      t.accountId,
      t.action,
      t.idempotencyKey,
    ),
    uniqueIndex("billing_operation_scope_unique").on(
      t.accountId,
      t.workspaceId,
      t.id,
    ),
  ],
);

export const billingAllocations = pgTable(
  "billing_allocations",
  {
    operationId: uuid("operation_id")
      .notNull()
      .references(() => billingOperations.id),
    lotId: uuid("lot_id")
      .notNull()
      .references(() => billingCreditLots.id),
    accountId: uuid("account_id")
      .notNull()
      .references(() => billingAccounts.id),
    workspaceId: text("workspace_id").notNull(),
    units: bigint("units", { mode: "bigint" }).notNull(),
    state: varchar("state", { length: 24 }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.operationId, t.lotId] }),
    index("billing_alloc_account_idx").on(t.accountId),
    foreignKey({
      name: "billing_allocation_scoped_operation_fk",
      columns: [t.accountId, t.workspaceId, t.operationId],
      foreignColumns: [
        billingOperations.accountId,
        billingOperations.workspaceId,
        billingOperations.id,
      ],
    }),
    foreignKey({
      name: "billing_allocation_account_lot_fk",
      columns: [t.accountId, t.lotId],
      foreignColumns: [billingCreditLots.accountId, billingCreditLots.id],
    }),
  ],
);

export const billingLedger = pgTable(
  "billing_ledger",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => billingAccounts.id),
    workspaceId: text("workspace_id"),
    operationId: uuid("operation_id").references(() => billingOperations.id),
    lotId: uuid("lot_id").references(() => billingCreditLots.id),
    eventKind: varchar("event_kind", { length: 40 }).notNull(),
    sourceKey: text("source_key").notNull(),
    units: bigint("units", { mode: "bigint" }).notNull(),
    metadata: jsonb("metadata").notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("billing_ledger_effect_unique").on(
      t.accountId,
      t.eventKind,
      t.sourceKey,
    ),
    foreignKey({
      name: "billing_ledger_scoped_operation_fk",
      columns: [t.accountId, t.workspaceId, t.operationId],
      foreignColumns: [
        billingOperations.accountId,
        billingOperations.workspaceId,
        billingOperations.id,
      ],
    }),
    foreignKey({
      name: "billing_ledger_account_lot_fk",
      columns: [t.accountId, t.lotId],
      foreignColumns: [billingCreditLots.accountId, billingCreditLots.id],
    }),
    check(
      "billing_ledger_operation_workspace_check",
      sql`${t.operationId} is null or ${t.workspaceId} is not null`,
    ),
  ],
);

export const billingUsageBuckets = pgTable(
  "billing_usage_buckets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    scopeKind: varchar("scope_kind", { length: 24 }).notNull(),
    scopeId: text("scope_id").notNull(),
    meter: varchar("meter", { length: 48 }).notNull(),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
    cap: bigint("cap", { mode: "bigint" }).notNull(),
    used: bigint("used", { mode: "bigint" }).notNull().default(sql`0`),
    reserved: bigint("reserved", { mode: "bigint" }).notNull().default(sql`0`),
  },
  (t) => [
    uniqueIndex("billing_usage_bucket_unique").on(
      t.scopeKind,
      t.scopeId,
      t.meter,
      t.periodStart,
    ),
    check(
      "billing_usage_nonnegative",
      sql`${t.cap} >= 0 and ${t.used} >= 0 and ${t.reserved} >= 0`,
    ),
  ],
);

export const billingOccupancy = pgTable(
  "billing_occupancy",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    accountId: uuid("account_id").references(() => billingAccounts.id),
    meter: varchar("meter", { length: 48 }).notNull(),
    used: bigint("used", { mode: "bigint" }).notNull().default(sql`0`),
    reserved: bigint("reserved", { mode: "bigint" }).notNull().default(sql`0`),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("billing_occupancy_workspace_meter_unique").on(
      t.workspaceId,
      t.meter,
    ),
    check(
      "billing_occupancy_nonnegative",
      sql`${t.used} >= 0 and ${t.reserved} >= 0`,
    ),
  ],
);

export const billingResourceAllocations = pgTable(
  "billing_resource_allocations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    domain: varchar("domain", { length: 32 }).notNull(),
    resourceId: text("resource_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    accountId: uuid("account_id").references(() => billingAccounts.id),
    fundingLinkId: uuid("funding_link_id").references(
      () => billingWorkspaceLinks.id,
    ),
    meter: varchar("meter", { length: 48 }).notNull(),
    state: varchar("state", { length: 24 }).notNull(),
    units: bigint("units", { mode: "bigint" }).notNull(),
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: createdAt(),
  },
  (t) => [
    uniqueIndex("billing_resource_allocation_unique").on(
      t.domain,
      t.resourceId,
      t.meter,
    ),
    unique("billing_resource_allocations_workspace_id_unique").on(
      t.workspaceId,
      t.id,
    ),
    foreignKey({
      name: "billing_resource_funding_link_fk",
      columns: [t.accountId, t.workspaceId, t.fundingLinkId],
      foreignColumns: [
        billingWorkspaceLinks.accountId,
        billingWorkspaceLinks.workspaceId,
        billingWorkspaceLinks.id,
      ],
    }),
    check("billing_resource_units_nonnegative", sql`${t.units} >= 0`),
  ],
);

export const billingProviderInbox = pgTable(
  "billing_provider_inbox",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    provider: varchar("provider", { length: 32 }).notNull(),
    providerEventId: text("provider_event_id").notNull(),
    payloadHash: varchar("payload_hash", { length: 128 }).notNull(),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload").notNull(),
    receivedAt: createdAt(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
  },
  (t) => [
    uniqueIndex("billing_provider_event_unique").on(
      t.provider,
      t.providerEventId,
    ),
  ],
);

export const billingFeedback = pgTable("billing_feedback", {
  id: uuid("id").defaultRandom().primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => billingAccounts.id),
  actorId: text("actor_id").notNull(),
  category: varchar("category", { length: 32 }).notNull(),
  message: text("message").notNull().default(""),
  createdAt: createdAt(),
});

export const billingMediaQuotaReservations = pgTable(
  "billing_media_quota_reservations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    actorId: text("actor_id").notNull(),
    uploadId: text("upload_id").notNull(),
    reservationKey: varchar("reservation_key", { length: 128 }).notNull(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => billingAccounts.id),
    requestedBytes: bigint("requested_bytes", { mode: "bigint" }).notNull(),
    actualBytes: bigint("actual_bytes", { mode: "bigint" }),
    state: varchar("state", { length: 16 }).notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("billing_media_quota_reservation_key_unique").on(
      t.workspaceId,
      t.reservationKey,
    ),
    uniqueIndex("billing_media_quota_upload_unique").on(
      t.workspaceId,
      t.uploadId,
    ),
    uniqueIndex("billing_media_quota_reservation_scope_unique").on(
      t.workspaceId,
      t.id,
    ),
  ],
);

export const billingMediaQuotaDeletions = pgTable(
  "billing_media_quota_deletions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    reservationId: uuid("reservation_id").notNull(),
    evidenceId: text("evidence_id").notNull(),
    deletedBytes: bigint("deleted_bytes", { mode: "bigint" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("billing_media_quota_deletion_reservation_unique").on(
      t.workspaceId,
      t.reservationId,
    ),
    uniqueIndex("billing_media_quota_deletion_evidence_unique").on(
      t.workspaceId,
      t.evidenceId,
    ),
    foreignKey({
      columns: [t.workspaceId, t.reservationId],
      foreignColumns: [
        billingMediaQuotaReservations.workspaceId,
        billingMediaQuotaReservations.id,
      ],
    }),
  ],
);

export const billingProviderOutbox = pgTable("billing_provider_outbox", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").references(() => billingAccounts.id),
  kind: varchar("kind", { length: 48 }).notNull(),
  effectKey: text("effect_key").notNull().unique(),
  payload: jsonb("payload").notNull(),
  state: varchar("state", { length: 24 }).notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  leaseToken: uuid("lease_token"),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  availableAt: timestamp("available_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  createdAt: createdAt(),
});

export const billingPurchasePayments = pgTable(
  "billing_purchase_payments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    operationId: uuid("operation_id").notNull().unique(),
    workspaceId: text("workspace_id").notNull(),
    initiatorUserId: uuid("initiator_user_id").notNull(),
    orderId: uuid("order_id").notNull().unique(),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    state: varchar("state", { length: 32 }).notNull().default("pending"),
    paidMinor: bigint("paid_minor", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    authorizedMinor: bigint("authorized_minor", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    authorizationExpiresAt: timestamp("authorization_expires_at", {
      withTimezone: true,
    }),
    refundedMinor: bigint("refunded_minor", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    pendingRefundMinor: bigint("pending_refund_minor", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    evidenceVersion: integer("evidence_version").notNull().default(1),
    provider: varchar("provider", { length: 32 }),
    providerPaymentId: text("provider_payment_id"),
    checkoutUrl: text("checkout_url"),
    checkoutSessionId: text("checkout_session_id"),
    checkoutIntentKey: text("checkout_intent_key").notNull().unique(),
    createdAt: createdAt(),
    updatedAt: createdAt(),
  },
  (t) => [
    check(
      "billing_purchase_amount_nonnegative",
      sql`${t.amountMinor} > 0 and ${t.refundedMinor} >= 0 and ${t.pendingRefundMinor} >= 0 and ${t.paidMinor} >= 0`,
    ),
    check(
      "billing_purchase_refund_capacity_check",
      sql`${t.pendingRefundMinor} <= greatest(${t.paidMinor} - ${t.refundedMinor}, 0)`,
    ),
    index("billing_purchase_workspace_idx").on(t.workspaceId),
  ],
);

export const billingPurchaseEffects = pgTable(
  "billing_purchase_effects",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => billingPurchasePayments.operationId),
    requestId: text("request_id").notNull(),
    initiatorUserId: uuid("initiator_user_id").notNull(),
    kind: varchar("kind", { length: 24 }).notNull(),
    amountMinor: bigint("amount_minor", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    expectedVersion: integer("expected_version"),
    supplierEvidenceId: text("supplier_evidence_id"),
    supplierEvidenceRevision: integer("supplier_evidence_revision"),
    supplierEvidenceHash: varchar("supplier_evidence_hash", { length: 64 }),
    state: varchar("state", { length: 24 }).notNull(),
    providerEffectId: text("provider_effect_id"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("billing_purchase_request_unique").on(
      t.operationId,
      t.requestId,
    ),
    uniqueIndex("billing_purchase_capture_once")
      .on(t.operationId)
      .where(sql`${t.kind} = 'capture'`),
  ],
);

export const billingQuotes = pgTable(
  "billing_quotes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => billingAccounts.id),
    workspaceId: text("workspace_id").notNull(),
    linkId: uuid("link_id").notNull(),
    actorId: text("actor_id").notNull(),
    action: varchar("action", { length: 64 }).notNull(),
    inputHash: varchar("input_hash", { length: 128 }).notNull(),
    catalogVersion: varchar("catalog_version", { length: 80 }).notNull(),
    units: bigint("units", { mode: "bigint" }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedOperationId: uuid("accepted_operation_id"),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.accountId, t.workspaceId, t.linkId],
      foreignColumns: [
        billingWorkspaceLinks.accountId,
        billingWorkspaceLinks.workspaceId,
        billingWorkspaceLinks.id,
      ],
    }),
  ],
);

export const billingAdjustments = pgTable("billing_adjustments", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => billingAccounts.id),
  originReversalKey: text("origin_reversal_key").notNull().unique(),
  creditDebtUnits: bigint("credit_debt_units", { mode: "bigint" })
    .notNull()
    .default(sql`0`),
  amountMinor: bigint("amount_minor", { mode: "bigint" })
    .notNull()
    .default(sql`0`),
  currency: varchar("currency", { length: 3 }),
  resolution: varchar("resolution", { length: 24 }).notNull().default("open"),
  createdAt: createdAt(),
});

export const billingReferralCodes = pgTable("billing_referral_codes", {
  id: uuid("id").defaultRandom().primaryKey(),
  referrerActorId: text("referrer_actor_id").notNull(),
  codeHash: varchar("code_hash", { length: 128 }).notNull().unique(),
  state: varchar("state", { length: 24 }).notNull(),
  createdAt: createdAt(),
});

export const billingReferralAttributions = pgTable(
  "billing_referral_attributions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    codeId: uuid("code_id")
      .notNull()
      .references(() => billingReferralCodes.id),
    referrerActorId: text("referrer_actor_id").notNull(),
    referredCustomerId: text("referred_customer_id").notNull().unique(),
    attributedAt: timestamp("attributed_at", { withTimezone: true }).notNull(),
    qualifiesUntil: timestamp("qualifies_until", {
      withTimezone: true,
    }).notNull(),
    serviceStart: timestamp("service_start", { withTimezone: true }),
    serviceEnd: timestamp("service_end", { withTimezone: true }),
    state: varchar("state", { length: 24 }).notNull(),
    createdAt: createdAt(),
  },
);

export const billingReferralCommissions = pgTable(
  "billing_referral_commissions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    attributionId: uuid("attribution_id")
      .notNull()
      .references(() => billingReferralAttributions.id),
    providerInvoiceId: text("provider_invoice_id").notNull(),
    invoiceLineId: text("invoice_line_id").notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    netMinor: bigint("net_minor", { mode: "bigint" }).notNull(),
    commissionMinor: bigint("commission_minor", { mode: "bigint" }).notNull(),
    reversedMinor: bigint("reversed_minor", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    rateBasisPoints: integer("rate_basis_points").notNull(),
    sourceHash: varchar("source_hash", { length: 128 }).notNull(),
    state: varchar("state", { length: 24 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("billing_referral_invoice_line_unique").on(
      t.attributionId,
      t.providerInvoiceId,
      t.invoiceLineId,
    ),
  ],
);

export * from "./pilot-schema";
