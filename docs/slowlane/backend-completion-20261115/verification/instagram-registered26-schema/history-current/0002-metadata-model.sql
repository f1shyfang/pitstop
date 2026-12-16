CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" varchar(254) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);

--> statement-breakpoint
CREATE TABLE "dataset_budget" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"call_limit" integer NOT NULL,
	CONSTRAINT "dataset_budget_positive" CHECK ("dataset_budget"."call_limit" >= 0 and "dataset_budget"."calls" >= 0)
);

--> statement-breakpoint
CREATE TABLE "dataset_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"subject_id" uuid NOT NULL,
	"revision_id" uuid,
	"actor_id" text NOT NULL,
	"action" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

--> statement-breakpoint
CREATE TABLE "dataset_duplicates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"left_id" uuid NOT NULL,
	"right_id" uuid NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_duplicates_workspace_id_left_id_right_id_unique" UNIQUE("workspace_id","left_id","right_id"),
	CONSTRAINT "dataset_duplicate_distinct_ids" CHECK ("dataset_duplicates"."left_id" <> "dataset_duplicates"."right_id")
);

--> statement-breakpoint
CREATE TABLE "dataset_embeddings" (
	"workspace_id" uuid NOT NULL,
	"revision_id" uuid NOT NULL,
	"model" text NOT NULL,
	"content_hash" text NOT NULL,
	"vector" vector NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_embeddings_revision_id_model_pk" PRIMARY KEY("revision_id","model")
);

--> statement-breakpoint
CREATE TABLE "dataset_evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"recording_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"occurrence_key" text NOT NULL,
	"frames" jsonb NOT NULL,
	"metrics" jsonb NOT NULL,
	"observed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_evidence_workspace_id_recording_id_generation_occurrence_key_unique" UNIQUE("workspace_id","recording_id","generation","occurrence_key")
);

--> statement-breakpoint
CREATE TABLE "dataset_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"requester_id" text NOT NULL,
	"format" text NOT NULL,
	"filters" jsonb NOT NULL,
	"epoch" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"object_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);

--> statement-breakpoint
CREATE TABLE "dataset_idempotency" (
	"workspace_id" uuid NOT NULL,
	"actor_id" text NOT NULL,
	"operation" text NOT NULL,
	"key" text NOT NULL,
	"digest" text NOT NULL,
	"response" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_idempotency_workspace_id_actor_id_operation_key_pk" PRIMARY KEY("workspace_id","actor_id","operation","key")
);

--> statement-breakpoint
CREATE TABLE "dataset_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"recording_id" uuid,
	"subject_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"manifest" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_token" uuid,
	"lease_expires_at" timestamp with time zone,
	"result" jsonb,
	"error" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_jobs_workspace_id_subject_id_stage_generation_manifest_unique" UNIQUE("workspace_id","subject_id","stage","generation","manifest"),
	CONSTRAINT "dataset_job_status" CHECK ("dataset_jobs"."status" in ('pending','processing','succeeded','failed','cancelled'))
);

--> statement-breakpoint
CREATE TABLE "dataset_memberships" (
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "dataset_memberships_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id"),
	CONSTRAINT "dataset_role" CHECK ("dataset_memberships"."role" in ('consumer','curator','reviewer','administrator'))
);

--> statement-breakpoint
CREATE TABLE "dataset_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"current_revision_id" uuid,
	"canonical_id" uuid,
	"suspended" boolean DEFAULT false NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_posts_workspace_id_id_unique" UNIQUE("workspace_id","id")
);

--> statement-breakpoint
CREATE TABLE "dataset_recordings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"uploader_id" text NOT NULL,
	"filename" text NOT NULL,
	"media_type" text NOT NULL,
	"bytes" bigint NOT NULL,
	"captured_at" timestamp with time zone,
	"object_key" text NOT NULL,
	"sha256" text,
	"upload_state" text DEFAULT 'initiated' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"frames" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"declaration" text NOT NULL,
	"permissions" jsonb DEFAULT '{"internalReview":"unknown","externalModel":"unknown","downstreamUse":"unknown"}'::jsonb NOT NULL,
	"permission_version" integer DEFAULT 1 NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"cancelled" boolean DEFAULT false NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_recordings_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "dataset_positive_bytes" CHECK ("dataset_recordings"."bytes" > 0)
);

--> statement-breakpoint
CREATE TABLE "dataset_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"observed" jsonb NOT NULL,
	"patterns" jsonb,
	"model_versions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"state" text DEFAULT 'needs_review' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_revisions_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "dataset_review_state" CHECK ("dataset_revisions"."state" in ('needs_review','approved','rejected'))
);

--> statement-breakpoint
CREATE TABLE "dataset_workspaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"epoch" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

--> statement-breakpoint
ALTER TABLE "dataset_budget" ADD CONSTRAINT "dataset_budget_workspace_id_dataset_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."dataset_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_decisions" ADD CONSTRAINT "dataset_decisions_workspace_id_dataset_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."dataset_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_duplicates" ADD CONSTRAINT "dataset_duplicates_workspace_id_left_id_dataset_posts_workspace_id_id_fk" FOREIGN KEY ("workspace_id","left_id") REFERENCES "public"."dataset_posts"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_duplicates" ADD CONSTRAINT "dataset_duplicates_workspace_id_right_id_dataset_posts_workspace_id_id_fk" FOREIGN KEY ("workspace_id","right_id") REFERENCES "public"."dataset_posts"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_embeddings" ADD CONSTRAINT "dataset_embeddings_workspace_id_revision_id_dataset_revisions_workspace_id_id_fk" FOREIGN KEY ("workspace_id","revision_id") REFERENCES "public"."dataset_revisions"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_evidence" ADD CONSTRAINT "dataset_evidence_workspace_id_post_id_dataset_posts_workspace_id_id_fk" FOREIGN KEY ("workspace_id","post_id") REFERENCES "public"."dataset_posts"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_evidence" ADD CONSTRAINT "dataset_evidence_workspace_id_recording_id_dataset_recordings_workspace_id_id_fk" FOREIGN KEY ("workspace_id","recording_id") REFERENCES "public"."dataset_recordings"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_exports" ADD CONSTRAINT "dataset_exports_workspace_id_dataset_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."dataset_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_idempotency" ADD CONSTRAINT "dataset_idempotency_workspace_id_dataset_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."dataset_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_jobs" ADD CONSTRAINT "dataset_jobs_workspace_id_dataset_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."dataset_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_jobs" ADD CONSTRAINT "dataset_jobs_workspace_id_recording_id_dataset_recordings_workspace_id_id_fk" FOREIGN KEY ("workspace_id","recording_id") REFERENCES "public"."dataset_recordings"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_memberships" ADD CONSTRAINT "dataset_memberships_workspace_id_dataset_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."dataset_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_posts" ADD CONSTRAINT "dataset_posts_workspace_id_dataset_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."dataset_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_posts" ADD CONSTRAINT "dataset_posts_workspace_id_canonical_id_dataset_posts_workspace_id_id_fk" FOREIGN KEY ("workspace_id","canonical_id") REFERENCES "public"."dataset_posts"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_recordings" ADD CONSTRAINT "dataset_recordings_workspace_id_dataset_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."dataset_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_revisions" ADD CONSTRAINT "dataset_revisions_workspace_id_post_id_dataset_posts_workspace_id_id_fk" FOREIGN KEY ("workspace_id","post_id") REFERENCES "public"."dataset_posts"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "dataset_evidence_workspace_id_post_id_index" ON "dataset_evidence" USING btree ("workspace_id","post_id");
--> statement-breakpoint
CREATE INDEX "dataset_exports_workspace_id_created_at_index" ON "dataset_exports" USING btree ("workspace_id","created_at");
--> statement-breakpoint
CREATE INDEX "dataset_jobs_status_available_at_index" ON "dataset_jobs" USING btree ("status","available_at");
--> statement-breakpoint
CREATE INDEX "dataset_posts_workspace_id_created_at_id_index" ON "dataset_posts" USING btree ("workspace_id","created_at","id");
--> statement-breakpoint
CREATE INDEX "dataset_recordings_workspace_id_created_at_id_index" ON "dataset_recordings" USING btree ("workspace_id","created_at","id");