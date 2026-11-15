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
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "advertising_campaigns_intent_generation_ck",
      paritySql.raw("intent_generation BETWEEN 1 AND 9000000000000000"),
    ),
    parityCheck(
      "advertising_campaigns_cancellation_ck",
      paritySql.raw(
        "(cancellation_state='none' AND cancelled_at IS NULL AND NOT remote_stop_required) OR (cancellation_state='local_cancelled' AND cancelled_at IS NOT NULL)",
      ),
    ),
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
  },
  (t): ParityExtraConfig[] => [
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
