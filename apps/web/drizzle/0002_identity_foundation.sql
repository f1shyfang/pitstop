ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_email_unique";
ALTER TABLE "users" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "users" ADD COLUMN "clerk_user_id" varchar(255);
ALTER TABLE "users" ADD COLUMN "display_name" varchar(200);
ALTER TABLE "users" ADD COLUMN "image_url" varchar(2048);
ALTER TABLE "users" ADD COLUMN "profile_synced_at" timestamptz;
ALTER TABLE "users" ADD CONSTRAINT "users_clerk_user_id_unique" UNIQUE ("clerk_user_id");
CREATE TABLE "identity_workspaces" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" varchar(80) NOT NULL,
  "owner_user_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  CONSTRAINT "identity_workspaces_version_positive" CHECK ("version" >= 1)
);
CREATE TABLE "identity_memberships" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "identity_workspaces"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "joined_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "identity_memberships_workspace_user_unique" UNIQUE ("workspace_id", "user_id"),
  CONSTRAINT "identity_memberships_workspace_id_unique" UNIQUE ("workspace_id", "id")
);
ALTER TABLE "identity_workspaces" ADD CONSTRAINT "identity_workspaces_owner_membership_fk" FOREIGN KEY ("id", "owner_user_id") REFERENCES "identity_memberships"("workspace_id", "user_id") DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX "identity_memberships_user_joined_idx" ON "identity_memberships"("user_id", "joined_at", "workspace_id");
CREATE TABLE "identity_preferences" (
  "user_id" uuid PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE,
  "selected_workspace_id" uuid REFERENCES "identity_workspaces"("id") ON DELETE SET NULL,
  "timezone" varchar(64) DEFAULT 'UTC' NOT NULL,
  "region" char(2), "version" integer DEFAULT 1 NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL, "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "identity_preferences_version_positive" CHECK ("version" >= 1)
);
CREATE TABLE "identity_workspace_preferences" (
  "workspace_id" uuid PRIMARY KEY REFERENCES "identity_workspaces"("id") ON DELETE CASCADE,
  "language" varchar(32) DEFAULT 'English' NOT NULL,
  "notification_email_enabled" boolean DEFAULT true NOT NULL,
  "failed_posts" boolean DEFAULT true NOT NULL,
  "disclosure_review" boolean DEFAULT true NOT NULL,
  "version" integer DEFAULT 1 NOT NULL CHECK ("version" >= 1),
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE "identity_member_preferences" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL, "user_id" uuid NOT NULL,
  "ready_to_review" boolean DEFAULT true NOT NULL, "daily_digest" boolean DEFAULT true NOT NULL,
  "urgent_decisions" boolean DEFAULT true NOT NULL, "unfinished_work" boolean DEFAULT false NOT NULL,
  "usage_cap" boolean DEFAULT false NOT NULL, "social_accounts" boolean DEFAULT true NOT NULL,
  "version" integer DEFAULT 1 NOT NULL CHECK ("version" >= 1), "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "identity_member_preferences_workspace_user_unique" UNIQUE ("workspace_id", "user_id"),
  CONSTRAINT "identity_member_preferences_membership_fk" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "identity_memberships"("workspace_id", "user_id") ON DELETE CASCADE
);
CREATE INDEX "identity_member_preferences_user_idx" ON "identity_member_preferences"("user_id");
CREATE TABLE "identity_invitations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "identity_workspaces"("id") ON DELETE CASCADE,
  "email" varchar(254) NOT NULL, "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "key_id" varchar(32) NOT NULL, "nonce" varchar(64) NOT NULL, "token_hash" varchar(64) NOT NULL UNIQUE, "status" varchar(16) DEFAULT 'pending' NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL, "expires_at" timestamptz NOT NULL,
  "accepted_by" uuid REFERENCES "users"("id"), "accepted_at" timestamptz, "revoked_at" timestamptz,
  "attempt_sequence" integer DEFAULT 0 NOT NULL, "delivery_status" varchar(16) DEFAULT 'unavailable' NOT NULL,
  CONSTRAINT "identity_invitations_status_check" CHECK ("status" IN ('pending','accepted','revoked','expired')),
  CONSTRAINT "identity_invitations_workspace_id_unique" UNIQUE ("workspace_id", "id")
);
CREATE INDEX "identity_invitations_workspace_created_idx" ON "identity_invitations"("workspace_id", "created_at", "id");
CREATE UNIQUE INDEX "identity_invitations_workspace_pending_email_unique" ON "identity_invitations"("workspace_id", "email") WHERE "status" = 'pending';
CREATE TABLE "identity_invitation_attempts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL,
  "invitation_id" uuid NOT NULL,
  "sequence" integer NOT NULL, "status" varchar(16) DEFAULT 'queued' NOT NULL,
  "requested_by" uuid NOT NULL REFERENCES "users"("id"), "lease_token" uuid, "lease_expires_at" timestamptz,
  "provider_invitation_id" varchar(255), "outcome_code" varchar(64),
  "created_at" timestamptz DEFAULT now() NOT NULL, "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "identity_invitation_attempts_tenant_invite_fk" FOREIGN KEY ("workspace_id", "invitation_id") REFERENCES "identity_invitations"("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "identity_invitation_attempts_invitation_sequence_unique" UNIQUE ("invitation_id", "sequence"),
  CONSTRAINT "identity_invitation_attempt_status_check" CHECK ("status" IN ('queued','started','accepted','failed','unknown','cancelled'))
);
CREATE INDEX "identity_invitation_attempts_queue_idx" ON "identity_invitation_attempts"("status", "created_at");
CREATE UNIQUE INDEX "identity_invitation_attempts_active_unique" ON "identity_invitation_attempts"("invitation_id") WHERE "status" IN ('queued','started');
CREATE TABLE "identity_audit_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "identity_workspaces"("id") ON DELETE CASCADE,
  "actor_user_id" uuid REFERENCES "users"("id"), "actor_kind" varchar(8) NOT NULL,
  "action" varchar(100) NOT NULL, "target_type" varchar(40) NOT NULL, "target_id" varchar(120) NOT NULL,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL, "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "identity_audit_actor_kind_check" CHECK ("actor_kind" IN ('user','system'))
);
CREATE INDEX "identity_audit_workspace_created_idx" ON "identity_audit_events"("workspace_id", "created_at", "id");
CREATE TABLE "identity_operations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "actor_user_id" uuid NOT NULL REFERENCES "users"("id"), "operation_id" uuid NOT NULL,
  "payload_hash" varchar(64) NOT NULL, "result_workspace_id" uuid REFERENCES "identity_workspaces"("id") ON DELETE SET NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "identity_operations_actor_operation_unique" UNIQUE ("actor_user_id", "operation_id")
);
