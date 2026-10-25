import {
  boolean,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { identityWorkspaces } from "@/modules/identity/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";

export const publishingAccounts = pgTable(
  "publishing_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    providerSubject: text("provider_subject").notNull(),
    displayName: text("display_name").notNull(),
    handle: text("handle"),
    status: text("status").notNull().default("connected"),
    grantedScopes: text("granted_scopes").array().notNull().default([]),
    modeCapabilities: jsonb("mode_capabilities").notNull().default({}),
    credentialId: uuid("credential_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("publishing_accounts_workspace_provider_subject_uq").on(
      table.workspaceId,
      table.provider,
      table.providerSubject,
    ),
  ],
);

export const publishingPlacements = pgTable(
  "publishing_placements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
    requestKey: uuid("request_key").notNull(),
    requestDigest: text("request_digest").notNull(),
    draftPayload: jsonb("draft_payload").notNull().default({}),
    state: text("state").notNull().default("draft"),
    currentRevision: integer("current_revision").notNull().default(1),
    approvedDigest: text("approved_digest"),
    automationRequested: boolean("automation_requested")
      .notNull()
      .default(false),
    reason: text("reason"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("publishing_placements_workspace_request_key_uq").on(
      table.workspaceId,
      table.requestKey,
    ),
  ],
);

export const publishingPlatformRequests = pgTable(
  "publishing_platform_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
    requestedBy: uuid("requested_by")
      .notNull()
      .references(() => users.id),
    platform: text("platform").notNull(),
    details: text("details").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
);

export const publishingPolicies = pgTable(
  "publishing_policies",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
    accountId: uuid("account_id").notNull(),
    mode: text("mode").notNull(),
    automationEnabled: boolean("automation_enabled").notNull().default(false),
    dailyLimit: integer("daily_limit").notNull().default(1),
    timeZone: text("time_zone").notNull().default("UTC"),
    revision: integer("revision").notNull().default(1),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.accountId, table.mode] }),
  ],
);

export const publishingLabelDefaults = pgTable("publishing_label_defaults", {
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  label: text("label").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const publishingCommands = pgTable("publishing_commands", {
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
  commandKey: uuid("command_key").notNull(),
  commandDigest: text("command_digest").notNull(),
  response: jsonb("response").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
