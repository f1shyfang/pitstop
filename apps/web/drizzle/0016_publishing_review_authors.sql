ALTER TABLE "publishing_placement_snapshots" ADD COLUMN "review_author_user_id" uuid;--> statement-breakpoint
UPDATE "publishing_placement_snapshots" AS snapshot
SET "review_author_user_id" = placement."created_by"
FROM "publishing_placements" AS placement
WHERE snapshot."workspace_id" = placement."workspace_id"
  AND snapshot."placement_id" = placement."id"
  AND snapshot."revision" = 1
  AND snapshot."review_author_user_id" IS NULL;--> statement-breakpoint
ALTER TABLE "publishing_placement_snapshots" ADD CONSTRAINT "publishing_placement_snapshots_review_author_user_id_users_id_fk" FOREIGN KEY ("review_author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
