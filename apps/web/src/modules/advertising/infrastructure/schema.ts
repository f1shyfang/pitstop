import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).defaultNow().notNull();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).defaultNow().notNull();

export const advertisingConnections = pgTable(
  "advertising_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    provider: varchar("provider", { length: 32 }).notNull(),
    providerSubject: varchar("provider_connection_subject", {
      length: 255,
    }).notNull(),
    secretRef: text("secret_ref"),
    credentialActorId: uuid("credential_actor_id").notNull(),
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
  (t) => [
    unique("advertising_connections_workspace_id_id_uq").on(
      t.workspaceId,
      t.id,
    ),
    unique("advertising_connections_provider_subject_uq").on(
      t.provider,
      t.providerSubject,
    ),
    index("advertising_connections_workspace_idx").on(t.workspaceId, t.state),
  ],
);

export const advertisingAccounts = pgTable(
  "advertising_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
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
  (t) => [
    unique("advertising_accounts_workspace_id_id_uq").on(t.workspaceId, t.id),
    unique("advertising_accounts_provider_external_uq").on(
      t.provider,
      t.externalAccountId,
    ),
    unique("advertising_accounts_workspace_connection_external_uq").on(
      t.workspaceId,
      t.connectionId,
      t.externalAccountId,
    ),
    index("advertising_accounts_workspace_idx").on(t.workspaceId, t.state),
  ],
);

export const advertisingCampaigns = pgTable(
  "advertising_campaigns",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    accountId: uuid("account_id"),
    planningReference: uuid("planning_reference"),
    planningVersion: varchar("planning_version", { length: 128 }),
    name: varchar("name", { length: 120 }).notNull(),
    objective: varchar("objective", { length: 80 }),
    lifecycle: varchar("lifecycle", { length: 32 }).notNull().default("draft"),
    revision: bigint("revision", { mode: "number" }).notNull().default(1),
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
  (t) => [
    unique("advertising_campaigns_workspace_id_id_uq").on(t.workspaceId, t.id),
    index("advertising_campaigns_workspace_lifecycle_idx").on(
      t.workspaceId,
      t.lifecycle,
      t.updatedAt,
    ),
  ],
);

export const advertisingAdSets = pgTable(
  "advertising_ad_sets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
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
  (t) => [
    unique("advertising_ad_sets_workspace_campaign_id_id_uq").on(
      t.workspaceId,
      t.campaignId,
      t.id,
    ),
    index("advertising_ad_sets_workspace_campaign_idx").on(
      t.workspaceId,
      t.campaignId,
    ),
  ],
);

export const advertisingAds = pgTable(
  "advertising_ads",
  {
    id: uuid("id").defaultRandom().primaryKey(),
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
  (t) => [
    unique("advertising_ads_workspace_campaign_set_id_uq").on(
      t.workspaceId,
      t.campaignId,
      t.adSetId,
      t.id,
    ),
    index("advertising_ads_workspace_campaign_set_idx").on(
      t.workspaceId,
      t.campaignId,
      t.adSetId,
    ),
  ],
);

export const advertisingReviews = pgTable(
  "advertising_reviews",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    kind: varchar("kind", { length: 24 }).notNull().default("create_paused"),
    creationOperationId: uuid("creation_operation_id"),
    actorId: uuid("actor_id").notNull(),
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
  (t) => [
    unique("advertising_reviews_workspace_campaign_id_uq").on(
      t.workspaceId,
      t.campaignId,
      t.id,
    ),
    index("advertising_reviews_workspace_campaign_idx").on(
      t.workspaceId,
      t.campaignId,
    ),
  ],
);

export const advertisingOperations = pgTable(
  "advertising_operations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    reviewId: uuid("review_id").notNull(),
    kind: varchar("kind", { length: 24 }).notNull().default("create_paused"),
    creationOperationId: uuid("creation_operation_id"),
    actorId: uuid("actor_id").notNull(),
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
  (t) => [
    unique("advertising_operations_workspace_id_id_uq").on(t.workspaceId, t.id),
    unique("advertising_operations_workspace_actor_request_key_uq").on(
      t.workspaceId,
      t.actorId,
      t.requestKey,
    ),
    unique("advertising_operations_workspace_review_uq").on(
      t.workspaceId,
      t.reviewId,
    ),
    unique("advertising_operations_workspace_campaign_id_uq").on(
      t.workspaceId,
      t.campaignId,
      t.id,
    ),
    index("advertising_operations_workspace_state_claim_idx").on(
      t.workspaceId,
      t.state,
      t.nextReconcileAt,
    ),
  ],
);

export const advertisingOperationSteps = pgTable(
  "advertising_operation_steps",
  {
    id: uuid("id").defaultRandom().primaryKey(),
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
  (t) => [
    unique("advertising_operation_steps_workspace_operation_ordinal_uq").on(
      t.workspaceId,
      t.operationId,
      t.ordinal,
    ),
    index("advertising_operation_steps_workspace_operation_idx").on(
      t.workspaceId,
      t.operationId,
    ),
  ],
);

export const advertisingRemoteObjects = pgTable(
  "advertising_remote_objects",
  {
    id: uuid("id").defaultRandom().primaryKey(),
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
  (t) => [
    unique("advertising_remote_objects_provider_account_external_uq").on(
      t.provider,
      t.accountId,
      t.externalId,
    ),
    index("advertising_remote_objects_workspace_account_idx").on(
      t.workspaceId,
      t.accountId,
    ),
  ],
);

export const advertisingOauthStates = pgTable(
  "advertising_oauth_states",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    initiatingSessionHash: varchar("initiating_session_hash", {
      length: 64,
    }).notNull(),
    stateHash: varchar("state_hash", { length: 64 }).notNull().unique(),
    flowMode: varchar("flow_mode", { length: 32 }).notNull(),
    provider: varchar("provider", { length: 32 }).notNull(),
    redirectKey: varchar("redirect_key", { length: 64 }).notNull(),
    redirectUri: varchar("redirect_uri", { length: 2048 }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    consumedStatus: varchar("consumed_status", { length: 32 }),
    createdAt: createdAt(),
  },
  (t) => [
    index("advertising_oauth_states_workspace_expires_idx").on(
      t.workspaceId,
      t.expiresAt,
    ),
  ],
);

export const advertisingAccountSelections = pgTable(
  "advertising_account_selections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    initiatingSessionHash: varchar("initiating_session_hash", {
      length: 64,
    }).notNull(),
    selectionHash: varchar("selection_hash", { length: 64 }).notNull().unique(),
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
  (t) => [
    index("advertising_account_selections_workspace_expiry_idx").on(
      t.workspaceId,
      t.expiresAt,
    ),
  ],
);

export const advertisingAuditEvents = pgTable(
  "advertising_audit_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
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
  (t) => [
    index("advertising_audit_events_workspace_created_idx").on(
      t.workspaceId,
      t.createdAt,
    ),
  ],
);
