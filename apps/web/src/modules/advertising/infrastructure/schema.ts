import { sql as paritySql } from "drizzle-orm";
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

import {
  billingPilotAllocationGenerations,
  billingPilotGrants,
  billingPilotResourceAllocations,
} from "@/modules/billing/infrastructure/pilot-schema";
import {
  identityAuditEvents,
  identityWorkspaces,
} from "@/modules/identity/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).defaultNow().notNull();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).defaultNow().notNull();

export const advertisingConnections = pgTable(
  "advertising_connections",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    provider: varchar("provider", { length: 32 }).notNull(),
    providerSubject: varchar("provider_connection_subject", {
      length: 255,
    }).notNull(),
    secretRef: text("secret_ref"),
    state: varchar("state", { length: 32 }).notNull(),
    revision: bigint("connection_revision", { mode: "number" })
      .default(1)
      .notNull(),
    verifiedAt: timestamp("last_verified_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    safeError: varchar("safe_error", { length: 200 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "advertising_connections_connection_revision_check",
      paritySql.raw("connection_revision > 0"),
    ),
    parityPrimaryKey({ name: "advertising_connections_pkey", columns: [t.id] }),
    parityCheck(
      "advertising_connections_provider_check",
      paritySql.raw("provider::text = 'meta'::text"),
    ),
    parityUnique(
      "advertising_connections_provider_provider_connection_subjec_key",
    ).on(t.provider, t.providerSubject),
    parityCheck(
      "advertising_connections_state_check",
      paritySql.raw(
        "state::text = ANY (ARRAY['connecting'::character varying, 'connected'::character varying, 'expired'::character varying, 'error'::character varying, 'disconnected'::character varying]::text[])",
      ),
    ),
    parityUnique("advertising_connections_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityIndex("advertising_connections_workspace_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("state"),
    ),
  ],
);

export const advertisingAccounts = pgTable(
  "advertising_accounts",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    provider: varchar("provider", { length: 32 }).notNull(),
    externalAccountId: varchar("external_account_id", {
      length: 128,
    }).notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    minorUnitExponent: integer("minor_unit_exponent").notNull(),
    providerTimezone: varchar("provider_timezone", { length: 128 }).notNull(),
    capabilities: jsonb("capabilities")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    state: varchar("state", { length: 32 }).notNull(),
    revision: bigint("account_revision", { mode: "number" })
      .default(1)
      .notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "advertising_accounts_account_revision_check",
      paritySql.raw("account_revision > 0"),
    ),
    parityCheck(
      "advertising_accounts_currency_check",
      paritySql.raw("currency::text ~ '^[A-Z]{3}$'::text"),
    ),
    parityCheck(
      "advertising_accounts_minor_unit_exponent_check",
      paritySql.raw("minor_unit_exponent >= 0 AND minor_unit_exponent <= 4"),
    ),
    parityPrimaryKey({ name: "advertising_accounts_pkey", columns: [t.id] }),
    parityCheck(
      "advertising_accounts_provider_check",
      paritySql.raw("provider::text = 'meta'::text"),
    ),
    parityUnique("advertising_accounts_provider_external_account_id_key").on(
      t.provider,
      t.externalAccountId,
    ),
    parityCheck(
      "advertising_accounts_state_check",
      paritySql.raw(
        "state::text = ANY (ARRAY['connected'::character varying, 'expired'::character varying, 'error'::character varying, 'disconnected'::character varying]::text[])",
      ),
    ),
    parityUnique(
      "advertising_accounts_workspace_id_connection_id_external_ac_key",
    ).on(t.workspaceId, t.connectionId, t.externalAccountId),
    parityForeignKey({
      name: "advertising_accounts_workspace_id_connection_id_fkey",
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [
        advertisingConnections.workspaceId,
        advertisingConnections.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("advertising_accounts_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityIndex("advertising_accounts_workspace_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("state"),
    ),
  ],
);

export const advertisingCampaigns = pgTable(
  "advertising_campaigns",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    accountId: uuid("account_id"),
    planningReference: uuid("planning_reference"),
    planningVersion: varchar("planning_version", { length: 128 }),
    name: varchar("name", { length: 120 }).notNull(),
    objective: varchar("objective", { length: 80 }),
    lifecycle: varchar("lifecycle", { length: 32 }).notNull().default("draft"),
    revision: bigint("revision", { mode: "number" }).notNull().default(1),
    intentGeneration: bigint("intent_generation", { mode: "number" })
      .notNull()
      .default(1),
    cancellationState: varchar("cancellation_state", { length: 24 })
      .notNull()
      .default("none"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    remoteStopRequired: boolean("remote_stop_required")
      .notNull()
      .default(false),
    budgetMode: varchar("budget_mode", { length: 16 }),
    amountMinor: bigint("amount_minor", { mode: "bigint" }),
    currency: varchar("currency", { length: 3 }),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    displayTimezone: varchar("display_timezone", { length: 128 }),
    acceptedOperationId: uuid("accepted_operation_id"),
    activationState: varchar("activation_state", { length: 32 })
      .notNull()
      .default("not_requested"),
    acceptedActivationOperationId: uuid("accepted_activation_operation_id"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),

    stopState: varchar("stop_state", { length: 40 }).default("none").notNull(),
    currentStopId: uuid("current_stop_id"),
    capacityCreateRequestId: uuid("capacity_create_request_id"),
    capacityArchiveRequestId: uuid("capacity_archive_request_id"),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "advertising_capacity_create_request_fk",
      columns: [t.workspaceId, t.capacityCreateRequestId],
      foreignColumns: [
        advertisingCampaignCapacityRequests.workspaceId,
        advertisingCampaignCapacityRequests.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityIndex("advertising_capacity_campaign_create_request_idx")
      .on(t.workspaceId, t.capacityCreateRequestId)
      .where(paritySql.raw("capacity_create_request_id IS NOT NULL")),
    parityForeignKey({
      name: "advertising_capacity_archive_request_fk",
      columns: [t.workspaceId, t.capacityArchiveRequestId],
      foreignColumns: [
        advertisingCampaignCapacityRequests.workspaceId,
        advertisingCampaignCapacityRequests.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityIndex("advertising_capacity_campaign_archive_request_idx")
      .on(t.workspaceId, t.capacityArchiveRequestId)
      .where(paritySql.raw("capacity_archive_request_id IS NOT NULL")),
    parityForeignKey({
      name: "advertising_campaign_accepted_activation_operation_fk",
      columns: [t.workspaceId, t.id, t.acceptedActivationOperationId],
      foreignColumns: [
        advertisingOperations.workspaceId,
        advertisingOperations.campaignId,
        advertisingOperations.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "advertising_campaign_accepted_operation_fk",
      columns: [t.workspaceId, t.id, t.acceptedOperationId],
      foreignColumns: [
        advertisingOperations.workspaceId,
        advertisingOperations.campaignId,
        advertisingOperations.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "advertising_campaigns_activation_state_check",
      paritySql.raw(
        "activation_state::text = ANY (ARRAY['not_requested'::character varying, 'submitting'::character varying, 'reconciliation_required'::character varying, 'accepted'::character varying, 'failed_no_effect'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "advertising_campaigns_amount_minor_check",
      paritySql.raw(
        "amount_minor >= 1 AND amount_minor <= '999999999999'::bigint",
      ),
    ),
    parityCheck(
      "advertising_campaigns_budget_mode_check",
      paritySql.raw(
        "budget_mode::text = ANY (ARRAY['daily'::character varying, 'lifetime'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "advertising_campaigns_cancellation_ck",
      paritySql.raw(
        "cancellation_state::text = 'none'::text AND cancelled_at IS NULL AND NOT remote_stop_required OR cancellation_state::text = 'local_cancelled'::text AND cancelled_at IS NOT NULL",
      ),
    ),
    parityCheck(
      "advertising_campaigns_check",
      paritySql.raw(
        "(activation_state::text = ANY (ARRAY['not_requested'::character varying, 'failed_no_effect'::character varying]::text[])) AND accepted_activation_operation_id IS NULL OR (activation_state::text = ANY (ARRAY['submitting'::character varying, 'reconciliation_required'::character varying]::text[])) OR accepted_activation_operation_id IS NOT NULL",
      ),
    ),
    parityCheck(
      "advertising_campaigns_check1",
      paritySql.raw(
        "budget_mode IS NULL AND amount_minor IS NULL AND currency IS NULL OR budget_mode IS NOT NULL AND amount_minor IS NOT NULL AND currency IS NOT NULL",
      ),
    ),
    parityCheck(
      "advertising_campaigns_check2",
      paritySql.raw(
        "starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at",
      ),
    ),
    parityCheck(
      "advertising_campaigns_check3",
      paritySql.raw(
        "(lifecycle::text = ANY (ARRAY['draft'::character varying, 'archived'::character varying]::text[])) AND account_id IS NULL OR (lifecycle::text = ANY (ARRAY['draft'::character varying, 'archived'::character varying]::text[])) OR account_id IS NOT NULL",
      ),
    ),
    parityForeignKey({
      name: "advertising_campaigns_current_stop_fk",
      columns: [t.workspaceId, t.id, t.currentStopId],
      foreignColumns: [
        advertisingStopIntents.workspaceId,
        advertisingStopIntents.campaignId,
        advertisingStopIntents.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "advertising_campaigns_intent_generation_ck",
      paritySql.raw(
        "intent_generation >= 1 AND intent_generation <= '9000000000000000'::bigint",
      ),
    ),
    parityCheck(
      "advertising_campaigns_lifecycle_check",
      paritySql.raw(
        "lifecycle::text = ANY (ARRAY['draft'::character varying, 'submitting'::character varying, 'reconciliation_required'::character varying, 'accepted'::character varying, 'rejected'::character varying, 'archived'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "advertising_campaigns_name_check",
      paritySql.raw("length(name::text) >= 1 AND length(name::text) <= 120"),
    ),
    parityPrimaryKey({ name: "advertising_campaigns_pkey", columns: [t.id] }),
    parityCheck(
      "advertising_campaigns_revision_check",
      paritySql.raw("revision > 0"),
    ),
    parityCheck(
      "advertising_campaigns_stop_state_ck",
      paritySql.raw(
        "stop_state::text = 'none'::text AND current_stop_id IS NULL OR (stop_state::text = ANY (ARRAY['requested'::character varying, 'reserved'::character varying, 'reconciling'::character varying, 'configured_paused_observed'::character varying, 'manual_resolution_required'::character varying]::text[])) AND current_stop_id IS NOT NULL",
      ),
    ),
    parityForeignKey({
      name: "advertising_campaigns_workspace_id_account_id_fkey",
      columns: [t.workspaceId, t.accountId],
      foreignColumns: [advertisingAccounts.workspaceId, advertisingAccounts.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("advertising_campaigns_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityUniqueIndex("advertising_campaigns_one_activation_operation_uq")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("accepted_activation_operation_id"),
      )
      .where(paritySql.raw("accepted_activation_operation_id IS NOT NULL")),
    parityIndex("advertising_campaigns_workspace_lifecycle_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("lifecycle"),
      paritySql.raw("updated_at DESC"),
      paritySql.raw("id"),
    ),
  ],
);

export const advertisingCampaignCapacityRequests = pgTable(
  "advertising_campaign_capacity_requests",
  {
    id: uuid("id").notNull().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    operation: varchar("operation", { length: 48 }).notNull(),
    requestKey: varchar("request_key", { length: 128 }).notNull(),
    canonicalCommand: text("canonical_command").notNull(),
    canonicalIntent: text("canonical_intent").notNull(),
    intentHash: varchar("intent_hash", { length: 64 }).notNull(),
    requestDigest: varchar("request_digest", { length: 64 }).notNull(),
    campaignId: uuid("campaign_id").notNull(),
    grantId: uuid("grant_id").notNull(),
    allocationId: uuid("allocation_id").notNull(),
    generation: bigint("generation", { mode: "bigint" }).notNull(),
    meter: varchar("meter", { length: 80 })
      .notNull()
      .default("advertising.campaigns"),
    capacityOperationId: uuid("capacity_operation_id").notNull(),
    reservationId: uuid("reservation_id"),
    openingHeaderId: uuid("opening_header_id"),
    openingEntryOrdinal: integer("opening_entry_ordinal"),
    expectedRevision: bigint("expected_revision", { mode: "bigint" }),
    expectedIntentGeneration: bigint("expected_intent_generation", {
      mode: "bigint",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(paritySql.raw("clock_timestamp()")),
    createdTransactionId: bigint("created_transaction_id", { mode: "bigint" })
      .notNull()
      .default(paritySql.raw("txid_current()")),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "advertising_campaign_capacity_requests_actor_id_fkey",
      columns: [t.actorId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "advertising_campaign_capacity_requests_pkey",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "advertising_campaign_capacity_requests_workspace_id_fkey",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "advertising_capacity_request_allocation_fk",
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
    parityCheck(
      "advertising_capacity_request_backing_ck",
      paritySql.raw(
        "((((reservation_id IS NOT NULL) AND (opening_header_id IS NULL) AND (opening_entry_ordinal IS NULL)) OR ((reservation_id IS NULL) AND (opening_header_id IS NOT NULL) AND (opening_entry_ordinal >= 0))) IS TRUE)",
      ),
    ),
    parityCheck(
      "advertising_capacity_request_generation_ck",
      paritySql.raw(
        "(((generation >= 1) AND (generation <= '9000000000000000'::bigint)) IS TRUE)",
      ),
    ),
    parityForeignKey({
      name: "advertising_capacity_request_generation_fk",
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
    parityForeignKey({
      name: "advertising_capacity_request_grant_fk",
      columns: [t.grantId, t.workspaceId],
      foreignColumns: [billingPilotGrants.id, billingPilotGrants.workspaceId],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "advertising_capacity_request_hash_ck",
      paritySql.raw(
        "((((octet_length(canonical_command) >= 2) AND (octet_length(canonical_command) <= 32768)) AND ((octet_length(canonical_intent) >= 2) AND (octet_length(canonical_intent) <= 32768)) AND ((request_digest)::text = encode(digest(convert_to(canonical_command, 'UTF8'::name), 'sha256'::text), 'hex'::text)) AND ((intent_hash)::text = encode(digest(convert_to(canonical_intent, 'UTF8'::name), 'sha256'::text), 'hex'::text))) IS TRUE)",
      ),
    ),
    parityUnique("advertising_capacity_request_identity_uq").on(
      t.workspaceId,
      t.actorId,
      t.operation,
      t.requestKey,
    ),
    parityCheck(
      "advertising_capacity_request_key_ck",
      paritySql.raw(
        "(((request_key)::text ~ '^[!-~]{16,128}$'::text) IS TRUE)",
      ),
    ),
    parityCheck(
      "advertising_capacity_request_meter_ck",
      paritySql.raw(
        "(((meter)::text = 'advertising.campaigns'::text) IS TRUE)",
      ),
    ),
    parityCheck(
      "advertising_capacity_request_operation_ck",
      paritySql.raw(
        "(((((operation)::text = 'advertising.campaign.create'::text) AND (expected_revision IS NULL) AND (expected_intent_generation IS NULL)) OR (((operation)::text = 'advertising.campaign.archive'::text) AND ((expected_revision >= 1) AND (expected_revision <= '8999999999999999'::bigint)) AND ((expected_intent_generation >= 1) AND (expected_intent_generation <= '8999999999999999'::bigint)))) IS TRUE)",
      ),
    ),
    parityForeignKey({
      name: "advertising_capacity_request_resource_fk",
      columns: [t.workspaceId, t.campaignId],
      foreignColumns: [
        advertisingCampaigns.workspaceId,
        advertisingCampaigns.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("advertising_capacity_request_scope_uq").on(
      t.workspaceId,
      t.id,
    ),
    parityIndex("advertising_capacity_requests_campaign_idx").on(
      t.workspaceId,
      t.campaignId,
      t.id,
    ),
  ],
);

export const advertisingCampaignCapacityReceipts = pgTable(
  "advertising_campaign_capacity_receipts",
  {
    id: uuid("id").notNull().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    requestId: uuid("request_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    previousRevision: bigint("previous_revision", { mode: "bigint" }),
    currentRevision: bigint("current_revision", { mode: "bigint" }).notNull(),
    effect: varchar("effect", { length: 16 }).notNull(),
    archiveBasis: jsonb("archive_basis"),
    result: jsonb("result").notNull(),
    resultHash: varchar("result_hash", { length: 64 }).notNull(),
    auditId: uuid("audit_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(paritySql.raw("clock_timestamp()")),
    createdTransactionId: bigint("created_transaction_id", { mode: "bigint" })
      .notNull()
      .default(paritySql.raw("txid_current()")),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "advertising_campaign_capacity_receipts_actor_id_fkey",
      columns: [t.actorId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "advertising_campaign_capacity_receipts_audit_id_fkey",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("advertising_campaign_capacity_receipts_audit_id_key").on(
      t.auditId,
    ),
    parityPrimaryKey({
      name: "advertising_campaign_capacity_receipts_pkey",
      columns: [t.id],
    }),
    parityUnique("advertising_campaign_capacity_receipts_request_id_key").on(
      t.requestId,
    ),
    parityForeignKey({
      name: "advertising_capacity_receipt_campaign_fk",
      columns: [t.workspaceId, t.campaignId],
      foreignColumns: [
        advertisingCampaigns.workspaceId,
        advertisingCampaigns.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "advertising_capacity_receipt_matrix_ck",
      paritySql.raw(
        "(((((effect)::text = 'create'::text) AND (previous_revision IS NULL) AND (current_revision = 1) AND (archive_basis IS NULL)) OR (((effect)::text = 'archive'::text) AND ((previous_revision >= 1) AND (previous_revision <= '8999999999999999'::bigint)) AND (current_revision = (previous_revision + 1)) AND (jsonb_typeof(archive_basis) = 'object'::text))) IS TRUE)",
      ),
    ),
    parityForeignKey({
      name: "advertising_capacity_receipt_request_fk",
      columns: [t.workspaceId, t.requestId],
      foreignColumns: [
        advertisingCampaignCapacityRequests.workspaceId,
        advertisingCampaignCapacityRequests.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "advertising_capacity_receipt_result_ck",
      paritySql.raw(
        "(((jsonb_typeof(result) = 'object'::text) AND ((result ->> 'id'::text) = (campaign_id)::text) AND (((result ->> 'revision'::text))::bigint = current_revision) AND ((result_hash)::text ~ '^[a-f0-9]{64}$'::text)) IS TRUE)",
      ),
    ),
    parityUnique("advertising_capacity_receipt_scope_uq").on(
      t.workspaceId,
      t.id,
    ),
    parityIndex("advertising_capacity_receipts_campaign_idx").on(
      t.workspaceId,
      t.campaignId,
      t.id,
    ),
  ],
);

export const advertisingAdSets = pgTable(
  "advertising_ad_sets",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    targeting: jsonb("targeting")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    placements: jsonb("placements")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "advertising_ad_sets_check",
      paritySql.raw(
        "starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at",
      ),
    ),
    parityCheck(
      "advertising_ad_sets_check1",
      paritySql.raw(
        "octet_length(targeting::text) <= 32768 AND octet_length(placements::text) <= 32768",
      ),
    ),
    parityCheck(
      "advertising_ad_sets_name_check",
      paritySql.raw("length(name::text) >= 1 AND length(name::text) <= 120"),
    ),
    parityPrimaryKey({ name: "advertising_ad_sets_pkey", columns: [t.id] }),
    parityForeignKey({
      name: "advertising_ad_sets_workspace_id_campaign_id_fkey",
      columns: [t.workspaceId, t.campaignId],
      foreignColumns: [
        advertisingCampaigns.workspaceId,
        advertisingCampaigns.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("advertising_ad_sets_workspace_id_campaign_id_id_key").on(
      t.workspaceId,
      t.campaignId,
      t.id,
    ),
    parityIndex("advertising_ad_sets_workspace_campaign_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("campaign_id"),
      paritySql.raw("id"),
    ),
  ],
);

export const advertisingAds = pgTable(
  "advertising_ads",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    adSetId: uuid("ad_set_id").notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    creativeReference: uuid("creative_reference"),
    creativeVersion: varchar("creative_version", { length: 128 }),
    providerImageHash: varchar("provider_image_hash", { length: 255 }),
    pageId: varchar("page_id", { length: 128 }),
    message: text("message"),
    destinationUrl: varchar("destination_url", { length: 2048 }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "advertising_ads_destination_url_check",
      paritySql.raw(
        "destination_url IS NULL OR destination_url::text ~ '^https://[^[:space:]]+$'::text",
      ),
    ),
    parityCheck(
      "advertising_ads_message_check",
      paritySql.raw("message IS NULL OR length(message) <= 10000"),
    ),
    parityCheck(
      "advertising_ads_name_check",
      paritySql.raw("length(name::text) >= 1 AND length(name::text) <= 120"),
    ),
    parityPrimaryKey({ name: "advertising_ads_pkey", columns: [t.id] }),
    parityForeignKey({
      name: "advertising_ads_workspace_id_campaign_id_ad_set_id_fkey",
      columns: [t.workspaceId, t.campaignId, t.adSetId],
      foreignColumns: [
        advertisingAdSets.workspaceId,
        advertisingAdSets.campaignId,
        advertisingAdSets.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique(
      "advertising_ads_workspace_id_campaign_id_ad_set_id_id_key",
    ).on(t.workspaceId, t.campaignId, t.adSetId, t.id),
    parityIndex("advertising_ads_workspace_campaign_set_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("campaign_id"),
      paritySql.raw("ad_set_id"),
      paritySql.raw("id"),
    ),
  ],
);

// Only the original command digest and identifiers survive later child edits.
// The two child references are deferred in SQL so a receipt can precede the
// insert it authorizes in the same transaction.
export const advertisingChildCreateReceipts = pgTable(
  "advertising_child_create_receipts",
  {
    workspaceId: uuid("workspace_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    operation: varchar("operation", { length: 16 }).notNull(),
    requestKey: varchar("request_key", { length: 128 }).notNull(),
    commandHash: varchar("command_hash", { length: 64 }).notNull(),
    campaignId: uuid("campaign_id").notNull(),
    adSetId: uuid("ad_set_id").notNull(),
    adId: uuid("ad_id"),
    expectedRevision: bigint("expected_revision", { mode: "number" }).notNull(),
    campaignRevisionAfterCreate: bigint("campaign_revision_after_create", {
      mode: "number",
    }).notNull(),
    auditId: uuid("audit_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(paritySql.raw("clock_timestamp()")),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "advertising_child_create_receipts_pkey",
      columns: [t.workspaceId, t.actorId, t.operation, t.requestKey],
    }),
    parityUnique("advertising_child_create_audit_uq").on(t.auditId),
    parityUnique("advertising_child_create_revision_uq").on(
      t.workspaceId,
      t.campaignId,
      t.expectedRevision,
    ),
    parityUnique("advertising_child_create_ad_uq").on(
      t.workspaceId,
      t.campaignId,
      t.adSetId,
      t.adId,
    ),
    parityUniqueIndex("advertising_child_create_set_uq")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("campaign_id"),
        paritySql.raw("ad_set_id"),
      )
      .where(paritySql.raw("ad_id IS NULL")),
    parityForeignKey({
      name: "advertising_child_create_actor_fk",
      columns: [t.actorId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "advertising_child_create_audit_fk",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "advertising_child_create_campaign_fk",
      columns: [t.workspaceId, t.campaignId],
      foreignColumns: [
        advertisingCampaigns.workspaceId,
        advertisingCampaigns.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "advertising_child_create_set_fk",
      columns: [t.workspaceId, t.campaignId, t.adSetId],
      foreignColumns: [
        advertisingAdSets.workspaceId,
        advertisingAdSets.campaignId,
        advertisingAdSets.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "advertising_child_create_ad_fk",
      columns: [t.workspaceId, t.campaignId, t.adSetId, t.adId],
      foreignColumns: [
        advertisingAds.workspaceId,
        advertisingAds.campaignId,
        advertisingAds.adSetId,
        advertisingAds.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "advertising_child_create_key_ck",
      paritySql.raw(`((request_key COLLATE "C") ~ '^[!-~]{16,128}$') IS TRUE`),
    ),
    parityCheck(
      "advertising_child_create_hash_ck",
      paritySql.raw(`((command_hash COLLATE "C") ~ '^[0-9a-f]{64}$') IS TRUE`),
    ),
    parityCheck(
      "advertising_child_create_operation_ck",
      paritySql.raw(
        "((operation = 'adset.create' AND ad_id IS NULL) OR (operation = 'ad.create' AND ad_id IS NOT NULL)) IS TRUE",
      ),
    ),
    parityCheck(
      "advertising_child_create_revision_ck",
      paritySql.raw(
        "(expected_revision BETWEEN 1 AND 8999999999999999 AND campaign_revision_after_create = expected_revision + 1) IS TRUE",
      ),
    ),
  ],
);

export const advertisingReviews = pgTable(
  "advertising_reviews",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    kind: varchar("kind", { length: 24 }).notNull().default("create_paused"),
    creationOperationId: uuid("creation_operation_id"),
    actorId: uuid("actor_id").notNull(),
    intentGeneration: bigint("intent_generation", { mode: "number" })
      .notNull()
      .default(1),
    campaignRevision: bigint("campaign_revision", { mode: "number" }).notNull(),
    canonicalSnapshot: jsonb("canonical_snapshot")
      .$type<Record<string, unknown>>()
      .notNull(),
    snapshotHash: varchar("snapshot_hash", { length: 64 }).notNull(),
    dependencyVersions: jsonb("dependency_versions")
      .$type<Record<string, unknown>>()
      .notNull(),
    providerInventory:
      jsonb("provider_inventory").$type<Record<string, unknown>>(),
    providerFingerprint: varchar("provider_fingerprint", { length: 64 }),
    providerObservedAt: timestamp("provider_observed_at", {
      withTimezone: true,
    }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "advertising_reviews_intent_generation_ck",
      paritySql.raw("intent_generation BETWEEN 1 AND 9000000000000000"),
    ),
    parityCheck(
      "advertising_reviews_campaign_revision_check",
      paritySql.raw("campaign_revision > 0"),
    ),
    parityCheck(
      "advertising_reviews_check",
      paritySql.raw(
        "kind::text = 'activate'::text AND creation_operation_id IS NOT NULL AND provider_inventory IS NOT NULL AND provider_fingerprint::text ~ '^[a-f0-9]{64}$'::text AND provider_observed_at IS NOT NULL OR kind::text = 'create_paused'::text",
      ),
    ),
    parityForeignKey({
      name: "advertising_reviews_creation_operation_fk",
      columns: [t.workspaceId, t.campaignId, t.creationOperationId],
      foreignColumns: [
        advertisingOperations.workspaceId,
        advertisingOperations.campaignId,
        advertisingOperations.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "advertising_reviews_kind_check",
      paritySql.raw(
        "kind::text = ANY (ARRAY['create_paused'::character varying, 'activate'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({ name: "advertising_reviews_pkey", columns: [t.id] }),
    parityCheck(
      "advertising_reviews_snapshot_hash_check",
      paritySql.raw("snapshot_hash::text ~ '^[a-f0-9]{64}$'::text"),
    ),
    parityForeignKey({
      name: "advertising_reviews_workspace_id_campaign_id_fkey",
      columns: [t.workspaceId, t.campaignId],
      foreignColumns: [
        advertisingCampaigns.workspaceId,
        advertisingCampaigns.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("advertising_reviews_workspace_id_campaign_id_id_key").on(
      t.workspaceId,
      t.campaignId,
      t.id,
    ),
    parityIndex("advertising_reviews_workspace_campaign_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("campaign_id"),
      paritySql.raw("expires_at DESC"),
    ),
  ],
);

export const advertisingOperations = pgTable(
  "advertising_operations",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    reviewId: uuid("review_id").notNull(),
    kind: varchar("kind", { length: 24 }).notNull().default("create_paused"),
    creationOperationId: uuid("creation_operation_id"),
    actorId: uuid("actor_id").notNull(),
    intentGeneration: bigint("intent_generation", { mode: "number" })
      .notNull()
      .default(1),
    requestKey: varchar("request_key", { length: 128 }).notNull(),
    requestHash: varchar("request_hash", { length: 64 }).notNull(),
    snapshot: jsonb("snapshot").$type<Record<string, unknown>>().notNull(),
    snapshotHash: varchar("snapshot_hash", { length: 64 }).notNull(),
    accountRevision: bigint("account_revision", { mode: "number" }).notNull(),
    connectionRevision: bigint("connection_revision", {
      mode: "number",
    }).notNull(),
    state: varchar("state", { length: 40 }).notNull(),
    fence: bigint("fence", { mode: "number" }).notNull().default(0),
    leaseOwner: varchar("lease_owner", { length: 128 }),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    dispatchStartedAt: timestamp("dispatch_started_at", { withTimezone: true }),
    outcome: jsonb("outcome").$type<Record<string, unknown>>(),
    safeError: varchar("safe_error", { length: 300 }),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    nextReconcileAt: timestamp("next_reconcile_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "advertising_operations_intent_generation_ck",
      paritySql.raw("intent_generation BETWEEN 1 AND 9000000000000000"),
    ),
    parityCheck(
      "advertising_operations_account_revision_check",
      paritySql.raw("account_revision > 0"),
    ),
    parityCheck(
      "advertising_operations_activation_requires_parent_check",
      paritySql.raw(
        "kind::text <> 'activate'::text OR creation_operation_id IS NOT NULL",
      ),
    ),
    parityCheck(
      "advertising_operations_connection_revision_check",
      paritySql.raw("connection_revision > 0"),
    ),
    parityForeignKey({
      name: "advertising_operations_creation_operation_fk",
      columns: [t.workspaceId, t.campaignId, t.creationOperationId],
      foreignColumns: [
        advertisingOperations.workspaceId,
        advertisingOperations.campaignId,
        advertisingOperations.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "advertising_operations_fence_check",
      paritySql.raw("fence >= 0"),
    ),
    parityCheck(
      "advertising_operations_kind_check",
      paritySql.raw(
        "kind::text = ANY (ARRAY['create_paused'::character varying, 'activate'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({ name: "advertising_operations_pkey", columns: [t.id] }),
    parityCheck(
      "advertising_operations_request_hash_check",
      paritySql.raw("request_hash::text ~ '^[a-f0-9]{64}$'::text"),
    ),
    parityCheck(
      "advertising_operations_snapshot_hash_check",
      paritySql.raw("snapshot_hash::text ~ '^[a-f0-9]{64}$'::text"),
    ),
    parityCheck(
      "advertising_operations_state_check",
      paritySql.raw(
        "state::text = ANY (ARRAY['queued'::character varying, 'running'::character varying, 'reconciliation_required'::character varying, 'accepted'::character varying, 'rejected'::character varying, 'manual_resolution_required'::character varying]::text[])",
      ),
    ),
    parityUnique(
      "advertising_operations_workspace_id_actor_id_request_key_key",
    ).on(t.workspaceId, t.actorId, t.requestKey),
    parityForeignKey({
      name: "advertising_operations_workspace_id_campaign_id_fkey",
      columns: [t.workspaceId, t.campaignId],
      foreignColumns: [
        advertisingCampaigns.workspaceId,
        advertisingCampaigns.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("advertising_operations_workspace_id_campaign_id_id_key").on(
      t.workspaceId,
      t.campaignId,
      t.id,
    ),
    parityForeignKey({
      name: "advertising_operations_workspace_id_campaign_id_review_id_fkey",
      columns: [t.workspaceId, t.campaignId, t.reviewId],
      foreignColumns: [
        advertisingReviews.workspaceId,
        advertisingReviews.campaignId,
        advertisingReviews.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("advertising_operations_workspace_id_id_key").on(
      t.workspaceId,
      t.id,
    ),
    parityUnique("advertising_operations_workspace_id_review_id_key").on(
      t.workspaceId,
      t.reviewId,
    ),
    parityUniqueIndex("advertising_operations_one_activation_per_campaign_uq")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("campaign_id"),
      )
      .where(
        paritySql.raw(
          "kind::text = 'activate'::text AND (state::text = ANY (ARRAY['queued'::character varying, 'running'::character varying, 'reconciliation_required'::character varying, 'manual_resolution_required'::character varying, 'accepted'::character varying]::text[]))",
        ),
      ),
    parityIndex("advertising_operations_workspace_claim_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("state"),
      paritySql.raw("next_reconcile_at"),
      paritySql.raw("created_at"),
      paritySql.raw("id"),
    ),
  ],
);

export const advertisingOperationSteps = pgTable(
  "advertising_operation_steps",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    operationId: uuid("operation_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    kind: varchar("kind", { length: 40 }).notNull(),
    stableProviderKey: varchar("stable_provider_key", {
      length: 255,
    }).notNull(),
    requestHash: varchar("request_hash", { length: 64 }).notNull(),
    request: jsonb("request").$type<Record<string, unknown>>().notNull(),
    state: varchar("state", { length: 20 }).notNull(),
    providerId: varchar("provider_id", { length: 255 }),
    parentProviderId: varchar("parent_provider_id", { length: 255 }),
    safeEvidence: jsonb("safe_evidence").$type<Record<string, unknown>>(),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    fence: bigint("fence", { mode: "number" }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),

    dispatchReservationId: uuid("dispatch_reservation_id"),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "advertising_operation_steps_dispatch_fk",
      columns: [
        t.workspaceId,
        t.operationId,
        t.ordinal,
        t.dispatchReservationId,
      ],
      foreignColumns: [
        advertisingDispatchReservations.workspaceId,
        advertisingDispatchReservations.operationId,
        advertisingDispatchReservations.stepOrdinal,
        advertisingDispatchReservations.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "advertising_operation_steps_fence_check",
      paritySql.raw("fence > 0"),
    ),
    parityCheck(
      "advertising_operation_steps_ordinal_check",
      paritySql.raw("ordinal >= 0"),
    ),
    parityPrimaryKey({
      name: "advertising_operation_steps_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "advertising_operation_steps_request_hash_check",
      paritySql.raw("request_hash::text ~ '^[a-f0-9]{64}$'::text"),
    ),
    parityCheck(
      "advertising_operation_steps_state_check",
      paritySql.raw(
        "state::text = ANY (ARRAY['prepared'::character varying, 'dispatching'::character varying, 'confirmed'::character varying, 'rejected'::character varying, 'unknown'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "advertising_operation_steps_workspace_id_operation_id_fkey",
      columns: [t.workspaceId, t.operationId],
      foreignColumns: [
        advertisingOperations.workspaceId,
        advertisingOperations.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique(
      "advertising_operation_steps_workspace_id_operation_id_ordin_key",
    ).on(t.workspaceId, t.operationId, t.ordinal),
    parityIndex("advertising_operation_steps_workspace_operation_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("operation_id"),
      paritySql.raw("ordinal"),
    ),
  ],
);

export const advertisingRemoteObjects = pgTable(
  "advertising_remote_objects",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    accountId: uuid("account_id").notNull(),
    operationId: uuid("operation_id").notNull(),
    localKind: varchar("local_kind", { length: 32 }).notNull(),
    localId: uuid("local_id").notNull(),
    provider: varchar("provider", { length: 32 }).notNull(),
    externalId: varchar("external_id", { length: 255 }).notNull(),
    parentExternalId: varchar("parent_external_id", { length: 255 }),
    deliveryStatus: varchar("delivery_status", { length: 40 }),
    statusObservedAt: timestamp("status_observed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "advertising_remote_objects_local_kind_check",
      paritySql.raw(
        "local_kind::text = ANY (ARRAY['campaign'::character varying, 'ad_set'::character varying, 'ad_creative'::character varying, 'ad'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "advertising_remote_objects_pkey",
      columns: [t.id],
    }),
    parityUnique(
      "advertising_remote_objects_provider_account_id_external_id_key",
    ).on(t.provider, t.accountId, t.externalId),
    parityCheck(
      "advertising_remote_objects_provider_check",
      paritySql.raw("provider::text = 'meta'::text"),
    ),
    parityForeignKey({
      name: "advertising_remote_objects_workspace_id_account_id_fkey",
      columns: [t.workspaceId, t.accountId],
      foreignColumns: [advertisingAccounts.workspaceId, advertisingAccounts.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "advertising_remote_objects_workspace_id_operation_id_fkey",
      columns: [t.workspaceId, t.operationId],
      foreignColumns: [
        advertisingOperations.workspaceId,
        advertisingOperations.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityIndex("advertising_remote_objects_workspace_account_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("account_id"),
      paritySql.raw("local_kind"),
      paritySql.raw("local_id"),
    ),
  ],
);

export const advertisingOauthStates = pgTable(
  "advertising_oauth_states",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    initiatingSessionHash: varchar("initiating_session_hash", {
      length: 64,
    }).notNull(),
    stateHash: varchar("state_hash", { length: 64 }).notNull(),
    flowMode: varchar("flow_mode", { length: 32 }).notNull(),
    provider: varchar("provider", { length: 32 }).notNull(),
    redirectKey: varchar("redirect_key", { length: 64 }).notNull(),
    redirectUri: varchar("redirect_uri", { length: 2048 }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    consumedStatus: varchar("consumed_status", { length: 32 }),
    createdAt: createdAt(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "advertising_oauth_states_flow_mode_check",
      paritySql.raw("flow_mode::text = 'confidential_code'::text"),
    ),
    parityCheck(
      "advertising_oauth_states_initiating_session_hash_check",
      paritySql.raw("initiating_session_hash::text ~ '^[a-f0-9]{64}$'::text"),
    ),
    parityPrimaryKey({
      name: "advertising_oauth_states_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "advertising_oauth_states_provider_check",
      paritySql.raw("provider::text = 'meta'::text"),
    ),
    parityCheck(
      "advertising_oauth_states_state_hash_check",
      paritySql.raw("state_hash::text ~ '^[a-f0-9]{64}$'::text"),
    ),
    parityUnique("advertising_oauth_states_state_hash_key").on(t.stateHash),
    parityIndex("advertising_oauth_states_workspace_expires_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("expires_at"),
    ),
  ],
);

export const advertisingAccountSelections = pgTable(
  "advertising_account_selections",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    initiatingSessionHash: varchar("initiating_session_hash", {
      length: 64,
    }).notNull(),
    selectionHash: varchar("selection_hash", { length: 64 }).notNull(),
    provider: varchar("provider", { length: 32 }).notNull(),
    externalAccountId: varchar("external_account_id", {
      length: 128,
    }).notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    minorUnitExponent: integer("minor_unit_exponent").notNull(),
    providerTimezone: varchar("provider_timezone", { length: 128 }).notNull(),
    accountStatus: integer("account_status").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "advertising_account_selections_currency_check",
      paritySql.raw("currency::text ~ '^[A-Z]{3}$'::text"),
    ),
    parityCheck(
      "advertising_account_selections_initiating_session_hash_check",
      paritySql.raw("initiating_session_hash::text ~ '^[a-f0-9]{64}$'::text"),
    ),
    parityCheck(
      "advertising_account_selections_minor_unit_exponent_check",
      paritySql.raw("minor_unit_exponent >= 0 AND minor_unit_exponent <= 4"),
    ),
    parityPrimaryKey({
      name: "advertising_account_selections_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "advertising_account_selections_provider_check",
      paritySql.raw("provider::text = 'meta'::text"),
    ),
    parityCheck(
      "advertising_account_selections_selection_hash_check",
      paritySql.raw("selection_hash::text ~ '^[a-f0-9]{64}$'::text"),
    ),
    parityUnique("advertising_account_selections_selection_hash_key").on(
      t.selectionHash,
    ),
    parityForeignKey({
      name: "advertising_account_selections_workspace_id_connection_id_fkey",
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [
        advertisingConnections.workspaceId,
        advertisingConnections.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityIndex("advertising_account_selections_workspace_expiry_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("expires_at"),
    ),
  ],
);

export const advertisingAuditEvents = pgTable(
  "advertising_audit_events",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    actorId: uuid("actor_id"),
    operationId: uuid("operation_id"),
    campaignId: uuid("campaign_id"),
    eventType: varchar("event_type", { length: 80 }).notNull(),
    revision: bigint("revision", { mode: "number" }),
    fence: bigint("fence", { mode: "number" }),
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: createdAt(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "advertising_audit_events_pkey",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "advertising_audit_events_workspace_id_campaign_id_fkey",
      columns: [t.workspaceId, t.campaignId],
      foreignColumns: [
        advertisingCampaigns.workspaceId,
        advertisingCampaigns.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "advertising_audit_events_workspace_id_operation_id_fkey",
      columns: [t.workspaceId, t.operationId],
      foreignColumns: [
        advertisingOperations.workspaceId,
        advertisingOperations.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityIndex("advertising_audit_events_workspace_created_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("created_at DESC"),
      paritySql.raw("id"),
    ),
  ],
);

/** Immutable local-cancellation decision. This records no remote stop proof. */
export const advertisingLocalCancellations = pgTable(
  "advertising_local_cancellations",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    expectedRevision: bigint("expected_revision", { mode: "number" }).notNull(),
    expectedIntentGeneration: bigint("expected_intent_generation", {
      mode: "number",
    }).notNull(),
    revision: bigint("revision", { mode: "number" }).notNull(),
    intentGeneration: bigint("intent_generation", { mode: "number" }).notNull(),
    remoteStopRequired: boolean("remote_stop_required").notNull(),
    auditId: uuid("audit_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(paritySql`clock_timestamp()`),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "advertising_local_cancellations_pkey",
      columns: [t.id],
    }),
    parityUnique("advertising_local_cancellations_campaign_uq").on(
      t.workspaceId,
      t.campaignId,
    ),
    parityUnique("advertising_local_cancellations_scope_uq").on(
      t.id,
      t.workspaceId,
      t.campaignId,
    ),
    parityCheck(
      "advertising_local_cancellations_version_ck",
      paritySql.raw(
        "expected_revision BETWEEN 1 AND 8999999999999999 AND revision=expected_revision+1 AND expected_intent_generation BETWEEN 1 AND 8999999999999999 AND intent_generation=expected_intent_generation+1",
      ),
    ),
    parityForeignKey({
      name: "advertising_local_cancellations_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    }).onDelete("restrict"),
    parityForeignKey({
      name: "advertising_local_cancellations_campaign_fk",
      columns: [t.workspaceId, t.campaignId],
      foreignColumns: [
        advertisingCampaigns.workspaceId,
        advertisingCampaigns.id,
      ],
    }).onDelete("restrict"),
    parityForeignKey({
      name: "advertising_local_cancellations_actor_fk",
      columns: [t.actorId],
      foreignColumns: [users.id],
    }).onDelete("restrict"),
    parityForeignKey({
      name: "advertising_local_cancellations_audit_fk",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    }).onDelete("restrict"),
  ],
);
export const advertisingCancelRequests = pgTable(
  "advertising_cancel_requests",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    requestKey: varchar("request_key", { length: 128 }).notNull(),
    requestHash: varchar("request_hash", { length: 64 }).notNull(),
    cancellationId: uuid("cancellation_id").notNull(),
    auditId: uuid("audit_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(paritySql`clock_timestamp()`),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "advertising_cancel_requests_pkey",
      columns: [t.id],
    }),
    parityUnique("advertising_cancel_requests_key_uq").on(
      t.workspaceId,
      t.actorId,
      t.requestKey,
    ),
    parityCheck(
      "advertising_cancel_requests_key_ck",
      paritySql.raw(
        "length(request_key) BETWEEN 16 AND 128 AND request_key !~ '[^!-~]'",
      ),
    ),
    parityCheck(
      "advertising_cancel_requests_hash_ck",
      paritySql.raw("request_hash ~ '^[a-f0-9]{64}$'"),
    ),
    parityForeignKey({
      name: "advertising_cancel_requests_cancellation_fk",
      columns: [t.cancellationId, t.workspaceId, t.campaignId],
      foreignColumns: [
        advertisingLocalCancellations.id,
        advertisingLocalCancellations.workspaceId,
        advertisingLocalCancellations.campaignId,
      ],
    }).onDelete("restrict"),
    parityForeignKey({
      name: "advertising_cancel_requests_actor_fk",
      columns: [t.actorId],
      foreignColumns: [users.id],
    }).onDelete("restrict"),
    parityForeignKey({
      name: "advertising_cancel_requests_audit_fk",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    }).onDelete("restrict"),
  ],
);

export const advertisingMetricsMetadataEvidence = pgTable(
  "advertising_metrics_metadata_evidence",
  {
    id: uuid("id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    accountId: uuid("account_id").notNull(),
    accountRevision: bigint("account_revision", { mode: "number" }).notNull(),
    connectionId: uuid("connection_id").notNull(),
    connectionRevision: bigint("connection_revision", {
      mode: "number",
    }).notNull(),
    connectionSubjectHash: text("connection_subject_hash").notNull(),
    initiatorUserId: uuid("initiator_user_id").notNull(),
    credentialFingerprint: text("credential_fingerprint").notNull(),
    externalAccountId: text("external_account_id").notNull(),
    apiVersion: text("api_version").notNull(),
    availability: text("availability").notNull(),
    reason: text("reason"),
    httpStatus: integer("http_status").notNull(),
    providerStatus: integer("provider_status"),
    reportingTimeZone: text("reporting_time_zone"),
    currency: text("currency"),
    responseHash: text("response_hash").notNull(),
    auditId: uuid("audit_id").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
    creationTransactionId: bigint("creation_transaction_id", { mode: "bigint" })
      .notNull()
      .default(paritySql`txid_current()`),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "advertising_metrics_metadata_evidence_pkey",
      columns: [t.id],
    }),
    parityUnique("ads_metrics_metadata_current_uq").on(
      t.workspaceId,
      t.accountId,
      t.accountRevision,
    ),
    parityUnique("ads_metrics_metadata_audit_uq").on(t.auditId),
    parityCheck(
      "ads_metrics_metadata_bounds_ck",
      paritySql.raw(
        "(account_revision BETWEEN 2 AND 9000000000000000 AND connection_revision BETWEEN 1 AND 9000000000000000 AND connection_subject_hash ~ '^[0-9a-f]{64}$' AND credential_fingerprint ~ '^[0-9a-f]{64}$' AND response_hash ~ '^[0-9a-f]{64}$' AND external_account_id ~ '^(act_)?[0-9]+$' AND api_version='v26.0') IS TRUE",
      ),
    ),
    parityCheck(
      "ads_metrics_metadata_state_ck",
      paritySql.raw(
        "((availability='available' AND reason IS NULL AND http_status=200 AND provider_status=1 AND length(reporting_time_zone) BETWEEN 1 AND 128 AND reporting_time_zone ~ '^[A-Za-z][A-Za-z0-9._+-]*(/[A-Za-z0-9._+-]+)*$' AND currency ~ '^[A-Z]{3}$') OR (availability='unavailable' AND reason='account_unavailable' AND http_status=200 AND provider_status>=0 AND provider_status<>1 AND length(reporting_time_zone) BETWEEN 1 AND 128 AND reporting_time_zone ~ '^[A-Za-z][A-Za-z0-9._+-]*(/[A-Za-z0-9._+-]+)*$' AND currency ~ '^[A-Z]{3}$') OR (availability='unavailable' AND reason='provider_rejected' AND http_status IN(401,403) AND provider_status IS NULL AND reporting_time_zone IS NULL AND currency IS NULL)) IS TRUE",
      ),
    ),
    parityForeignKey({
      name: "ads_metrics_metadata_workspace_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "ads_metrics_metadata_account_fk",
      columns: [t.workspaceId, t.accountId],
      foreignColumns: [advertisingAccounts.workspaceId, advertisingAccounts.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "ads_metrics_metadata_connection_fk",
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [
        advertisingConnections.workspaceId,
        advertisingConnections.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "ads_metrics_metadata_initiator_fk",
      columns: [t.initiatorUserId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "ads_metrics_metadata_audit_fk",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
  ],
);

// New Advertising31 declarations: callbacks are mechanically derived from the exact native candidate catalog.

export const advertisingStopReviews = pgTable(
  "advertising_stop_reviews",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    campaignRevision: bigint("campaign_revision", { mode: "number" }).notNull(),
    intentGeneration: bigint("intent_generation", { mode: "number" }).notNull(),
    connectionId: uuid("connection_id").notNull(),
    connectionRevision: bigint("connection_revision", {
      mode: "number",
    }).notNull(),
    accountId: uuid("account_id").notNull(),
    accountRevision: bigint("account_revision", { mode: "number" }).notNull(),
    remoteAccountId: varchar("remote_account_id", { length: 64 }).notNull(),
    remoteCampaignId: varchar("remote_campaign_id", { length: 64 }).notNull(),
    reviewHash: varchar("review_hash", { length: 64 }).notNull(),
    configuredStatus: varchar("configured_status", { length: 24 }).notNull(),
    dispatchSnapshotHash: varchar("dispatch_snapshot_hash", {
      length: 64,
    }).notNull(),
    originalsQuiescentAtReview: boolean(
      "originals_quiescent_at_review",
    ).notNull(),
    readBoundaryAt: timestamp("read_boundary_at", {
      withTimezone: true,
    }).notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedStopId: uuid("consumed_stop_id"),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    auditId: uuid("audit_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "advertising_stop_reviews_account_fk",
      columns: [t.workspaceId, t.accountId],
      foreignColumns: [advertisingAccounts.workspaceId, advertisingAccounts.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "advertising_stop_reviews_actor_id_fkey",
      columns: [t.actorId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "advertising_stop_reviews_audit_id_fkey",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "advertising_stop_reviews_campaign_fk",
      columns: [t.workspaceId, t.campaignId],
      foreignColumns: [
        advertisingCampaigns.workspaceId,
        advertisingCampaigns.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "advertising_stop_reviews_configured_status_check",
      paritySql.raw(
        "configured_status::text = ANY (ARRAY['PAUSED'::character varying, 'ACTIVE'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "advertising_stop_reviews_connection_fk",
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [
        advertisingConnections.workspaceId,
        advertisingConnections.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "advertising_stop_reviews_consumed_ck",
      paritySql.raw("(consumed_stop_id IS NULL) = (consumed_at IS NULL)"),
    ),
    parityForeignKey({
      name: "advertising_stop_reviews_consumed_fk",
      columns: [t.workspaceId, t.campaignId, t.consumedStopId],
      foreignColumns: [
        advertisingStopIntents.workspaceId,
        advertisingStopIntents.campaignId,
        advertisingStopIntents.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "advertising_stop_reviews_dispatch_snapshot_hash_check",
      paritySql.raw("dispatch_snapshot_hash::text ~ '^[a-f0-9]{64}$'::text"),
    ),
    parityCheck(
      "advertising_stop_reviews_freshness_ck",
      paritySql.raw(
        "observed_at <= created_at AND observed_at >= (created_at - '00:01:00'::interval) AND expires_at = (created_at + '00:10:00'::interval)",
      ),
    ),
    parityCheck(
      "advertising_stop_reviews_hash_ck",
      paritySql.raw("review_hash::text ~ '^[a-f0-9]{64}$'::text"),
    ),
    parityPrimaryKey({
      name: "advertising_stop_reviews_pkey",
      columns: [t.id],
    }),
    parityUnique("advertising_stop_reviews_scope_uq").on(
      t.workspaceId,
      t.campaignId,
      t.id,
    ),
    parityCheck(
      "advertising_stop_reviews_target_ck",
      paritySql.raw(
        "remote_account_id::text ~ '^act_[1-9][0-9]{0,59}$'::text AND remote_campaign_id::text ~ '^[1-9][0-9]{0,63}$'::text",
      ),
    ),
    parityCheck(
      "advertising_stop_reviews_version_ck",
      paritySql.raw(
        "campaign_revision >= 1 AND campaign_revision <= '9000000000000000'::bigint AND intent_generation >= 1 AND intent_generation <= '9000000000000000'::bigint AND connection_revision > 0 AND account_revision > 0",
      ),
    ),
  ],
);

export const advertisingStopIntents = pgTable(
  "advertising_stop_intents",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    reviewId: uuid("review_id").notNull(),
    supersedesId: uuid("supersedes_id"),
    expectedRevision: bigint("expected_revision", { mode: "number" }).notNull(),
    expectedIntentGeneration: bigint("expected_intent_generation", {
      mode: "number",
    }).notNull(),
    revision: bigint("revision", { mode: "number" }).notNull(),
    intentGeneration: bigint("intent_generation", { mode: "number" }).notNull(),
    connectionId: uuid("connection_id").notNull(),
    connectionRevision: bigint("connection_revision", {
      mode: "number",
    }).notNull(),
    accountId: uuid("account_id").notNull(),
    accountRevision: bigint("account_revision", { mode: "number" }).notNull(),
    remoteAccountId: varchar("remote_account_id", { length: 64 }).notNull(),
    remoteCampaignId: varchar("remote_campaign_id", { length: 64 }).notNull(),
    state: varchar("state", { length: 40 }).default("requested").notNull(),
    fence: bigint("fence", { mode: "number" }).default(0).notNull(),
    leaseOwner: varchar("lease_owner", { length: 128 }),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    auditId: uuid("audit_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .default(paritySql.raw("clock_timestamp()"))
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .default(paritySql.raw("clock_timestamp()"))
      .notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "advertising_stop_intents_account_fk",
      columns: [t.workspaceId, t.accountId],
      foreignColumns: [advertisingAccounts.workspaceId, advertisingAccounts.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "advertising_stop_intents_actor_id_fkey",
      columns: [t.actorId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "advertising_stop_intents_audit_id_fkey",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "advertising_stop_intents_campaign_fk",
      columns: [t.workspaceId, t.campaignId],
      foreignColumns: [
        advertisingCampaigns.workspaceId,
        advertisingCampaigns.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "advertising_stop_intents_connection_fk",
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [
        advertisingConnections.workspaceId,
        advertisingConnections.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("advertising_stop_intents_generation_uq").on(
      t.workspaceId,
      t.campaignId,
      t.intentGeneration,
    ),
    parityCheck(
      "advertising_stop_intents_lease_ck",
      paritySql.raw("(lease_owner IS NULL) = (lease_expires_at IS NULL)"),
    ),
    parityPrimaryKey({
      name: "advertising_stop_intents_pkey",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "advertising_stop_intents_review_fk",
      columns: [t.workspaceId, t.campaignId, t.reviewId],
      foreignColumns: [
        advertisingStopReviews.workspaceId,
        advertisingStopReviews.campaignId,
        advertisingStopReviews.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("advertising_stop_intents_review_uq").on(t.reviewId),
    parityUnique("advertising_stop_intents_scope_uq").on(
      t.workspaceId,
      t.campaignId,
      t.id,
    ),
    parityCheck(
      "advertising_stop_intents_state_ck",
      paritySql.raw(
        "state::text = ANY (ARRAY['requested'::character varying, 'reserved'::character varying, 'reconciling'::character varying, 'configured_paused_observed'::character varying, 'manual_resolution_required'::character varying, 'superseded'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "advertising_stop_intents_supersedes_fk",
      columns: [t.workspaceId, t.campaignId, t.supersedesId],
      foreignColumns: [
        advertisingStopIntents.workspaceId,
        advertisingStopIntents.campaignId,
        advertisingStopIntents.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "advertising_stop_intents_target_ck",
      paritySql.raw(
        "remote_account_id::text ~ '^act_[1-9][0-9]{0,59}$'::text AND remote_campaign_id::text ~ '^[1-9][0-9]{0,63}$'::text",
      ),
    ),
    parityUnique("advertising_stop_intents_target_uq").on(
      t.workspaceId,
      t.campaignId,
      t.id,
      t.remoteAccountId,
      t.remoteCampaignId,
    ),
    parityCheck(
      "advertising_stop_intents_version_ck",
      paritySql.raw(
        "expected_revision >= 1 AND expected_revision <= '8999999999999999'::bigint AND revision = (expected_revision + 1) AND expected_intent_generation >= 1 AND expected_intent_generation <= '8999999999999999'::bigint AND intent_generation = (expected_intent_generation + 1) AND connection_revision > 0 AND account_revision > 0 AND fence >= 0",
      ),
    ),
    parityUniqueIndex("advertising_stop_intents_unresolved_uq")
      .using(
        "btree",
        paritySql.raw("workspace_id"),
        paritySql.raw("campaign_id"),
      )
      .where(
        paritySql.raw(
          "state::text = ANY (ARRAY['requested'::character varying, 'reserved'::character varying, 'reconciling'::character varying, 'manual_resolution_required'::character varying]::text[])",
        ),
      ),
  ],
);

export const advertisingStopRequests = pgTable(
  "advertising_stop_requests",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    requestKey: varchar("request_key", { length: 128 }).notNull(),
    requestHash: varchar("request_hash", { length: 64 }).notNull(),
    stopId: uuid("stop_id").notNull(),
    auditId: uuid("audit_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .default(paritySql.raw("clock_timestamp()"))
      .notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "advertising_stop_requests_actor_id_fkey",
      columns: [t.actorId],
      foreignColumns: [users.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityForeignKey({
      name: "advertising_stop_requests_audit_id_fkey",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "advertising_stop_requests_hash_ck",
      paritySql.raw("request_hash::text ~ '^[a-f0-9]{64}$'::text"),
    ),
    parityForeignKey({
      name: "advertising_stop_requests_intent_fk",
      columns: [t.workspaceId, t.campaignId, t.stopId],
      foreignColumns: [
        advertisingStopIntents.workspaceId,
        advertisingStopIntents.campaignId,
        advertisingStopIntents.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "advertising_stop_requests_key_ck",
      paritySql.raw(
        "length(request_key::text) >= 16 AND length(request_key::text) <= 128 AND request_key::text !~ '[^!-~]'::text",
      ),
    ),
    parityUnique("advertising_stop_requests_key_uq").on(
      t.workspaceId,
      t.actorId,
      t.requestKey,
    ),
    parityPrimaryKey({
      name: "advertising_stop_requests_pkey",
      columns: [t.id],
    }),
  ],
);

export const advertisingDispatchReservations = pgTable(
  "advertising_dispatch_reservations",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    sourceKind: varchar("source_kind", { length: 16 }).notNull(),
    operationId: uuid("operation_id"),
    stepOrdinal: integer("step_ordinal"),
    stopId: uuid("stop_id"),
    intentGeneration: bigint("intent_generation", { mode: "number" }).notNull(),
    fence: bigint("fence", { mode: "number" }).notNull(),
    requestHash: varchar("request_hash", { length: 64 }).notNull(),
    workerId: varchar("worker_id", { length: 128 }).notNull(),
    tokenHash: varchar("token_hash", { length: 64 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .default(paritySql.raw("clock_timestamp()"))
      .notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "advertising_dispatch_reservations_campaign_fk",
      columns: [t.workspaceId, t.campaignId],
      foreignColumns: [
        advertisingCampaigns.workspaceId,
        advertisingCampaigns.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "advertising_dispatch_reservations_hash_ck",
      paritySql.raw(
        "request_hash::text ~ '^[a-f0-9]{64}$'::text AND token_hash::text ~ '^[a-f0-9]{64}$'::text",
      ),
    ),
    parityForeignKey({
      name: "advertising_dispatch_reservations_operation_fk",
      columns: [t.workspaceId, t.campaignId, t.operationId],
      foreignColumns: [
        advertisingOperations.workspaceId,
        advertisingOperations.campaignId,
        advertisingOperations.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("advertising_dispatch_reservations_operation_uq").on(
      t.workspaceId,
      t.operationId,
      t.stepOrdinal,
      t.fence,
    ),
    parityPrimaryKey({
      name: "advertising_dispatch_reservations_pkey",
      columns: [t.id],
    }),
    parityUnique("advertising_dispatch_reservations_scope_uq").on(
      t.workspaceId,
      t.campaignId,
      t.id,
    ),
    parityCheck(
      "advertising_dispatch_reservations_source_ck",
      paritySql.raw(
        "source_kind::text = 'operation'::text AND operation_id IS NOT NULL AND step_ordinal IS NOT NULL AND step_ordinal >= 0 AND stop_id IS NULL OR source_kind::text = 'pause'::text AND operation_id IS NULL AND step_ordinal IS NULL AND stop_id IS NOT NULL",
      ),
    ),
    parityForeignKey({
      name: "advertising_dispatch_reservations_step_fk",
      columns: [t.workspaceId, t.operationId, t.stepOrdinal],
      foreignColumns: [
        advertisingOperationSteps.workspaceId,
        advertisingOperationSteps.operationId,
        advertisingOperationSteps.ordinal,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("advertising_dispatch_reservations_step_identity_uq").on(
      t.workspaceId,
      t.operationId,
      t.stepOrdinal,
      t.id,
    ),
    parityForeignKey({
      name: "advertising_dispatch_reservations_stop_fk",
      columns: [t.workspaceId, t.campaignId, t.stopId],
      foreignColumns: [
        advertisingStopIntents.workspaceId,
        advertisingStopIntents.campaignId,
        advertisingStopIntents.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("advertising_dispatch_reservations_stop_uq").on(t.stopId),
    parityCheck(
      "advertising_dispatch_reservations_version_ck",
      paritySql.raw(
        "intent_generation >= 1 AND intent_generation <= '9000000000000000'::bigint AND fence > 0",
      ),
    ),
    parityCheck(
      "advertising_dispatch_reservations_worker_ck",
      paritySql.raw(
        "length(worker_id::text) >= 1 AND length(worker_id::text) <= 128",
      ),
    ),
  ],
);

export const advertisingDispatchTerminalReceipts = pgTable(
  "advertising_dispatch_terminal_receipts",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    reservationId: uuid("reservation_id").notNull(),
    outcome: varchar("outcome", { length: 32 }).notNull(),
    resultHash: varchar("result_hash", { length: 64 }).notNull(),
    providerId: varchar("provider_id", { length: 255 }),
    parentProviderId: varchar("parent_provider_id", { length: 255 }),
    providerStatus: varchar("provider_status", { length: 40 }),
    safeError: varchar("safe_error", { length: 300 }),
    auditId: uuid("audit_id").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .default(paritySql.raw("clock_timestamp()"))
      .notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "advertising_dispatch_terminal_receipts_audit_id_fkey",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "advertising_dispatch_terminal_receipts_hash_ck",
      paritySql.raw("result_hash::text ~ '^[a-f0-9]{64}$'::text"),
    ),
    parityCheck(
      "advertising_dispatch_terminal_receipts_outcome_ck",
      paritySql.raw(
        "outcome::text = ANY (ARRAY['confirmed_response'::character varying, 'definitive_no_effect'::character varying, 'unknown'::character varying]::text[])",
      ),
    ),
    parityPrimaryKey({
      name: "advertising_dispatch_terminal_receipts_pkey",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "advertising_dispatch_terminal_receipts_reservation_fk",
      columns: [t.workspaceId, t.campaignId, t.reservationId],
      foreignColumns: [
        advertisingDispatchReservations.workspaceId,
        advertisingDispatchReservations.campaignId,
        advertisingDispatchReservations.id,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityUnique("advertising_dispatch_terminal_receipts_reservation_uq").on(
      t.reservationId,
    ),
    parityUnique("advertising_dispatch_terminal_receipts_scope_uq").on(
      t.workspaceId,
      t.campaignId,
      t.id,
    ),
  ],
);

export const advertisingStopObservations = pgTable(
  "advertising_stop_observations",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    stopId: uuid("stop_id").notNull(),
    remoteAccountId: varchar("remote_account_id", { length: 64 }).notNull(),
    remoteCampaignId: varchar("remote_campaign_id", { length: 64 }).notNull(),
    configuredStatus: varchar("configured_status", { length: 24 }),
    providerObservedAt: timestamp("provider_observed_at", {
      withTimezone: true,
    }),
    fence: bigint("fence", { mode: "number" }).notNull(),
    readStartedAt: timestamp("read_started_at", {
      withTimezone: true,
    }).notNull(),
    authoritative: boolean("authoritative").notNull(),
    dispatchSnapshotHash: varchar("dispatch_snapshot_hash", {
      length: 64,
    }).notNull(),
    auditId: uuid("audit_id").notNull(),
    originalDispatchesQuiescent: boolean(
      "original_dispatches_quiescent",
    ).notNull(),
    quiescenceCheckedAt: timestamp("quiescence_checked_at", {
      withTimezone: true,
    }),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .default(paritySql.raw("clock_timestamp()"))
      .notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "advertising_stop_observations_audit_id_fkey",
      columns: [t.auditId],
      foreignColumns: [identityAuditEvents.id],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    parityCheck(
      "advertising_stop_observations_fence_ck",
      paritySql.raw(
        "fence > 0 AND fence <= '9000000000000000'::bigint AND observed_at >= read_started_at AND (authoritative OR NOT original_dispatches_quiescent)",
      ),
    ),
    parityPrimaryKey({
      name: "advertising_stop_observations_pkey",
      columns: [t.id],
    }),
    parityCheck(
      "advertising_stop_observations_quiescence_ck",
      paritySql.raw(
        "original_dispatches_quiescent AND quiescence_checked_at IS NOT NULL AND observed_at > quiescence_checked_at OR NOT original_dispatches_quiescent AND quiescence_checked_at IS NULL",
      ),
    ),
    parityCheck(
      "advertising_stop_observations_snapshot_ck",
      paritySql.raw("dispatch_snapshot_hash::text ~ '^[a-f0-9]{64}$'::text"),
    ),
    parityCheck(
      "advertising_stop_observations_status_ck",
      paritySql.raw(
        "configured_status IS NULL AND provider_observed_at IS NULL OR (configured_status::text = ANY (ARRAY['PAUSED'::character varying, 'ACTIVE'::character varying]::text[])) AND provider_observed_at IS NOT NULL",
      ),
    ),
    parityForeignKey({
      name: "advertising_stop_observations_stop_fk",
      columns: [
        t.workspaceId,
        t.campaignId,
        t.stopId,
        t.remoteAccountId,
        t.remoteCampaignId,
      ],
      foreignColumns: [
        advertisingStopIntents.workspaceId,
        advertisingStopIntents.campaignId,
        advertisingStopIntents.id,
        advertisingStopIntents.remoteAccountId,
        advertisingStopIntents.remoteCampaignId,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
  ],
);
