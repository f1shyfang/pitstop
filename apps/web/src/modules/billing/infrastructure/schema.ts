import { sql as paritySql, sql } from "drizzle-orm";
import {
  bigint,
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
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

const createdAt = (name = "created_at") =>
  timestamp(name, { withTimezone: true }).defaultNow().notNull();

export const billingAccounts = pgTable(
  "billing_accounts",
  {
    id: uuid("id").defaultRandom().notNull(),
    ownerActorId: text("owner_actor_id").notNull(),
    state: varchar("state", { length: 24 }).notNull().default("active"),
    financialHold: boolean("financial_hold").notNull().default(false),
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({ name: "billing_accounts_pkey", columns: [t.id] }),
  ],
);

export const billingWorkspaceLinks = pgTable(
  "billing_workspace_links",
  {
    id: uuid("id").defaultRandom().notNull(),
    accountId: uuid("account_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    ownershipVersion: text("ownership_version").notNull(),
    state: varchar("state", { length: 24 }).notNull(),
    createdAt: createdAt(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_workspace_links_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [billingAccounts.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({ name: "billing_workspace_links_pkey", columns: [t.id] }),
    parityUniqueIndex("billing_link_scope_unique").using(
      "btree",
      paritySql.raw("account_id"),
      paritySql.raw("workspace_id"),
      paritySql.raw("id"),
    ),
    parityUniqueIndex("billing_workspace_active_unique")
      .using("btree", paritySql.raw("workspace_id"))
      .where(paritySql.raw("state::text = 'active'::text")),
  ],
);

export const billingCatalogVersions = pgTable(
  "billing_catalog_versions",
  {
    id: uuid("id").defaultRandom().notNull(),
    version: varchar("version", { length: 80 }).notNull(),
    snapshot: jsonb("snapshot").notNull(),
    sourceHash: varchar("source_hash", { length: 128 }).notNull(),
    approvedBy: text("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    enabledAt: timestamp("enabled_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "billing_catalog_versions_pkey",
      columns: [t.id],
    }),
    parityUnique("billing_catalog_versions_version_key").on(t.version),
  ],
);

export const billingSubscriptions = pgTable(
  "billing_subscriptions",
  {
    id: uuid("id").defaultRandom().notNull(),
    accountId: uuid("account_id").notNull(),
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
    updatedAt: createdAt("updated_at"),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_subscriptions_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [billingAccounts.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({ name: "billing_subscriptions_pkey", columns: [t.id] }),
    parityUniqueIndex("billing_subscription_one_live_account")
      .using("btree", paritySql.raw("account_id"))
      .where(
        paritySql.raw(
          "status::text = ANY (ARRAY['pending'::character varying, 'active'::character varying, 'past_due'::character varying, 'cancel_at_end'::character varying, 'unknown'::character varying]::text[])",
        ),
      ),
    parityUniqueIndex("billing_subscription_provider_id_unique")
      .using(
        "btree",
        paritySql.raw("provider"),
        paritySql.raw("provider_subscription_id"),
      )
      .where(paritySql.raw("provider_subscription_id IS NOT NULL")),
  ],
);

export const billingSubscriptionGrantSchedules = pgTable(
  "billing_subscription_grant_schedules",
  {
    id: uuid("id").defaultRandom().notNull(),
    subscriptionId: uuid("subscription_id").notNull(),
    accountId: uuid("account_id").notNull(),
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
  (t): ParityExtraConfig[] => [
    parityUnique(
      "billing_subscription_grant_sche_subscription_id_grant_start_key",
    ).on(t.subscriptionId, t.grantStart),
    parityForeignKey({
      name: "billing_subscription_grant_schedules_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [billingAccounts.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "billing_subscription_grant_schedules_check",
      paritySql.raw(
        "period_start < period_end AND grant_start >= period_start AND grant_start < period_end",
      ),
    ),
    parityPrimaryKey({
      name: "billing_subscription_grant_schedules_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "billing_subscription_grant_schedules_state_check",
      paritySql.raw(
        "state::text = ANY (ARRAY['pending'::character varying, 'issued'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "billing_subscription_grant_schedules_subscription_id_fkey",
      columns: [t.subscriptionId],
      foreignColumns: [billingSubscriptions.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "billing_subscription_grant_schedules_units_check",
      paritySql.raw("units > 0"),
    ),
    parityIndex("billing_subscription_grants_due_idx")
      .using("btree", paritySql.raw("grant_start"))
      .where(paritySql.raw("state::text = 'pending'::text")),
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
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "billing_provider_reconciliation_leases_pkey",
      columns: [t.provider, t.resourceId],
    }),
  ],
);

export const billingCheckoutIntents = pgTable(
  "billing_checkout_intents",
  {
    id: uuid("id").defaultRandom().notNull(),
    accountId: uuid("account_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    actorId: text("actor_id").notNull(),
    targetKey: varchar("target_key", { length: 80 }).notNull(),
    catalogVersion: varchar("catalog_version", { length: 80 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull(),
    state: varchar("state", { length: 24 }).notNull(),
    providerSessionId: text("provider_session_id"),
    checkoutUrl: text("checkout_url"),
    createdAt: createdAt(),
    updatedAt: createdAt("updated_at"),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_checkout_intents_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [billingAccounts.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique("billing_checkout_intents_account_id_idempotency_key_key").on(
      t.accountId,
      t.idempotencyKey,
    ),
    parityPrimaryKey({
      name: "billing_checkout_intents_pkey",
      columns: [t.id],
    }),
    parityUniqueIndex("billing_checkout_unresolved_account_unique")
      .using("btree", paritySql.raw("account_id"))
      .where(
        paritySql.raw(
          "state::text = ANY (ARRAY['pending'::character varying, 'creating'::character varying, 'open'::character varying, 'unknown'::character varying]::text[])",
        ),
      ),
  ],
);

export const billingCreditLots = pgTable(
  "billing_credit_lots",
  {
    id: uuid("id").defaultRandom().notNull(),
    accountId: uuid("account_id").notNull(),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_credit_lots_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [billingAccounts.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique("billing_credit_lots_account_id_id_key").on(t.accountId, t.id),
    parityUnique(
      "billing_credit_lots_account_id_origin_kind_origin_key_grant_key",
    ).on(t.accountId, t.originKind, t.originKey, t.grantPeriod),
    parityPrimaryKey({ name: "billing_credit_lots_pkey", columns: [t.id] }),
    parityCheck(
      "billing_lot_conservation_check",
      paritySql.raw(
        "(available + reserved + captured + expired + revoked) = units",
      ),
    ),
    parityCheck(
      "billing_lot_nonnegative_check",
      paritySql.raw(
        "units >= 0 AND available >= 0 AND reserved >= 0 AND captured >= 0 AND expired >= 0 AND revoked >= 0",
      ),
    ),
  ],
);

export const billingOperations = pgTable(
  "billing_operations",
  {
    id: uuid("id").defaultRandom().notNull(),
    accountId: uuid("account_id").notNull(),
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
    updatedAt: createdAt("updated_at"),
  },
  (t): ParityExtraConfig[] => [
    parityUnique("billing_operations_account_id_action_idempotency_key_key").on(
      t.accountId,
      t.action,
      t.idempotencyKey,
    ),
    parityForeignKey({
      name: "billing_operations_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [billingAccounts.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique("billing_operations_account_id_workspace_id_id_key").on(
      t.accountId,
      t.workspaceId,
      t.id,
    ),
    parityPrimaryKey({ name: "billing_operations_pkey", columns: [t.id] }),
    parityForeignKey({
      name: "billing_operations_quote_id_fkey",
      columns: [t.quoteId],
      foreignColumns: [billingQuotes.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
  ],
);

export const billingAllocations = pgTable(
  "billing_allocations",
  {
    operationId: uuid("operation_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    accountId: uuid("account_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    units: bigint("units", { mode: "bigint" }).notNull(),
    state: varchar("state", { length: 24 }).notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_allocation_account_lot_fk",
      columns: [t.accountId, t.lotId],
      foreignColumns: [billingCreditLots.accountId, billingCreditLots.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_allocation_scoped_operation_fk",
      columns: [t.accountId, t.workspaceId, t.operationId],
      foreignColumns: [
        billingOperations.accountId,
        billingOperations.workspaceId,
        billingOperations.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_allocations_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [billingAccounts.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_allocations_lot_id_fkey",
      columns: [t.lotId],
      foreignColumns: [billingCreditLots.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_allocations_operation_id_fkey",
      columns: [t.operationId],
      foreignColumns: [billingOperations.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "billing_allocations_pkey",
      columns: [t.operationId, t.lotId],
    }),
    parityCheck("billing_allocations_units_check", paritySql.raw("units > 0")),
    parityIndex("billing_alloc_account_idx").using(
      "btree",
      paritySql.raw("account_id"),
    ),
  ],
);

export const billingLedger = pgTable(
  "billing_ledger",
  {
    id: uuid("id").defaultRandom().notNull(),
    accountId: uuid("account_id").notNull(),
    workspaceId: text("workspace_id"),
    operationId: uuid("operation_id"),
    lotId: uuid("lot_id"),
    eventKind: varchar("event_kind", { length: 40 }).notNull(),
    sourceKey: text("source_key").notNull(),
    units: bigint("units", { mode: "bigint" }).notNull(),
    metadata: jsonb("metadata").notNull().default({}),
    createdAt: createdAt(),
  },
  (t): ParityExtraConfig[] => [
    parityUnique("billing_ledger_account_id_event_kind_source_key_key").on(
      t.accountId,
      t.eventKind,
      t.sourceKey,
    ),
    parityForeignKey({
      name: "billing_ledger_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [billingAccounts.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_ledger_account_lot_fk",
      columns: [t.accountId, t.lotId],
      foreignColumns: [billingCreditLots.accountId, billingCreditLots.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_ledger_lot_id_fkey",
      columns: [t.lotId],
      foreignColumns: [billingCreditLots.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_ledger_operation_id_fkey",
      columns: [t.operationId],
      foreignColumns: [billingOperations.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "billing_ledger_operation_workspace_check",
      paritySql.raw("operation_id IS NULL OR workspace_id IS NOT NULL"),
    ),
    parityPrimaryKey({ name: "billing_ledger_pkey", columns: [t.id] }),
    parityForeignKey({
      name: "billing_ledger_scoped_operation_fk",
      columns: [t.accountId, t.workspaceId, t.operationId],
      foreignColumns: [
        billingOperations.accountId,
        billingOperations.workspaceId,
        billingOperations.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
  ],
);

export const billingUsageBuckets = pgTable(
  "billing_usage_buckets",
  {
    id: uuid("id").defaultRandom().notNull(),
    scopeKind: varchar("scope_kind", { length: 24 }).notNull(),
    scopeId: text("scope_id").notNull(),
    meter: varchar("meter", { length: 48 }).notNull(),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
    cap: bigint("cap", { mode: "bigint" }).notNull(),
    used: bigint("used", { mode: "bigint" }).notNull().default(sql`0`),
    reserved: bigint("reserved", { mode: "bigint" }).notNull().default(sql`0`),
  },
  (t): ParityExtraConfig[] => [
    parityCheck("billing_usage_buckets_cap_check", paritySql.raw("cap >= 0")),
    parityPrimaryKey({ name: "billing_usage_buckets_pkey", columns: [t.id] }),
    parityCheck(
      "billing_usage_buckets_reserved_check",
      paritySql.raw("reserved >= 0"),
    ),
    parityUnique(
      "billing_usage_buckets_scope_kind_scope_id_meter_period_star_key",
    ).on(t.scopeKind, t.scopeId, t.meter, t.periodStart),
    parityCheck("billing_usage_buckets_used_check", paritySql.raw("used >= 0")),
  ],
);

export const billingOccupancy = pgTable(
  "billing_occupancy",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: text("workspace_id").notNull(),
    accountId: uuid("account_id"),
    meter: varchar("meter", { length: 48 }).notNull(),
    used: bigint("used", { mode: "bigint" }).notNull().default(sql`0`),
    reserved: bigint("reserved", { mode: "bigint" }).notNull().default(sql`0`),
    version: integer("version").notNull().default(1),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_occupancy_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [billingAccounts.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({ name: "billing_occupancy_pkey", columns: [t.id] }),
    parityCheck(
      "billing_occupancy_reserved_check",
      paritySql.raw("reserved >= 0"),
    ),
    parityCheck("billing_occupancy_used_check", paritySql.raw("used >= 0")),
    parityUnique("billing_occupancy_workspace_id_meter_key").on(
      t.workspaceId,
      t.meter,
    ),
  ],
);

export const billingResourceAllocations = pgTable(
  "billing_resource_allocations",
  {
    id: uuid("id").defaultRandom().notNull(),
    domain: varchar("domain", { length: 32 }).notNull(),
    resourceId: text("resource_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    accountId: uuid("account_id"),
    fundingLinkId: uuid("funding_link_id"),
    meter: varchar("meter", { length: 48 }).notNull(),
    state: varchar("state", { length: 24 }).notNull(),
    units: bigint("units", { mode: "bigint" }).notNull(),
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: createdAt("updated_at"),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_resource_allocations_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [billingAccounts.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique(
      "billing_resource_allocations_domain_resource_id_meter_key",
    ).on(t.domain, t.resourceId, t.meter),
    parityForeignKey({
      name: "billing_resource_allocations_funding_link_id_fkey",
      columns: [t.fundingLinkId],
      foreignColumns: [billingWorkspaceLinks.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "billing_resource_allocations_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "billing_resource_allocations_units_check",
      paritySql.raw("units >= 0"),
    ),
    parityUnique("billing_resource_allocations_workspace_id_unique").on(
      t.workspaceId,
      t.id,
    ),
    parityForeignKey({
      name: "billing_resource_funding_link_fk",
      columns: [t.accountId, t.workspaceId, t.fundingLinkId],
      foreignColumns: [
        billingWorkspaceLinks.accountId,
        billingWorkspaceLinks.workspaceId,
        billingWorkspaceLinks.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
  ],
);

export const billingProviderInbox = pgTable(
  "billing_provider_inbox",
  {
    id: uuid("id").defaultRandom().notNull(),
    provider: varchar("provider", { length: 32 }).notNull(),
    providerEventId: text("provider_event_id").notNull(),
    payloadHash: varchar("payload_hash", { length: 128 }).notNull(),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload").notNull(),
    receivedAt: createdAt("received_at"),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({ name: "billing_provider_inbox_pkey", columns: [t.id] }),
    parityUnique("billing_provider_inbox_provider_provider_event_id_key").on(
      t.provider,
      t.providerEventId,
    ),
  ],
);

export const billingFeedback = pgTable(
  "billing_feedback",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: text("workspace_id").notNull(),
    accountId: uuid("account_id").notNull(),
    actorId: text("actor_id").notNull(),
    category: varchar("category", { length: 32 }).notNull(),
    message: text("message").notNull().default(""),
    createdAt: createdAt(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_feedback_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [billingAccounts.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "billing_feedback_category_check",
      paritySql.raw(
        "category::text = ANY (ARRAY['too_expensive'::character varying, 'not_ready'::character varying, 'missing_feature'::character varying, 'other'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({ name: "billing_feedback_pkey", columns: [t.id] }),
    parityIndex("billing_feedback_scope_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("created_at DESC"),
    ),
  ],
);

export const billingMediaQuotaReservations = pgTable(
  "billing_media_quota_reservations",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    actorId: text("actor_id").notNull(),
    uploadId: text("upload_id").notNull(),
    reservationKey: varchar("reservation_key", { length: 128 }).notNull(),
    accountId: uuid("account_id").notNull(),
    requestedBytes: bigint("requested_bytes", { mode: "bigint" }).notNull(),
    actualBytes: bigint("actual_bytes", { mode: "bigint" }),
    state: varchar("state", { length: 16 }).notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityUnique(
      "billing_media_quota_reservatio_workspace_id_reservation_key_key",
    ).on(t.workspaceId, t.reservationKey),
    parityForeignKey({
      name: "billing_media_quota_reservations_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [billingAccounts.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "billing_media_quota_reservations_actual_bytes_check",
      paritySql.raw(
        "actual_bytes IS NULL OR actual_bytes >= 0 AND actual_bytes <= '9000000000000000'::bigint",
      ),
    ),
    parityCheck(
      "billing_media_quota_reservations_check",
      paritySql.raw(
        "state::text = 'committed'::text AND actual_bytes IS NOT NULL OR state::text <> 'committed'::text AND actual_bytes IS NULL",
      ),
    ),
    parityPrimaryKey({
      name: "billing_media_quota_reservations_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "billing_media_quota_reservations_requested_bytes_check",
      paritySql.raw(
        "requested_bytes > 0 AND requested_bytes <= '9000000000000000'::bigint",
      ),
    ),
    parityCheck(
      "billing_media_quota_reservations_state_check",
      paritySql.raw(
        "state::text = ANY (ARRAY['held'::character varying, 'committed'::character varying, 'released'::character varying]::text[])",
      ),
    ),
    parityUnique("billing_media_quota_reservations_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityUnique(
      "billing_media_quota_reservations_workspace_id_upload_id_key",
    ).on(t.workspaceId, t.uploadId),
    parityIndex("billing_media_quota_reservations_actor_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("actor_id"),
      paritySql.raw("created_at"),
    ),
  ],
);

export const billingMediaQuotaDeletions = pgTable(
  "billing_media_quota_deletions",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    reservationId: uuid("reservation_id").notNull(),
    evidenceId: text("evidence_id").notNull(),
    deletedBytes: bigint("deleted_bytes", { mode: "bigint" }).notNull(),
    createdAt: createdAt(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "billing_media_quota_deletions_deleted_bytes_check",
      paritySql.raw(
        "deleted_bytes >= 0 AND deleted_bytes <= '9000000000000000'::bigint",
      ),
    ),
    parityPrimaryKey({
      name: "billing_media_quota_deletions_pkey",
      columns: [t.id],
    }),
    parityUnique(
      "billing_media_quota_deletions_workspace_id_evidence_id_key",
    ).on(t.workspaceId, t.evidenceId),
    parityForeignKey({
      name: "billing_media_quota_deletions_workspace_id_reservation_id_fkey",
      columns: [t.workspaceId, t.reservationId],
      foreignColumns: [
        billingMediaQuotaReservations.workspaceId,
        billingMediaQuotaReservations.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique(
      "billing_media_quota_deletions_workspace_id_reservation_id_key",
    ).on(t.workspaceId, t.reservationId),
  ],
);

export const billingProviderOutbox = pgTable(
  "billing_provider_outbox",
  {
    id: uuid("id").defaultRandom().notNull(),
    accountId: uuid("account_id"),
    kind: varchar("kind", { length: 48 }).notNull(),
    effectKey: text("effect_key").notNull(),
    payload: jsonb("payload").notNull(),
    state: varchar("state", { length: 24 }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    leaseToken: uuid("lease_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    availableAt: timestamp("available_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    createdAt: createdAt(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_provider_outbox_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [billingAccounts.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique("billing_provider_outbox_effect_key_key").on(t.effectKey),
    parityPrimaryKey({ name: "billing_provider_outbox_pkey", columns: [t.id] }),
    parityIndex("billing_outbox_claim_idx")
      .using(
        "btree",
        paritySql.raw("available_at"),
        paritySql.raw("created_at"),
      )
      .where(
        paritySql.raw(
          "state::text = ANY (ARRAY['pending'::character varying, 'retry'::character varying]::text[])",
        ),
      ),
  ],
);

export const billingPurchasePayments = pgTable(
  "billing_purchase_payments",
  {
    id: uuid("id").defaultRandom().notNull(),
    operationId: uuid("operation_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    initiatorUserId: uuid("initiator_user_id").notNull(),
    orderId: uuid("order_id").notNull(),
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
    checkoutIntentKey: text("checkout_intent_key").notNull(),
    createdAt: createdAt(),
    updatedAt: createdAt("updated_at"),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "billing_purchase_payments_amount_minor_check",
      paritySql.raw("amount_minor > 0"),
    ),
    parityCheck(
      "billing_purchase_payments_authorized_minor_check",
      paritySql.raw("authorized_minor >= 0"),
    ),
    parityCheck(
      "billing_purchase_payments_check",
      paritySql.raw(
        "pending_refund_minor <= GREATEST(paid_minor - refunded_minor, 0::bigint)",
      ),
    ),
    parityUnique("billing_purchase_payments_checkout_intent_key_key").on(
      t.checkoutIntentKey,
    ),
    parityUnique("billing_purchase_payments_operation_id_key").on(
      t.operationId,
    ),
    parityUnique("billing_purchase_payments_order_id_key").on(t.orderId),
    parityCheck(
      "billing_purchase_payments_paid_minor_check",
      paritySql.raw("paid_minor >= 0"),
    ),
    parityCheck(
      "billing_purchase_payments_pending_refund_minor_check",
      paritySql.raw("pending_refund_minor >= 0"),
    ),
    parityPrimaryKey({
      name: "billing_purchase_payments_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "billing_purchase_payments_refunded_minor_check",
      paritySql.raw("refunded_minor >= 0"),
    ),
    parityIndex("billing_purchase_workspace_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
    ),
  ],
);

export const billingPurchaseEffects = pgTable(
  "billing_purchase_effects",
  {
    id: uuid("id").defaultRandom().notNull(),
    operationId: uuid("operation_id").notNull(),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_purchase_effects_operation_id_fkey",
      columns: [t.operationId],
      foreignColumns: [billingPurchasePayments.operationId],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique("billing_purchase_effects_operation_id_request_id_key").on(
      t.operationId,
      t.requestId,
    ),
    parityPrimaryKey({
      name: "billing_purchase_effects_pkey",
      columns: [t.id],
    }),
    parityUniqueIndex("billing_purchase_capture_once")
      .using("btree", paritySql.raw("operation_id"))
      .where(paritySql.raw("kind::text = 'capture'::text")),
  ],
);

export const billingQuotes = pgTable(
  "billing_quotes",
  {
    id: uuid("id").defaultRandom().notNull(),
    accountId: uuid("account_id").notNull(),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_quote_funding_link_fk",
      columns: [t.accountId, t.workspaceId, t.linkId],
      foreignColumns: [
        billingWorkspaceLinks.accountId,
        billingWorkspaceLinks.workspaceId,
        billingWorkspaceLinks.id,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_quotes_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [billingAccounts.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "billing_quotes_operation_fk",
      columns: [t.acceptedOperationId],
      foreignColumns: [billingOperations.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({ name: "billing_quotes_pkey", columns: [t.id] }),
    parityIndex("billing_quotes_unused_input_idx")
      .using("btree", t.accountId, t.inputHash)
      .where(paritySql.raw("accepted_operation_id IS NULL")),
  ],
);

export const billingAdjustments = pgTable(
  "billing_adjustments",
  {
    id: uuid("id").defaultRandom().notNull(),
    accountId: uuid("account_id").notNull(),
    originReversalKey: text("origin_reversal_key").notNull(),
    creditDebtUnits: bigint("credit_debt_units", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    amountMinor: bigint("amount_minor", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    currency: varchar("currency", { length: 3 }),
    resolution: varchar("resolution", { length: 24 }).notNull().default("open"),
    createdAt: createdAt(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_adjustments_account_id_fkey",
      columns: [t.accountId],
      foreignColumns: [billingAccounts.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique("billing_adjustments_origin_reversal_key_key").on(
      t.originReversalKey,
    ),
    parityPrimaryKey({ name: "billing_adjustments_pkey", columns: [t.id] }),
  ],
);

export const billingReferralCodes = pgTable(
  "billing_referral_codes",
  {
    id: uuid("id").defaultRandom().notNull(),
    referrerActorId: text("referrer_actor_id").notNull(),
    codeHash: varchar("code_hash", { length: 128 }).notNull(),
    state: varchar("state", { length: 24 }).notNull(),
    createdAt: createdAt(),
  },
  (t): ParityExtraConfig[] => [
    parityUnique("billing_referral_codes_code_hash_key").on(t.codeHash),
    parityPrimaryKey({ name: "billing_referral_codes_pkey", columns: [t.id] }),
  ],
);

export const billingReferralAttributions = pgTable(
  "billing_referral_attributions",
  {
    id: uuid("id").defaultRandom().notNull(),
    codeId: uuid("code_id").notNull(),
    referrerActorId: text("referrer_actor_id").notNull(),
    referredCustomerId: text("referred_customer_id").notNull(),
    attributedAt: timestamp("attributed_at", { withTimezone: true }).notNull(),
    qualifiesUntil: timestamp("qualifies_until", {
      withTimezone: true,
    }).notNull(),
    serviceStart: timestamp("service_start", { withTimezone: true }),
    serviceEnd: timestamp("service_end", { withTimezone: true }),
    state: varchar("state", { length: 24 }).notNull(),
    createdAt: createdAt(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_referral_attributions_code_id_fkey",
      columns: [t.codeId],
      foreignColumns: [billingReferralCodes.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "billing_referral_attributions_pkey",
      columns: [t.id],
    }),
    parityUnique("billing_referral_attributions_referred_customer_id_key").on(
      t.referredCustomerId,
    ),
  ],
);

export const billingReferralCommissions = pgTable(
  "billing_referral_commissions",
  {
    id: uuid("id").defaultRandom().notNull(),
    attributionId: uuid("attribution_id").notNull(),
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
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "billing_referral_commissions_attribution_id_fkey",
      columns: [t.attributionId],
      foreignColumns: [billingReferralAttributions.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityUnique(
      "billing_referral_commissions_attribution_id_provider_invoic_key",
    ).on(t.attributionId, t.providerInvoiceId, t.invoiceLineId),
    parityCheck(
      "billing_referral_commissions_check",
      paritySql.raw(
        "net_minor >= 0 AND commission_minor >= 0 AND reversed_minor >= 0 AND reversed_minor <= commission_minor AND rate_basis_points >= 0",
      ),
    ),
    parityPrimaryKey({
      name: "billing_referral_commissions_pkey",
      columns: [t.id],
    }),
  ],
);

export * from "./pilot-schema";
