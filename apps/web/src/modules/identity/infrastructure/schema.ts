import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  timestamp,
  unique,
  uniqueIndex,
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
    id: uuid("id").defaultRandom().primaryKey(),
    name: varchar("name", { length: 80 }).notNull(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: created(),
    updatedAt: updated(),
    version: integer("version").default(1).notNull(),
  },
  (t) => [
    check("identity_workspaces_version_positive", sql`${t.version} >= 1`),
  ],
);
export const identityMemberships = pgTable(
  "identity_memberships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    joinedAt: timestamp("joined_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    unique("identity_memberships_workspace_user_unique").on(
      t.workspaceId,
      t.userId,
    ),
    unique("identity_memberships_workspace_id_unique").on(t.workspaceId, t.id),
    index("identity_memberships_user_joined_idx").on(
      t.userId,
      t.joinedAt,
      t.workspaceId,
    ),
  ],
);
export const identityPreferences = pgTable(
  "identity_preferences",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    selectedWorkspaceId: uuid("selected_workspace_id").references(
      () => identityWorkspaces.id,
      { onDelete: "set null" },
    ),
    timezone: varchar("timezone", { length: 64 }).default("UTC").notNull(),
    region: char("region", { length: 2 }),
    version: integer("version").default(1).notNull(),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    check("identity_preferences_version_positive", sql`${t.version} >= 1`),
  ],
);
export const identityWorkspacePreferences = pgTable(
  "identity_workspace_preferences",
  {
    workspaceId: uuid("workspace_id")
      .primaryKey()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
    language: varchar("language", { length: 32 }).default("English").notNull(),
    notificationEmailEnabled: boolean("notification_email_enabled")
      .default(true)
      .notNull(),
    failedPosts: boolean("failed_posts").default(true).notNull(),
    disclosureReview: boolean("disclosure_review").default(true).notNull(),
    version: integer("version").default(1).notNull(),
    updatedAt: updated(),
  },
);
export const identityMemberPreferences = pgTable(
  "identity_member_preferences",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    readyToReview: boolean("ready_to_review").default(true).notNull(),
    dailyDigest: boolean("daily_digest").default(true).notNull(),
    urgentDecisions: boolean("urgent_decisions").default(true).notNull(),
    unfinishedWork: boolean("unfinished_work").default(false).notNull(),
    usageCap: boolean("usage_cap").default(false).notNull(),
    socialAccounts: boolean("social_accounts").default(true).notNull(),
    version: integer("version").default(1).notNull(),
    updatedAt: updated(),
  },
  (t) => [
    unique("identity_member_preferences_workspace_user_unique").on(
      t.workspaceId,
      t.userId,
    ),
    index("identity_member_preferences_user_idx").on(t.userId),
    foreignKey({
      columns: [t.workspaceId, t.userId],
      foreignColumns: [
        identityMemberships.workspaceId,
        identityMemberships.userId,
      ],
      name: "identity_member_preferences_membership_fk",
    }).onDelete("cascade"),
  ],
);
export const identityInvitations = pgTable(
  "identity_invitations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
    email: varchar("email", { length: 254 }).notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    keyId: varchar("key_id", { length: 32 }).notNull(),
    nonce: varchar("nonce", { length: 64 }).notNull(),
    tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
    status: varchar("status", { length: 16 }).default("pending").notNull(),
    createdAt: created(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedBy: uuid("accepted_by").references(() => users.id),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    attemptSequence: integer("attempt_sequence").default(0).notNull(),
    deliveryStatus: varchar("delivery_status", { length: 16 })
      .default("unavailable")
      .notNull(),
  },
  (t) => [
    unique("identity_invitations_workspace_id_unique").on(t.workspaceId, t.id),
    check(
      "identity_invitations_status_check",
      sql`${t.status} IN ('pending','accepted','revoked','expired')`,
    ),
    check(
      "identity_invitations_delivery_status_check",
      sql`${t.deliveryStatus} IN ('queued','accepted','failed','unknown','unavailable')`,
    ),
    check(
      "identity_invitations_attempt_sequence_nonnegative",
      sql`${t.attemptSequence} >= 0`,
    ),
    index("identity_invitations_workspace_created_idx").on(
      t.workspaceId,
      t.createdAt,
      t.id,
    ),
    uniqueIndex("identity_invitations_workspace_pending_email_unique")
      .on(t.workspaceId, t.email)
      .where(sql`${t.status} = 'pending'`),
    check(
      "identity_invitations_exact_14_day_expiry_check",
      sql`${t.expiresAt} = ${t.createdAt} + interval '14 days'`,
    ),
    check(
      "identity_invitations_state_timestamps_check",
      sql`(
        (${t.status} = 'pending' and ${t.acceptedBy} is null and ${t.acceptedAt} is null and ${t.revokedAt} is null) or
        (${t.status} = 'accepted' and ${t.acceptedBy} is not null and ${t.acceptedAt} is not null and ${t.revokedAt} is null) or
        (${t.status} = 'revoked' and ${t.acceptedBy} is null and ${t.acceptedAt} is null and ${t.revokedAt} is not null) or
        (${t.status} = 'expired' and ${t.acceptedBy} is null and ${t.acceptedAt} is null and ${t.revokedAt} is null)
      )`,
    ),
  ],
);
export const identityInvitationAttempts = pgTable(
  "identity_invitation_attempts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    invitationId: uuid("invitation_id").notNull(),
    sequence: integer("sequence").notNull(),
    status: varchar("status", { length: 16 }).default("queued").notNull(),
    requestedBy: uuid("requested_by")
      .notNull()
      .references(() => users.id),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    providerInvitationId: varchar("provider_invitation_id", { length: 255 }),
    outcomeCode: varchar("outcome_code", { length: 64 }),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    check(
      "identity_invitation_attempt_status_check",
      sql`${t.status} IN ('queued','started','accepted','failed','unknown','cancelled')`,
    ),
    check(
      "identity_invitation_attempt_sequence_positive",
      sql`${t.sequence} >= 1`,
    ),
    foreignKey({
      columns: [t.workspaceId, t.invitationId],
      foreignColumns: [identityInvitations.workspaceId, identityInvitations.id],
      name: "identity_invitation_attempts_tenant_invite_fk",
    }).onDelete("cascade"),
    unique("identity_invitation_attempts_invitation_sequence_unique").on(
      t.invitationId,
      t.sequence,
    ),
    uniqueIndex("identity_invitation_attempts_active_unique")
      .on(t.invitationId)
      .where(sql`${t.status} IN ('queued','started')`),
    index("identity_invitation_attempts_queue_idx").on(t.status, t.createdAt),
  ],
);
export const identityAuditEvents = pgTable(
  "identity_audit_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
    actorUserId: uuid("actor_user_id").references(() => users.id),
    actorKind: varchar("actor_kind", { length: 8 }).notNull(),
    action: varchar("action", { length: 100 }).notNull(),
    targetType: varchar("target_type", { length: 40 }).notNull(),
    targetId: varchar("target_id", { length: 120 }).notNull(),
    metadata: jsonb("metadata").default({}).notNull(),
    createdAt: created(),
  },
  (t) => [
    index("identity_audit_workspace_created_idx").on(
      t.workspaceId,
      t.createdAt,
      t.id,
    ),
    check(
      "identity_audit_actor_kind_check",
      sql`${t.actorKind} IN ('user','system')`,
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
    id: uuid("id").defaultRandom().primaryKey(),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id),
    operationId: uuid("operation_id").notNull(),
    purpose: varchar("purpose", { length: 32 })
      .$type<IdentityOperationPurpose>()
      .notNull()
      .default("workspace_create"),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
    resultWorkspaceId: uuid("result_workspace_id").references(
      () => identityWorkspaces.id,
      { onDelete: "set null" },
    ),
    createdAt: created(),
  },
  (t) => [
    unique("identity_operations_actor_operation_unique").on(
      t.actorUserId,
      t.operationId,
    ),
    check(
      "identity_operations_purpose_check",
      sql`${t.purpose} IN ('workspace_create','pilot_owner_enrollment','pilot_competitor_recovery')`,
    ),
  ],
);
