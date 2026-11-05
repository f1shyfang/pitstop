import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  integer,
  pgTable,
  primaryKey,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { intelligenceAudienceOpportunities } from "@/modules/intelligence/infrastructure/audience-opportunity-schema";
import {
  intelligenceAudiences,
  intelligenceEvidenceRevisions,
  intelligenceInsights,
  intelligenceInvalidationOutbox,
} from "@/modules/intelligence/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";
import { planningBriefs, planningCampaigns } from "./schema";

const created = () =>
  timestamp("created_at", { withTimezone: true }).defaultNow().notNull();
export const planningCampaignResearchUses = pgTable(
  "planning_campaign_research_uses",
  {
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    version: integer("version").notNull(),
    creationTransactionId: bigint("creation_transaction_id", { mode: "bigint" })
      .default(sql`txid_current()`)
      .notNull(),
    isCurrent: boolean("is_current").default(true).notNull(),
    opportunityId: uuid("opportunity_id").notNull(),
    opportunityVersion: integer("opportunity_version").notNull(),
    insightId: uuid("insight_id").notNull(),
    insightVersion: integer("insight_version").notNull(),
    audienceId: uuid("audience_id").notNull(),
    audienceVersion: integer("audience_version").notNull(),
    sourceGeneration: integer("source_generation").notNull(),
    state: varchar("state", { length: 16 }).default("current").notNull(),
    linkedBy: uuid("linked_by")
      .notNull()
      .references(() => users.id),
    createdAt: created(),
    invalidatedGeneration: integer("invalidated_generation"),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.campaignId, t.version] }),
    uniqueIndex("planning_research_current_use_uq")
      .on(t.workspaceId, t.campaignId)
      .where(sql`${t.isCurrent}`),
    foreignKey({
      name: "planning_research_use_campaign_fk",
      columns: [t.campaignId, t.workspaceId],
      foreignColumns: [planningCampaigns.id, planningCampaigns.workspaceId],
    }),
    foreignKey({
      name: "planning_research_use_opportunity_fk",
      columns: [t.workspaceId, t.opportunityId],
      foreignColumns: [
        intelligenceAudienceOpportunities.workspaceId,
        intelligenceAudienceOpportunities.id,
      ],
    }),
    foreignKey({
      name: "planning_research_use_insight_fk",
      columns: [t.workspaceId, t.insightId],
      foreignColumns: [
        intelligenceInsights.workspaceId,
        intelligenceInsights.id,
      ],
    }),
    foreignKey({
      name: "planning_research_use_audience_fk",
      columns: [t.workspaceId, t.audienceId],
      foreignColumns: [
        intelligenceAudiences.workspaceId,
        intelligenceAudiences.id,
      ],
    }),
    check(
      "planning_research_use_versions_ck",
      sql`${t.version}>0 AND ${t.opportunityVersion}>0 AND ${t.insightVersion}>0 AND ${t.audienceVersion}>0 AND ${t.sourceGeneration}>0 AND (${t.invalidatedGeneration} IS NULL OR ${t.invalidatedGeneration}>=${t.sourceGeneration})`,
    ),
    check(
      "planning_research_use_state_ck",
      sql`(${t.state}='current' AND ${t.invalidatedGeneration} IS NULL) OR (${t.state} IN ('stale','revoked') AND ${t.invalidatedGeneration} IS NOT NULL)`,
    ),
  ],
);
export const planningCampaignResearchUseSources = pgTable(
  "planning_campaign_research_use_sources",
  {
    workspaceId: uuid("workspace_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    useVersion: integer("use_version").notNull(),
    evidenceId: uuid("evidence_id").notNull(),
    revision: integer("revision").notNull(),
  },
  (t) => [
    primaryKey({
      columns: [
        t.workspaceId,
        t.campaignId,
        t.useVersion,
        t.evidenceId,
        t.revision,
      ],
    }),
    foreignKey({
      name: "planning_research_source_use_fk",
      columns: [t.workspaceId, t.campaignId, t.useVersion],
      foreignColumns: [
        planningCampaignResearchUses.workspaceId,
        planningCampaignResearchUses.campaignId,
        planningCampaignResearchUses.version,
      ],
    }),
    foreignKey({
      name: "planning_research_source_revision_fk",
      columns: [t.workspaceId, t.evidenceId, t.revision],
      foreignColumns: [
        intelligenceEvidenceRevisions.workspaceId,
        intelligenceEvidenceRevisions.evidenceId,
        intelligenceEvidenceRevisions.revision,
      ],
    }),
  ],
);
export const planningCampaignResearchReviewBindings = pgTable(
  "planning_campaign_research_review_bindings",
  {
    creationTransactionId: bigint("creation_transaction_id", { mode: "bigint" })
      .default(sql`txid_current()`)
      .notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    briefId: uuid("brief_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    selectedUseVersion: integer("selected_use_version"),
    researchEpoch: integer("research_epoch").notNull(),
    createdAt: created(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.briefId] }),
    foreignKey({
      name: "planning_research_review_brief_fk",
      columns: [t.briefId, t.workspaceId, t.campaignId],
      foreignColumns: [
        planningBriefs.id,
        planningBriefs.workspaceId,
        planningBriefs.campaignId,
      ],
    }),
    foreignKey({
      name: "planning_research_review_use_fk",
      columns: [t.workspaceId, t.campaignId, t.selectedUseVersion],
      foreignColumns: [
        planningCampaignResearchUses.workspaceId,
        planningCampaignResearchUses.campaignId,
        planningCampaignResearchUses.version,
      ],
    }),
    check(
      "planning_research_review_epoch_ck",
      sql`${t.researchEpoch}>=0 AND (${t.selectedUseVersion} IS NULL OR (${t.selectedUseVersion}>0 AND ${t.selectedUseVersion}<=${t.researchEpoch}))`,
    ),
  ],
);
export const planningIntelligenceInvalidationReceipts = pgTable(
  "planning_intelligence_invalidation_receipts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    eventId: uuid("event_id").notNull(),
    destination: varchar("destination", { length: 48 }).notNull(),
    eventProtocol: varchar("event_protocol", { length: 24 }).notNull(),
    eventType: varchar("event_type", { length: 16 }).notNull(),
    generation: integer("generation").notNull(),
    appliedGeneration: integer("applied_generation").notNull(),
    evidenceId: uuid("evidence_id"),
    insightId: uuid("insight_id"),
    audienceId: uuid("audience_id"),
    opportunityId: uuid("opportunity_id"),
    staleCount: integer("stale_count").notNull(),
    revokedCount: integer("revoked_count").notNull(),
    checkedCount: integer("checked_count").notNull(),
    createdAt: created(),
  },
  (t) => [
    uniqueIndex("planning_intelligence_event_receipt_uq").on(
      t.workspaceId,
      t.eventId,
      t.destination,
    ),
    foreignKey({
      name: "planning_intelligence_receipt_event_fk",
      columns: [t.workspaceId, t.eventId],
      foreignColumns: [
        intelligenceInvalidationOutbox.workspaceId,
        intelligenceInvalidationOutbox.id,
      ],
    }),
    check(
      "planning_intelligence_receipt_shape_ck",
      sql`${t.destination}='planning' AND ${t.eventProtocol} IN ('legacy','research_use_v1') AND ${t.eventType} IN ('corrected','redacted','invalidated') AND ${t.generation}>0 AND ${t.appliedGeneration}>=${t.generation} AND ${t.staleCount}>=0 AND ${t.revokedCount}>=0 AND ${t.checkedCount}>=${t.staleCount}+${t.revokedCount}`,
    ),
  ],
);
