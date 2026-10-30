CREATE TABLE "publishing_review_retentions" (
	"workspace_id" uuid NOT NULL,
	"placement_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"media_id" uuid NOT NULL,
	"creative_version_id" uuid NOT NULL,
	"asset_version" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"released_at" timestamp with time zone,
	CONSTRAINT "publishing_review_retentions_pk" PRIMARY KEY("workspace_id","placement_id","revision")
);
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='publishing_commands'::regclass AND conname='publishing_commands_pkey') THEN
    ALTER TABLE publishing_commands RENAME CONSTRAINT publishing_commands_pkey TO publishing_commands_workspace_id_command_key_pk;
  ELSIF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='publishing_commands'::regclass AND contype='p') THEN
    ALTER TABLE publishing_commands ADD CONSTRAINT publishing_commands_workspace_id_command_key_pk PRIMARY KEY(workspace_id,command_key);
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "publishing_jobs" ADD COLUMN "placement_revision" integer;--> statement-breakpoint
ALTER TABLE "publishing_jobs" ADD COLUMN "snapshot_digest" text;--> statement-breakpoint
ALTER TABLE "publishing_jobs" ADD COLUMN "execution_deadline" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "publishing_jobs" ADD COLUMN "required_role" text;--> statement-breakpoint
ALTER TABLE "publishing_placement_snapshots" ADD COLUMN "asset_version" text;--> statement-breakpoint
ALTER TABLE "publishing_placement_snapshots" ADD COLUMN "immutable_object_version" text;--> statement-breakpoint
ALTER TABLE "publishing_placement_snapshots" ADD COLUMN "execution_approval_id" uuid;--> statement-breakpoint
ALTER TABLE "publishing_placement_snapshots" ADD COLUMN "provenance_source_id" uuid;--> statement-breakpoint
ALTER TABLE "publishing_placement_snapshots" ADD COLUMN "provenance_approval_digest" text;--> statement-breakpoint
ALTER TABLE "publishing_placement_snapshots" ADD COLUMN "account_source_version" text;--> statement-breakpoint
ALTER TABLE "publishing_placement_snapshots" ADD COLUMN "campaign_id" uuid;--> statement-breakpoint
ALTER TABLE "publishing_placement_snapshots" ADD COLUMN "campaign_version" integer;--> statement-breakpoint
ALTER TABLE "publishing_placement_snapshots" ADD COLUMN "campaign_brief_id" uuid;--> statement-breakpoint
ALTER TABLE "publishing_placement_snapshots" ADD COLUMN "review_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "publishing_review_retentions" ADD CONSTRAINT "publishing_review_retention_snapshot_fk" FOREIGN KEY ("workspace_id","placement_id","revision") REFERENCES "public"."publishing_placement_snapshots"("workspace_id","placement_id","revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "publishing_review_retentions_expiry_idx" ON "publishing_review_retentions" USING btree ("workspace_id","expires_at");--> statement-breakpoint
CREATE INDEX "publishing_review_retentions_media_idx" ON "publishing_review_retentions" USING btree ("workspace_id","creative_version_id","expires_at") WHERE "publishing_review_retentions"."released_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "publishing_jobs_revision_publish_uq" ON "publishing_jobs" USING btree ("workspace_id","placement_id","placement_revision") WHERE "publishing_jobs"."job_kind" = 'publish' AND "publishing_jobs"."placement_revision" IS NOT NULL;