import { sql as paritySql } from "drizzle-orm";
import {
  boolean,
  char,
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
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { users } from "@/modules/users/infrastructure/schema";

const created = () =>
  timestamp("created_at", { withTimezone: true }).defaultNow().notNull();
const updated = () =>
  timestamp("updated_at", { withTimezone: true }).defaultNow().notNull();
export const identityWorkspaces = pgTable(
  "identity_workspaces",
  {
    id: uuid("id").defaultRandom().notNull(),
    name: varchar("name", { length: 80 }).notNull(),
    ownerUserId: uuid("owner_user_id").notNull(),
    createdAt: created(),
    updatedAt: updated(),
    version: integer("version").default(1).notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "identity_workspaces_owner_membership_fk",
      columns: [t.id, t.ownerUserId],
      foreignColumns: [
        identityMemberships.workspaceId,
        identityMemberships.userId,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "identity_workspaces_owner_user_id_users_id_fk",
      columns: [t.ownerUserId],
      foreignColumns: [users.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({ name: "identity_workspaces_pkey", columns: [t.id] }),
    parityCheck(
      "identity_workspaces_version_positive",
      paritySql.raw("version >= 1"),
    ),
  ],
);
export const identityMemberships = pgTable(
  "identity_memberships",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    userId: uuid("user_id").notNull(),
    joinedAt: timestamp("joined_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({ name: "identity_memberships_pkey", columns: [t.id] }),
    parityForeignKey({
      name: "identity_memberships_user_id_users_id_fk",
      columns: [t.userId],
      foreignColumns: [users.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityForeignKey({
      name: "identity_memberships_workspace_id_identity_workspaces_id_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityUnique("identity_memberships_workspace_id_unique").on(
      t.workspaceId,
      t.id,
    ),
    parityUnique("identity_memberships_workspace_user_unique").on(
      t.workspaceId,
      t.userId,
    ),
    parityIndex("identity_memberships_user_joined_idx").using(
      "btree",
      paritySql.raw("user_id"),
      paritySql.raw("joined_at"),
      paritySql.raw("workspace_id"),
    ),
  ],
);
export const identityPreferences = pgTable(
  "identity_preferences",
  {
    userId: uuid("user_id").notNull(),
    selectedWorkspaceId: uuid("selected_workspace_id"),
    timezone: varchar("timezone", { length: 64 }).default("UTC").notNull(),
    region: char("region", { length: 2 }),
    version: integer("version").default(1).notNull(),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "identity_preferences_pkey",
      columns: [t.userId],
    }),
    parityForeignKey({
      name: "identity_preferences_selected_workspace_id_identity_workspaces_",
      columns: [t.selectedWorkspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("set null")
      .onUpdate("no action"),
    parityForeignKey({
      name: "identity_preferences_user_id_users_id_fk",
      columns: [t.userId],
      foreignColumns: [users.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityCheck(
      "identity_preferences_version_positive",
      paritySql.raw("version >= 1"),
    ),
  ],
);
export const identityWorkspacePreferences = pgTable(
  "identity_workspace_preferences",
  {
    workspaceId: uuid("workspace_id").notNull(),
    language: varchar("language", { length: 32 }).default("English").notNull(),
    notificationEmailEnabled: boolean("notification_email_enabled")
      .default(true)
      .notNull(),
    failedPosts: boolean("failed_posts").default(true).notNull(),
    disclosureReview: boolean("disclosure_review").default(true).notNull(),
    version: integer("version").default(1).notNull(),
    updatedAt: updated(),
  },
  (t): ParityExtraConfig[] => [
    parityPrimaryKey({
      name: "identity_workspace_preferences_pkey",
      columns: [t.workspaceId],
    }),
    parityForeignKey({
      name: "identity_workspace_preferences_workspace_id_identity_workspaces",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
  ],
);
export const identityMemberPreferences = pgTable(
  "identity_member_preferences",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    userId: uuid("user_id").notNull(),
    readyToReview: boolean("ready_to_review").default(true).notNull(),
    dailyDigest: boolean("daily_digest").default(true).notNull(),
    urgentDecisions: boolean("urgent_decisions").default(true).notNull(),
    unfinishedWork: boolean("unfinished_work").default(false).notNull(),
    usageCap: boolean("usage_cap").default(false).notNull(),
    socialAccounts: boolean("social_accounts").default(true).notNull(),
    version: integer("version").default(1).notNull(),
    updatedAt: updated(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "identity_member_preferences_membership_fk",
      columns: [t.workspaceId, t.userId],
      foreignColumns: [
        identityMemberships.workspaceId,
        identityMemberships.userId,
      ],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityPrimaryKey({
      name: "identity_member_preferences_pkey",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "identity_member_preferences_user_id_users_id_fk",
      columns: [t.userId],
      foreignColumns: [users.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityForeignKey({
      name: "identity_member_preferences_workspace_id_identity_workspaces_id",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityUnique("identity_member_preferences_workspace_user_unique").on(
      t.workspaceId,
      t.userId,
    ),
    parityIndex("identity_member_preferences_user_idx").using(
      "btree",
      paritySql.raw("user_id"),
    ),
  ],
);
export const identityInvitations = pgTable(
  "identity_invitations",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    email: varchar("email", { length: 254 }).notNull(),
    createdBy: uuid("created_by").notNull(),
    keyId: varchar("key_id", { length: 32 }).notNull(),
    nonce: varchar("nonce", { length: 64 }).notNull(),
    tokenHash: varchar("token_hash", { length: 64 }).notNull(),
    status: varchar("status", { length: 16 }).default("pending").notNull(),
    createdAt: created(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedBy: uuid("accepted_by"),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    attemptSequence: integer("attempt_sequence").default(0).notNull(),
    deliveryStatus: varchar("delivery_status", { length: 16 })
      .default("unavailable")
      .notNull(),
  },
  (t): ParityExtraConfig[] => [
    parityForeignKey({
      name: "identity_invitations_accepted_by_users_id_fk",
      columns: [t.acceptedBy],
      foreignColumns: [users.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "identity_invitations_attempt_sequence_nonnegative",
      paritySql.raw("attempt_sequence >= 0"),
    ),
    parityForeignKey({
      name: "identity_invitations_created_by_users_id_fk",
      columns: [t.createdBy],
      foreignColumns: [users.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityCheck(
      "identity_invitations_delivery_status_check",
      paritySql.raw(
        "delivery_status::text = ANY (ARRAY['queued'::character varying, 'accepted'::character varying, 'failed'::character varying, 'unknown'::character varying, 'unavailable'::character varying]::text[])",
      ),
    ),
    parityCheck(
      "identity_invitations_exact_14_day_expiry_check",
      paritySql.raw("expires_at = (created_at + '14 days'::interval)"),
    ),
    parityPrimaryKey({ name: "identity_invitations_pkey", columns: [t.id] }),
    parityCheck(
      "identity_invitations_state_timestamps_check",
      paritySql.raw(
        "status::text = 'pending'::text AND accepted_by IS NULL AND accepted_at IS NULL AND revoked_at IS NULL OR status::text = 'accepted'::text AND accepted_by IS NOT NULL AND accepted_at IS NOT NULL AND revoked_at IS NULL OR status::text = 'revoked'::text AND accepted_by IS NULL AND accepted_at IS NULL AND revoked_at IS NOT NULL OR status::text = 'expired'::text AND accepted_by IS NULL AND accepted_at IS NULL AND revoked_at IS NULL",
      ),
    ),
    parityCheck(
      "identity_invitations_status_check",
      paritySql.raw(
        "status::text = ANY (ARRAY['pending'::character varying, 'accepted'::character varying, 'revoked'::character varying, 'expired'::character varying]::text[])",
      ),
    ),
    parityUnique("identity_invitations_token_hash_unique").on(t.tokenHash),
    parityForeignKey({
      name: "identity_invitations_workspace_id_identity_workspaces_id_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityUnique("identity_invitations_workspace_id_unique").on(
      t.workspaceId,
      t.id,
    ),
    parityIndex("identity_invitations_workspace_created_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("created_at"),
      paritySql.raw("id"),
    ),
    parityUniqueIndex("identity_invitations_workspace_pending_email_unique")
      .using("btree", paritySql.raw("workspace_id"), paritySql.raw("email"))
      .where(paritySql.raw("status::text = 'pending'::text")),
  ],
);
export const identityInvitationAttempts = pgTable(
  "identity_invitation_attempts",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    invitationId: uuid("invitation_id").notNull(),
    sequence: integer("sequence").notNull(),
    status: varchar("status", { length: 16 }).default("queued").notNull(),
    requestedBy: uuid("requested_by").notNull(),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    providerInvitationId: varchar("provider_invitation_id", { length: 255 }),
    outcomeCode: varchar("outcome_code", { length: 64 }),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "identity_invitation_attempt_sequence_positive",
      paritySql.raw("sequence >= 1"),
    ),
    parityCheck(
      "identity_invitation_attempt_status_check",
      paritySql.raw(
        "status::text = ANY (ARRAY['queued'::character varying, 'started'::character varying, 'accepted'::character varying, 'failed'::character varying, 'unknown'::character varying, 'cancelled'::character varying]::text[])",
      ),
    ),
    parityUnique("identity_invitation_attempts_invitation_sequence_unique").on(
      t.invitationId,
      t.sequence,
    ),
    parityPrimaryKey({
      name: "identity_invitation_attempts_pkey",
      columns: [t.id],
    }),
    parityForeignKey({
      name: "identity_invitation_attempts_requested_by_users_id_fk",
      columns: [t.requestedBy],
      foreignColumns: [users.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityForeignKey({
      name: "identity_invitation_attempts_tenant_invite_fk",
      columns: [t.workspaceId, t.invitationId],
      foreignColumns: [identityInvitations.workspaceId, identityInvitations.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityUniqueIndex("identity_invitation_attempts_active_unique")
      .using("btree", paritySql.raw("invitation_id"))
      .where(
        paritySql.raw(
          "status::text = ANY (ARRAY['queued'::character varying, 'started'::character varying]::text[])",
        ),
      ),
    parityIndex("identity_invitation_attempts_queue_idx").using(
      "btree",
      paritySql.raw("status"),
      paritySql.raw("created_at"),
    ),
  ],
);
export const identityAuditEvents = pgTable(
  "identity_audit_events",
  {
    id: uuid("id").defaultRandom().notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    actorUserId: uuid("actor_user_id"),
    actorKind: varchar("actor_kind", { length: 8 }).notNull(),
    action: varchar("action", { length: 100 }).notNull(),
    targetType: varchar("target_type", { length: 40 }).notNull(),
    targetId: varchar("target_id", { length: 120 }).notNull(),
    metadata: jsonb("metadata").default({}).notNull(),
    createdAt: created(),
  },
  (t): ParityExtraConfig[] => [
    parityCheck(
      "identity_audit_actor_kind_check",
      paritySql.raw(
        "actor_kind::text = ANY (ARRAY['user'::character varying, 'system'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "identity_audit_events_actor_user_id_users_id_fk",
      columns: [t.actorUserId],
      foreignColumns: [users.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({ name: "identity_audit_events_pkey", columns: [t.id] }),
    parityForeignKey({
      name: "identity_audit_events_workspace_id_identity_workspaces_id_fk",
      columns: [t.workspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("cascade")
      .onUpdate("no action"),
    parityIndex("identity_audit_workspace_created_idx").using(
      "btree",
      paritySql.raw("workspace_id"),
      paritySql.raw("created_at"),
      paritySql.raw("id"),
    ),
  ],
);
export type IdentityOperationPurpose =
  | "workspace_create"
  | "pilot_owner_enrollment"
  | "pilot_competitor_recovery";

export const identityOperations = pgTable(
  "identity_operations",
  {
    id: uuid("id").defaultRandom().notNull(),
    actorUserId: uuid("actor_user_id").notNull(),
    operationId: uuid("operation_id").notNull(),
    purpose: varchar("purpose", { length: 32 })
      .$type<IdentityOperationPurpose>()
      .notNull()
      .default("workspace_create"),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
    resultWorkspaceId: uuid("result_workspace_id"),
    createdAt: created(),
  },
  (t): ParityExtraConfig[] => [
    parityUnique("identity_operations_actor_operation_unique").on(
      t.actorUserId,
      t.operationId,
    ),
    parityForeignKey({
      name: "identity_operations_actor_user_id_users_id_fk",
      columns: [t.actorUserId],
      foreignColumns: [users.id],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    parityPrimaryKey({ name: "identity_operations_pkey", columns: [t.id] }),
    parityCheck(
      "identity_operations_purpose_check",
      paritySql.raw(
        "purpose::text = ANY (ARRAY['workspace_create'::character varying, 'pilot_owner_enrollment'::character varying, 'pilot_competitor_recovery'::character varying]::text[])",
      ),
    ),
    parityForeignKey({
      name: "identity_operations_result_workspace_id_identity_workspaces_id_",
      columns: [t.resultWorkspaceId],
      foreignColumns: [identityWorkspaces.id],
    })
      .onDelete("set null")
      .onUpdate("no action"),
  ],
);
