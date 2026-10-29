import type { UIMessage } from "ai";
import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export const conversations = pgTable(
  "chat_conversations",
  {
    id: uuid("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    workspace: varchar("workspace", { length: 128 }).notNull(),
    title: varchar("title", { length: 100 }).notNull(),
    messages: jsonb("messages").$type<UIMessage[]>().notNull().default([]),
    pending: text("pending"),
    version: integer("version").notNull().default(0),
    activeToken: uuid("active_token"),
    activeUntil: timestamp("active_until", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("chat_owner_workspace_updated_idx").on(
      table.ownerId,
      table.workspace,
      table.updatedAt.desc(),
      table.id,
    ),
  ],
);
