import { workspaces } from "@repo/datasets-infrastructure/schema";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  integer,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "@/modules/users/infrastructure/schema";
import { identityWorkspaces } from "./schema";

export const identityDatasetBindings = pgTable(
  "identity_dataset_bindings",
  {
    workspaceId: uuid("workspace_id")
      .primaryKey()
      .references(() => identityWorkspaces.id, { onDelete: "cascade" }),
    datasetWorkspaceId: uuid("dataset_workspace_id")
      .notNull()
      .references(() => workspaces.id),
    enabled: boolean("enabled").notNull().default(true),
    version: integer("version").notNull().default(1),
    approvedBy: uuid("approved_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("identity_dataset_bindings_active_dataset_unique")
      .on(t.datasetWorkspaceId)
      .where(sql`${t.enabled}`),
    check("identity_dataset_bindings_positive_version", sql`${t.version} > 0`),
  ],
);
