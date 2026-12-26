import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import type {
  ContextInput,
  Fact,
  Platform,
} from "@/modules/creative/social-posts/domain/contracts";
import { socialBriefs } from "@/modules/creative/social-posts/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";
import { brandProducts, brandProfiles } from "./schema";

const scope = () => ({
  workspaceId: uuid("workspace_id").notNull(),
  profileId: uuid("profile_id").notNull(),
  productId: uuid("product_id"),
  speakerId: text("speaker_id"),
});

// The one default is explicit. Even an empty applicable rule set needs a
// reviewed policy version. Existing profiles never create these records.
export const brandSocialDefaults = pgTable(
  "brand_social_defaults",
  {
    ...scope(),
    platform: text("platform").$type<Platform>().notNull(),
    modes: text("modes").array().notNull(),
    rulePolicyVersion: text("rule_policy_version").notNull(),
    mandatoryRuleIds: text("mandatory_rule_ids").array().notNull(),
    approvedBy: uuid("approved_by")
      .references(() => users.id)
      .notNull(),
    version: integer("version").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    primaryKey({ name: "brand_social_defaults_pk", columns: [t.workspaceId] }),
    foreignKey({
      name: "brand_social_defaults_profile_fk",
      columns: [t.workspaceId, t.profileId],
      foreignColumns: [brandProfiles.workspaceId, brandProfiles.id],
    }),
    foreignKey({
      name: "brand_social_defaults_product_fk",
      columns: [t.workspaceId, t.profileId, t.productId],
      foreignColumns: [
        brandProducts.workspaceId,
        brandProducts.profileId,
        brandProducts.id,
      ],
    }),
    check(
      "brand_social_defaults_scope",
      sql`version > 0 and platform in ('linkedin','x') and rule_policy_version <> '' and cardinality(modes) between 1 and 2 and modes <@ array['brand_only','rag']::text[]`,
    ),
  ],
);

// Immutable decisions keyed by source and permission version. Source IDs
// survive replacement of brand_rules rows. Recompute the current fingerprint
// from the live field/product/rule before using the selected assertion.
export const brandSocialAttestations = pgTable(
  "brand_social_attestations",
  {
    ...scope(),
    sourceId: text("source_id").notNull(),
    permissionVersion: integer("permission_version").notNull(),
    revision: text("revision").notNull(),
    sourceFingerprint: text("source_fingerprint").notNull(),
    platform: text("platform").$type<Platform>(),
    briefId: text("brief_id"),
    kind: text("kind").$type<Fact["kind"] | "rule">().notNull(),
    assertion: jsonb("assertion")
      .$type<Fact | ContextInput["rules"][number]>()
      .notNull(),
    status: text("status").notNull(),
    processing: text("processing").notNull(),
    publicOutput: text("public_output").notNull(),
    validFrom: timestamp("valid_from", { withTimezone: true }),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    decidedBy: uuid("decided_by")
      .notNull()
      .references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({
      name: "brand_social_attestations_pk",
      columns: [t.workspaceId, t.sourceId, t.permissionVersion],
    }),
    foreignKey({
      name: "brand_social_attestations_profile_fk",
      columns: [t.workspaceId, t.profileId],
      foreignColumns: [brandProfiles.workspaceId, brandProfiles.id],
    }),
    foreignKey({
      name: "brand_social_attestations_product_fk",
      columns: [t.workspaceId, t.profileId, t.productId],
      foreignColumns: [
        brandProducts.workspaceId,
        brandProducts.profileId,
        brandProducts.id,
      ],
    }),
    foreignKey({
      name: "brand_social_attestations_brief_fk",
      columns: [t.workspaceId, t.briefId],
      foreignColumns: [socialBriefs.workspaceId, socialBriefs.briefId],
    }),
    check(
      "brand_social_attestations_source",
      sql`source_id <> '' and revision <> '' and source_fingerprint <> '' and permission_version > 0 and jsonb_typeof(assertion) = 'object' and kind in ('identity','business_summary','support','rule')`,
    ),
    check(
      "brand_social_attestations_scope",
      sql`platform in ('linkedin','x') and valid_from < valid_until`,
    ),
    check(
      "brand_social_attestations_decision",
      sql`status in ('confirmed','unconfirmed','revoked') and processing in ('allowed','denied','unknown','revoked') and public_output in ('allowed','denied','unknown','revoked')`,
    ),
  ],
);
