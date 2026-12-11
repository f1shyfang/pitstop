import { sql } from "drizzle-orm";
import {
  bigint,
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
import { identityWorkspaces } from "@/modules/identity/infrastructure/schema";
import { users } from "@/modules/users/infrastructure/schema";
import { intelligenceAudiences, intelligenceInsights } from "./schema";

export const intelligenceAudienceOpportunities = pgTable(
  "intelligence_audience_opportunities",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => identityWorkspaces.id),
    id: uuid("id").defaultRandom().notNull(),
    audienceId: uuid("audience_id").notNull(),
    audienceVersion: integer("audience_version").notNull(),
    insightId: uuid("insight_id").notNull(),
    insightVersion: integer("insight_version").notNull(),
    validationTransactionId: bigint("validation_transaction_id", {
      mode: "bigint",
    })
      .default(sql`txid_current()`)
      .notNull(),
    version: integer("version").default(1).notNull(),
    status: varchar("status", { length: 16 }).default("active").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    updatedBy: uuid("updated_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    foreignKey({
      name: "intelligence_opportunity_audience_fk",
      columns: [t.workspaceId, t.audienceId],
      foreignColumns: [
        intelligenceAudiences.workspaceId,
        intelligenceAudiences.id,
      ],
    }),
    foreignKey({
      name: "intelligence_opportunity_insight_fk",
      columns: [t.workspaceId, t.insightId],
      foreignColumns: [
        intelligenceInsights.workspaceId,
        intelligenceInsights.id,
      ],
    }),
    uniqueIndex("intelligence_opportunity_active_pair_uq")
      .on(t.workspaceId, t.audienceId, t.insightId)
      .where(sql`${t.status}='active'`),
    check(
      "intelligence_opportunity_versions_ck",
      sql`${t.version}>0 AND ${t.audienceVersion}>0 AND ${t.insightVersion}>0`,
    ),
    check(
      "intelligence_opportunity_status_ck",
      sql`${t.status} IN ('active','stale','archived')`,
    ),
  ],
);
