CREATE TABLE "chat_conversations" (
	"id" uuid NOT NULL,
	"owner_id" text NOT NULL,
	"workspace" varchar(128) NOT NULL,
	"title" varchar(100) NOT NULL,
	"messages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"pending" text,
	"version" integer DEFAULT 0 NOT NULL,
	"active_token" uuid,
	"active_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_conversations_pkey" PRIMARY KEY("id")
);

--> statement-breakpoint
CREATE TABLE "dataset_budget" (
	"workspace_id" uuid NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"call_limit" integer NOT NULL,
	CONSTRAINT "dataset_budget_pkey" PRIMARY KEY("workspace_id"),
	CONSTRAINT "dataset_budget_positive" CHECK (call_limit >= 0 AND calls >= 0)
);

--> statement-breakpoint
CREATE TABLE "dataset_decisions" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"subject_id" uuid NOT NULL,
	"revision_id" uuid,
	"actor_id" text NOT NULL,
	"action" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_decisions_pkey" PRIMARY KEY("id")
);

--> statement-breakpoint
CREATE TABLE "dataset_duplicates" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"left_id" uuid NOT NULL,
	"right_id" uuid NOT NULL,
	"state" text DEFAULT 'open'::text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_duplicates_pkey" PRIMARY KEY("id"),
	CONSTRAINT "dataset_duplicates_workspace_id_left_id_right_id_unique" UNIQUE("workspace_id","left_id","right_id"),
	CONSTRAINT "dataset_duplicate_distinct_ids" CHECK (left_id <> right_id)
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
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"recording_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"occurrence_key" text NOT NULL,
	"frames" jsonb NOT NULL,
	"metrics" jsonb NOT NULL,
	"observed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_evidence_pkey" PRIMARY KEY("id"),
	CONSTRAINT "dataset_evidence_workspace_id_recording_id_generation_occurrenc" UNIQUE("workspace_id","recording_id","generation","occurrence_key")
);

--> statement-breakpoint
CREATE TABLE "dataset_exports" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"requester_id" text NOT NULL,
	"format" text NOT NULL,
	"filters" jsonb NOT NULL,
	"epoch" integer NOT NULL,
	"status" text DEFAULT 'pending'::text NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"object_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dataset_exports_pkey" PRIMARY KEY("id")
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
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"recording_id" uuid,
	"subject_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"manifest" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending'::text NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_token" uuid,
	"lease_expires_at" timestamp with time zone,
	"result" jsonb,
	"error" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_jobs_pkey" PRIMARY KEY("id"),
	CONSTRAINT "dataset_jobs_workspace_id_subject_id_stage_generation_manifest_" UNIQUE("workspace_id","subject_id","stage","generation","manifest"),
	CONSTRAINT "dataset_job_status" CHECK (status = ANY (ARRAY['pending'::text, 'processing'::text, 'succeeded'::text, 'failed'::text, 'cancelled'::text]))
);

--> statement-breakpoint
CREATE TABLE "dataset_memberships" (
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "dataset_memberships_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id"),
	CONSTRAINT "dataset_role" CHECK (role = ANY (ARRAY['consumer'::text, 'curator'::text, 'reviewer'::text, 'administrator'::text]))
);

--> statement-breakpoint
CREATE TABLE "dataset_posts" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"current_revision_id" uuid,
	"canonical_id" uuid,
	"suspended" boolean DEFAULT false NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_posts_pkey" PRIMARY KEY("id"),
	CONSTRAINT "dataset_posts_workspace_id_id_unique" UNIQUE("workspace_id","id")
);

--> statement-breakpoint
CREATE TABLE "dataset_recordings" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"uploader_id" text NOT NULL,
	"filename" text NOT NULL,
	"media_type" text NOT NULL,
	"bytes" bigint NOT NULL,
	"captured_at" timestamp with time zone,
	"object_key" text NOT NULL,
	"sha256" text,
	"upload_state" text DEFAULT 'initiated'::text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"frames" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"declaration" text NOT NULL,
	"permissions" jsonb DEFAULT '{"downstreamUse": "unknown", "externalModel": "unknown", "internalReview": "unknown"}'::jsonb NOT NULL,
	"permission_version" integer DEFAULT 1 NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"cancelled" boolean DEFAULT false NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_recordings_pkey" PRIMARY KEY("id"),
	CONSTRAINT "dataset_recordings_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "dataset_positive_bytes" CHECK (bytes > 0)
);

--> statement-breakpoint
CREATE TABLE "dataset_revisions" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"observed" jsonb NOT NULL,
	"patterns" jsonb,
	"model_versions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"state" text DEFAULT 'needs_review'::text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_revisions_pkey" PRIMARY KEY("id"),
	CONSTRAINT "dataset_revisions_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "dataset_review_state" CHECK (state = ANY (ARRAY['needs_review'::text, 'approved'::text, 'rejected'::text]))
);

--> statement-breakpoint
CREATE TABLE "dataset_workspaces" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"epoch" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dataset_workspaces_pkey" PRIMARY KEY("id")
);

--> statement-breakpoint
CREATE TABLE "identity_audit_events" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_user_id" uuid,
	"actor_kind" varchar(8) NOT NULL,
	"action" varchar(100) NOT NULL,
	"target_type" varchar(40) NOT NULL,
	"target_id" varchar(120) NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_audit_events_pkey" PRIMARY KEY("id"),
	CONSTRAINT "identity_audit_actor_kind_check" CHECK (actor_kind::text = ANY (ARRAY['user'::character varying, 'system'::character varying]::text[]))
);

--> statement-breakpoint
CREATE TABLE "identity_dataset_bindings" (
	"workspace_id" uuid NOT NULL,
	"dataset_workspace_id" uuid NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"approved_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_dataset_bindings_pkey" PRIMARY KEY("workspace_id"),
	CONSTRAINT "identity_dataset_bindings_positive_version" CHECK (version > 0)
);

--> statement-breakpoint
CREATE TABLE "identity_invitation_attempts" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"invitation_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"status" varchar(16) DEFAULT 'queued'::character varying NOT NULL,
	"requested_by" uuid NOT NULL,
	"lease_token" uuid,
	"lease_expires_at" timestamp with time zone,
	"provider_invitation_id" varchar(255),
	"outcome_code" varchar(64),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_invitation_attempts_pkey" PRIMARY KEY("id"),
	CONSTRAINT "identity_invitation_attempts_invitation_sequence_unique" UNIQUE("invitation_id","sequence"),
	CONSTRAINT "identity_invitation_attempt_sequence_positive" CHECK (sequence >= 1),
	CONSTRAINT "identity_invitation_attempt_status_check" CHECK (status::text = ANY (ARRAY['queued'::character varying, 'started'::character varying, 'accepted'::character varying, 'failed'::character varying, 'unknown'::character varying, 'cancelled'::character varying]::text[]))
);

--> statement-breakpoint
CREATE TABLE "identity_invitations" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"email" varchar(254) NOT NULL,
	"created_by" uuid NOT NULL,
	"key_id" varchar(32) NOT NULL,
	"nonce" varchar(64) NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"status" varchar(16) DEFAULT 'pending'::character varying NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_by" uuid,
	"accepted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"attempt_sequence" integer DEFAULT 0 NOT NULL,
	"delivery_status" varchar(16) DEFAULT 'unavailable'::character varying NOT NULL,
	CONSTRAINT "identity_invitations_pkey" PRIMARY KEY("id"),
	CONSTRAINT "identity_invitations_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "identity_invitations_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "identity_invitations_attempt_sequence_nonnegative" CHECK (attempt_sequence >= 0),
	CONSTRAINT "identity_invitations_delivery_status_check" CHECK (delivery_status::text = ANY (ARRAY['queued'::character varying, 'accepted'::character varying, 'failed'::character varying, 'unknown'::character varying, 'unavailable'::character varying]::text[])),
	CONSTRAINT "identity_invitations_exact_14_day_expiry_check" CHECK (expires_at = (created_at + '14 days'::interval)),
	CONSTRAINT "identity_invitations_state_timestamps_check" CHECK (status::text = 'pending'::text AND accepted_by IS NULL AND accepted_at IS NULL AND revoked_at IS NULL OR status::text = 'accepted'::text AND accepted_by IS NOT NULL AND accepted_at IS NOT NULL AND revoked_at IS NULL OR status::text = 'revoked'::text AND accepted_by IS NULL AND accepted_at IS NULL AND revoked_at IS NOT NULL OR status::text = 'expired'::text AND accepted_by IS NULL AND accepted_at IS NULL AND revoked_at IS NULL),
	CONSTRAINT "identity_invitations_status_check" CHECK (status::text = ANY (ARRAY['pending'::character varying, 'accepted'::character varying, 'revoked'::character varying, 'expired'::character varying]::text[]))
);

--> statement-breakpoint
CREATE TABLE "identity_member_preferences" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"ready_to_review" boolean DEFAULT true NOT NULL,
	"daily_digest" boolean DEFAULT true NOT NULL,
	"urgent_decisions" boolean DEFAULT true NOT NULL,
	"unfinished_work" boolean DEFAULT false NOT NULL,
	"usage_cap" boolean DEFAULT false NOT NULL,
	"social_accounts" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_member_preferences_pkey" PRIMARY KEY("id"),
	CONSTRAINT "identity_member_preferences_workspace_user_unique" UNIQUE("workspace_id","user_id")
);

--> statement-breakpoint
CREATE TABLE "identity_memberships" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_memberships_pkey" PRIMARY KEY("id"),
	CONSTRAINT "identity_memberships_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "identity_memberships_workspace_user_unique" UNIQUE("workspace_id","user_id")
);

--> statement-breakpoint
CREATE TABLE "identity_operations" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"payload_hash" varchar(64) NOT NULL,
	"result_workspace_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_operations_pkey" PRIMARY KEY("id"),
	CONSTRAINT "identity_operations_actor_operation_unique" UNIQUE("actor_user_id","operation_id")
);

--> statement-breakpoint
CREATE TABLE "identity_preferences" (
	"user_id" uuid NOT NULL,
	"selected_workspace_id" uuid,
	"timezone" varchar(64) DEFAULT 'UTC'::character varying NOT NULL,
	"region" char(2),
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_preferences_pkey" PRIMARY KEY("user_id"),
	CONSTRAINT "identity_preferences_version_positive" CHECK (version >= 1)
);

--> statement-breakpoint
CREATE TABLE "identity_workspace_preferences" (
	"workspace_id" uuid NOT NULL,
	"language" varchar(32) DEFAULT 'English'::character varying NOT NULL,
	"notification_email_enabled" boolean DEFAULT true NOT NULL,
	"failed_posts" boolean DEFAULT true NOT NULL,
	"disclosure_review" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_workspace_preferences_pkey" PRIMARY KEY("workspace_id")
);

--> statement-breakpoint
CREATE TABLE "identity_workspaces" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(80) NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "identity_workspaces_pkey" PRIMARY KEY("id"),
	CONSTRAINT "identity_workspaces_version_positive" CHECK (version >= 1)
);

--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"email" varchar(254),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"clerk_user_id" varchar(255),
	"display_name" varchar(200),
	"image_url" varchar(2048),
	"profile_synced_at" timestamp with time zone,
	CONSTRAINT "users_pkey" PRIMARY KEY("id"),
	CONSTRAINT "users_clerk_user_id_unique" UNIQUE("clerk_user_id")
);

--> statement-breakpoint
ALTER TABLE "dataset_budget" ADD CONSTRAINT "dataset_budget_workspace_id_dataset_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."dataset_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_decisions" ADD CONSTRAINT "dataset_decisions_workspace_id_dataset_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."dataset_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_duplicates" ADD CONSTRAINT "dataset_duplicates_workspace_id_left_id_dataset_posts_workspace" FOREIGN KEY ("workspace_id","left_id") REFERENCES "public"."dataset_posts"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_duplicates" ADD CONSTRAINT "dataset_duplicates_workspace_id_right_id_dataset_posts_workspac" FOREIGN KEY ("workspace_id","right_id") REFERENCES "public"."dataset_posts"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_embeddings" ADD CONSTRAINT "dataset_embeddings_workspace_id_revision_id_dataset_revisions_w" FOREIGN KEY ("workspace_id","revision_id") REFERENCES "public"."dataset_revisions"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_evidence" ADD CONSTRAINT "dataset_evidence_workspace_id_post_id_dataset_posts_workspace_i" FOREIGN KEY ("workspace_id","post_id") REFERENCES "public"."dataset_posts"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_evidence" ADD CONSTRAINT "dataset_evidence_workspace_id_recording_id_dataset_recordings_w" FOREIGN KEY ("workspace_id","recording_id") REFERENCES "public"."dataset_recordings"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_exports" ADD CONSTRAINT "dataset_exports_workspace_id_dataset_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."dataset_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_idempotency" ADD CONSTRAINT "dataset_idempotency_workspace_id_dataset_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."dataset_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_jobs" ADD CONSTRAINT "dataset_jobs_workspace_id_dataset_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."dataset_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_jobs" ADD CONSTRAINT "dataset_jobs_workspace_id_recording_id_dataset_recordings_works" FOREIGN KEY ("workspace_id","recording_id") REFERENCES "public"."dataset_recordings"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_memberships" ADD CONSTRAINT "dataset_memberships_workspace_id_dataset_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."dataset_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_posts" ADD CONSTRAINT "dataset_posts_workspace_id_canonical_id_dataset_posts_workspace" FOREIGN KEY ("workspace_id","canonical_id") REFERENCES "public"."dataset_posts"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_posts" ADD CONSTRAINT "dataset_posts_workspace_id_dataset_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."dataset_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_recordings" ADD CONSTRAINT "dataset_recordings_workspace_id_dataset_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."dataset_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dataset_revisions" ADD CONSTRAINT "dataset_revisions_workspace_id_post_id_dataset_posts_workspace_" FOREIGN KEY ("workspace_id","post_id") REFERENCES "public"."dataset_posts"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_audit_events" ADD CONSTRAINT "identity_audit_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_audit_events" ADD CONSTRAINT "identity_audit_events_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_dataset_bindings" ADD CONSTRAINT "identity_dataset_bindings_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_dataset_bindings" ADD CONSTRAINT "identity_dataset_bindings_dataset_workspace_id_dataset_workspac" FOREIGN KEY ("dataset_workspace_id") REFERENCES "public"."dataset_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_dataset_bindings" ADD CONSTRAINT "identity_dataset_bindings_workspace_id_identity_workspaces_id_f" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_invitation_attempts" ADD CONSTRAINT "identity_invitation_attempts_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_invitation_attempts" ADD CONSTRAINT "identity_invitation_attempts_tenant_invite_fk" FOREIGN KEY ("workspace_id","invitation_id") REFERENCES "public"."identity_invitations"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_invitations" ADD CONSTRAINT "identity_invitations_accepted_by_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_invitations" ADD CONSTRAINT "identity_invitations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_invitations" ADD CONSTRAINT "identity_invitations_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_member_preferences" ADD CONSTRAINT "identity_member_preferences_membership_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."identity_memberships"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_member_preferences" ADD CONSTRAINT "identity_member_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_member_preferences" ADD CONSTRAINT "identity_member_preferences_workspace_id_identity_workspaces_id" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_memberships" ADD CONSTRAINT "identity_memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_memberships" ADD CONSTRAINT "identity_memberships_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_operations" ADD CONSTRAINT "identity_operations_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_operations" ADD CONSTRAINT "identity_operations_result_workspace_id_identity_workspaces_id_" FOREIGN KEY ("result_workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_preferences" ADD CONSTRAINT "identity_preferences_selected_workspace_id_identity_workspaces_" FOREIGN KEY ("selected_workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_preferences" ADD CONSTRAINT "identity_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_workspace_preferences" ADD CONSTRAINT "identity_workspace_preferences_workspace_id_identity_workspaces" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_workspaces" ADD CONSTRAINT "identity_workspaces_owner_membership_fk" FOREIGN KEY ("id","owner_user_id") REFERENCES "public"."identity_memberships"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "identity_workspaces" ADD CONSTRAINT "identity_workspaces_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "chat_owner_workspace_updated_idx" ON "chat_conversations" USING btree (owner_id,workspace,updated_at DESC NULLS LAST,id);
--> statement-breakpoint
CREATE INDEX "dataset_evidence_workspace_id_post_id_index" ON "dataset_evidence" USING btree (workspace_id,post_id);
--> statement-breakpoint
CREATE INDEX "dataset_exports_workspace_id_created_at_index" ON "dataset_exports" USING btree (workspace_id,created_at);
--> statement-breakpoint
CREATE INDEX "dataset_jobs_status_available_at_index" ON "dataset_jobs" USING btree (status,available_at);
--> statement-breakpoint
CREATE INDEX "dataset_posts_workspace_id_created_at_id_index" ON "dataset_posts" USING btree (workspace_id,created_at,id);
--> statement-breakpoint
CREATE INDEX "dataset_recordings_workspace_id_created_at_id_index" ON "dataset_recordings" USING btree (workspace_id,created_at,id);
--> statement-breakpoint
CREATE INDEX "identity_audit_workspace_created_idx" ON "identity_audit_events" USING btree (workspace_id,created_at,id);
--> statement-breakpoint
CREATE UNIQUE INDEX "identity_dataset_bindings_active_dataset_unique" ON "identity_dataset_bindings" USING btree (dataset_workspace_id) WHERE enabled;
--> statement-breakpoint
CREATE UNIQUE INDEX "identity_invitation_attempts_active_unique" ON "identity_invitation_attempts" USING btree (invitation_id) WHERE status::text = ANY (ARRAY['queued'::character varying, 'started'::character varying]::text[]);
--> statement-breakpoint
CREATE INDEX "identity_invitation_attempts_queue_idx" ON "identity_invitation_attempts" USING btree (status,created_at);
--> statement-breakpoint
CREATE INDEX "identity_invitations_workspace_created_idx" ON "identity_invitations" USING btree (workspace_id,created_at,id);
--> statement-breakpoint
CREATE UNIQUE INDEX "identity_invitations_workspace_pending_email_unique" ON "identity_invitations" USING btree (workspace_id,email) WHERE status::text = 'pending'::text;
--> statement-breakpoint
CREATE INDEX "identity_member_preferences_user_idx" ON "identity_member_preferences" USING btree (user_id);
--> statement-breakpoint
CREATE INDEX "identity_memberships_user_joined_idx" ON "identity_memberships" USING btree (user_id,joined_at,workspace_id);