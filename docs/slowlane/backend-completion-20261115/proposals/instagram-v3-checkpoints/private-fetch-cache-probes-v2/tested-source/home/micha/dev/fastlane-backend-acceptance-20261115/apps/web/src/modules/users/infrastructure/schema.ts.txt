import { pgTable, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: varchar("email", { length: 254 }),
  clerkUserId: varchar("clerk_user_id", { length: 255 }).unique(),
  displayName: varchar("display_name", { length: 200 }),
  imageUrl: varchar("image_url", { length: 2048 }),
  profileSyncedAt: timestamp("profile_synced_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});
