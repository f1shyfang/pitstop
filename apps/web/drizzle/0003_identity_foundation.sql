CREATE TABLE "identity_audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_user_id" uuid,
	"actor_kind" varchar(8) NOT NULL,
	"action" varchar(100) NOT NULL,
	"target_type" varchar(40) NOT NULL,
	"target_id" varchar(120) NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_audit_actor_kind_check" CHECK ("identity_audit_events"."actor_kind" IN ('user','system'))
);
--> statement-breakpoint
CREATE TABLE "identity_invitation_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"invitation_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"status" varchar(16) DEFAULT 'queued' NOT NULL,
	"requested_by" uuid NOT NULL,
	"lease_token" uuid,
	"lease_expires_at" timestamp with time zone,
	"provider_invitation_id" varchar(255),
	"outcome_code" varchar(64),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_invitation_attempts_invitation_sequence_unique" UNIQUE("invitation_id","sequence"),
	CONSTRAINT "identity_invitation_attempt_status_check" CHECK ("identity_invitation_attempts"."status" IN ('queued','started','accepted','failed','unknown','cancelled')),
	CONSTRAINT "identity_invitation_attempt_sequence_positive" CHECK ("identity_invitation_attempts"."sequence" >= 1)
);
--> statement-breakpoint
CREATE TABLE "identity_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"email" varchar(254) NOT NULL,
	"created_by" uuid NOT NULL,
	"key_id" varchar(32) NOT NULL,
	"nonce" varchar(64) NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_by" uuid,
	"accepted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"attempt_sequence" integer DEFAULT 0 NOT NULL,
	"delivery_status" varchar(16) DEFAULT 'unavailable' NOT NULL,
	CONSTRAINT "identity_invitations_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "identity_invitations_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "identity_invitations_status_check" CHECK ("identity_invitations"."status" IN ('pending','accepted','revoked','expired')),
	CONSTRAINT "identity_invitations_delivery_status_check" CHECK ("identity_invitations"."delivery_status" IN ('queued','accepted','failed','unknown','unavailable')),
	CONSTRAINT "identity_invitations_attempt_sequence_nonnegative" CHECK ("identity_invitations"."attempt_sequence" >= 0),
	CONSTRAINT "identity_invitations_exact_14_day_expiry_check" CHECK ("identity_invitations"."expires_at" = "identity_invitations"."created_at" + interval '14 days'),
	CONSTRAINT "identity_invitations_state_timestamps_check" CHECK ((
        ("identity_invitations"."status" = 'pending' and "identity_invitations"."accepted_by" is null and "identity_invitations"."accepted_at" is null and "identity_invitations"."revoked_at" is null) or
        ("identity_invitations"."status" = 'accepted' and "identity_invitations"."accepted_by" is not null and "identity_invitations"."accepted_at" is not null and "identity_invitations"."revoked_at" is null) or
        ("identity_invitations"."status" = 'revoked' and "identity_invitations"."accepted_by" is null and "identity_invitations"."accepted_at" is null and "identity_invitations"."revoked_at" is not null) or
        ("identity_invitations"."status" = 'expired' and "identity_invitations"."accepted_by" is null and "identity_invitations"."accepted_at" is null and "identity_invitations"."revoked_at" is null)
      ))
);
--> statement-breakpoint
CREATE TABLE "identity_member_preferences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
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
	CONSTRAINT "identity_member_preferences_workspace_user_unique" UNIQUE("workspace_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "identity_memberships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_memberships_workspace_user_unique" UNIQUE("workspace_id","user_id"),
	CONSTRAINT "identity_memberships_workspace_id_unique" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
CREATE TABLE "identity_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"payload_hash" varchar(64) NOT NULL,
	"result_workspace_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_operations_actor_operation_unique" UNIQUE("actor_user_id","operation_id")
);
--> statement-breakpoint
CREATE TABLE "identity_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"selected_workspace_id" uuid,
	"timezone" varchar(64) DEFAULT 'UTC' NOT NULL,
	"region" char(2),
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_preferences_version_positive" CHECK ("identity_preferences"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "identity_workspace_preferences" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"language" varchar(32) DEFAULT 'English' NOT NULL,
	"notification_email_enabled" boolean DEFAULT true NOT NULL,
	"failed_posts" boolean DEFAULT true NOT NULL,
	"disclosure_review" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity_workspaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(80) NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "identity_workspaces_version_positive" CHECK ("identity_workspaces"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_email_unique";--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "email" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "clerk_user_id" varchar(255);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "display_name" varchar(200);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "image_url" varchar(2048);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "profile_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "identity_audit_events" ADD CONSTRAINT "identity_audit_events_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_audit_events" ADD CONSTRAINT "identity_audit_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_invitation_attempts" ADD CONSTRAINT "identity_invitation_attempts_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_invitation_attempts" ADD CONSTRAINT "identity_invitation_attempts_tenant_invite_fk" FOREIGN KEY ("workspace_id","invitation_id") REFERENCES "public"."identity_invitations"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_invitations" ADD CONSTRAINT "identity_invitations_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_invitations" ADD CONSTRAINT "identity_invitations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_invitations" ADD CONSTRAINT "identity_invitations_accepted_by_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_member_preferences" ADD CONSTRAINT "identity_member_preferences_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_member_preferences" ADD CONSTRAINT "identity_member_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_member_preferences" ADD CONSTRAINT "identity_member_preferences_membership_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."identity_memberships"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_memberships" ADD CONSTRAINT "identity_memberships_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_memberships" ADD CONSTRAINT "identity_memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_operations" ADD CONSTRAINT "identity_operations_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_operations" ADD CONSTRAINT "identity_operations_result_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("result_workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_preferences" ADD CONSTRAINT "identity_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_preferences" ADD CONSTRAINT "identity_preferences_selected_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("selected_workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_workspace_preferences" ADD CONSTRAINT "identity_workspace_preferences_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_workspaces" ADD CONSTRAINT "identity_workspaces_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "identity_audit_workspace_created_idx" ON "identity_audit_events" USING btree ("workspace_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "identity_invitation_attempts_active_unique" ON "identity_invitation_attempts" USING btree ("invitation_id") WHERE "identity_invitation_attempts"."status" IN ('queued','started');--> statement-breakpoint
CREATE INDEX "identity_invitation_attempts_queue_idx" ON "identity_invitation_attempts" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "identity_invitations_workspace_created_idx" ON "identity_invitations" USING btree ("workspace_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "identity_invitations_workspace_pending_email_unique" ON "identity_invitations" USING btree ("workspace_id","email") WHERE "identity_invitations"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "identity_member_preferences_user_idx" ON "identity_member_preferences" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "identity_memberships_user_joined_idx" ON "identity_memberships" USING btree ("user_id","joined_at","workspace_id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_clerk_user_id_unique" UNIQUE("clerk_user_id");
--> statement-breakpoint
-- Drizzle 0.44 cannot express deferred foreign keys. Preserve the owner invariant.
ALTER TABLE "identity_workspaces" ADD CONSTRAINT "identity_workspaces_owner_membership_fk" FOREIGN KEY ("id", "owner_user_id") REFERENCES "identity_memberships"("workspace_id", "user_id") DEFERRABLE INITIALLY DEFERRED;
