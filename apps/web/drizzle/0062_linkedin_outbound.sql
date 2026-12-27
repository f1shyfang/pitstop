CREATE TABLE "outbound_acceptances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"prospect_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"slot" text NOT NULL,
	"revision_id" uuid NOT NULL,
	"context_id" uuid NOT NULL,
	"validation_id" uuid NOT NULL,
	"identity" jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"invalidated_at" timestamp with time zone,
	"acknowledged_warning_ids" jsonb NOT NULL,
	CONSTRAINT "outbound_acceptances_ws_id" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
CREATE TABLE "outbound_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"job_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"fence" integer NOT NULL,
	"attempt_key" uuid NOT NULL,
	"provider_evidence" jsonb,
	"state" text NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	CONSTRAINT "outbound_attempts_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbound_attempt_ordinal" UNIQUE("workspace_id","job_id","ordinal"),
	CONSTRAINT "outbound_attempt_key" UNIQUE("workspace_id","attempt_key"),
	CONSTRAINT "outbound_attempt_bounds" CHECK ("outbound_attempts"."ordinal" between 1 and 3),
	CONSTRAINT "outbound_attempt_state" CHECK ("outbound_attempts"."state" in ('prepared','dispatched','unknown','succeeded','failed','expired'))
);
--> statement-breakpoint
CREATE TABLE "outbound_billing_commands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"obligation_id" uuid NOT NULL,
	"action" text NOT NULL,
	"action_key" text NOT NULL,
	"state" text NOT NULL,
	"acknowledged_at" timestamp with time zone,
	CONSTRAINT "outbound_commands_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbound_command_key" UNIQUE("workspace_id","action_key"),
	CONSTRAINT "outbound_command_action" UNIQUE("workspace_id","obligation_id","action"),
	CONSTRAINT "outbound_command_action_check" CHECK ("outbound_billing_commands"."action" in ('reserve','settle','release','reverse')),
	CONSTRAINT "outbound_command_state" CHECK ("outbound_billing_commands"."state" in ('prepared','unknown','acknowledged','rejected'))
);
--> statement-breakpoint
CREATE TABLE "outbound_brief_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"brief_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"snapshot" jsonb NOT NULL,
	CONSTRAINT "outbound_brief_revisions_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbound_brief_revisions_version" UNIQUE("workspace_id","brief_id","version")
);
--> statement-breakpoint
CREATE TABLE "outbound_briefs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "outbound_briefs_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbound_briefs_version" CHECK ("outbound_briefs"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "outbound_candidates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"draft_id" uuid NOT NULL,
	"slot" text NOT NULL,
	CONSTRAINT "outbound_candidates_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbound_candidates_slot_id" UNIQUE("workspace_id","draft_id","slot","id"),
	CONSTRAINT "outbound_candidate_slot" CHECK ("outbound_candidates"."slot" in ('note','initial','follow_up_1','follow_up_2'))
);
--> statement-breakpoint
CREATE TABLE "outbound_context_conflicts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"prospect_id" uuid NOT NULL,
	"context_id" uuid NOT NULL,
	"review_version" integer NOT NULL,
	"fact_ids" jsonb NOT NULL,
	"reason" text NOT NULL,
	"resolved_context_id" uuid,
	CONSTRAINT "outbound_conflicts_ws_id" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
CREATE TABLE "outbound_contexts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"prospect_id" uuid NOT NULL,
	"prospect_revision_id" uuid NOT NULL,
	"brief_revision_id" uuid NOT NULL,
	"snapshot" jsonb NOT NULL,
	"digest" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"confirmed_review_version" integer,
	CONSTRAINT "outbound_contexts_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbound_contexts_prospect_id" UNIQUE("workspace_id","prospect_id","id"),
	CONSTRAINT "outbound_context_status" CHECK ("outbound_contexts"."status" in ('pending','clear','blocked','unavailable','incomplete')),
	CONSTRAINT "outbound_context_confirmation" CHECK ("outbound_contexts"."confirmed_review_version" is null or ("outbound_contexts"."status"='clear' and "outbound_contexts"."confirmed_review_version"="outbound_contexts"."version"))
);
--> statement-breakpoint
CREATE TABLE "outbound_deletion_boundaries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resource_id" uuid NOT NULL,
	"kind" text NOT NULL,
	CONSTRAINT "outbound_deletion_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbound_deletion_resource" UNIQUE("workspace_id","kind","resource_id"),
	CONSTRAINT "outbound_deletion_kind" CHECK ("outbound_deletion_boundaries"."kind" in ('prospect','draft'))
);
--> statement-breakpoint
CREATE TABLE "outbound_draft_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"prospect_id" uuid NOT NULL,
	"context_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"context_epoch" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "outbound_drafts_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbound_drafts_prospect_id" UNIQUE("workspace_id","prospect_id","id"),
	CONSTRAINT "outbound_draft_mode" CHECK ("outbound_draft_sets"."mode" in ('connection_request','existing_connection')),
	CONSTRAINT "outbound_draft_version" CHECK ("outbound_draft_sets"."version">0 and "outbound_draft_sets"."context_epoch">0)
);
--> statement-breakpoint
CREATE TABLE "outbound_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"prospect_id" uuid NOT NULL,
	"draft_id" uuid,
	"request_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"cycle" integer DEFAULT 1 NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"fence" integer DEFAULT 0 NOT NULL,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"deadline" timestamp with time zone NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"disposition" text,
	CONSTRAINT "outbound_jobs_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbound_jobs_prospect_id" UNIQUE("workspace_id","prospect_id","id"),
	CONSTRAINT "outbound_jobs_request_cycle" UNIQUE("workspace_id","request_id","cycle"),
	CONSTRAINT "outbound_job_kind" CHECK ("outbound_jobs"."kind" in ('generation','context_review','validation')),
	CONSTRAINT "outbound_job_state" CHECK ("outbound_jobs"."state" in ('queued','running','settling','succeeded','blocked','failed','cancelled')),
	CONSTRAINT "outbound_job_bounds" CHECK ("outbound_jobs"."attempt_count" between 0 and 3 and "outbound_jobs"."fence">=0 and "outbound_jobs"."cycle">0)
);
--> statement-breakpoint
CREATE TABLE "outbound_billing_obligations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"request_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"reservation_id" uuid NOT NULL,
	"quote_id" uuid NOT NULL,
	"provider_evidence_id" uuid,
	"cleanup_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"quoted_amount" bigint NOT NULL,
	"policy_version" text NOT NULL,
	"action" text NOT NULL,
	"state" text NOT NULL,
	"disposition" text NOT NULL,
	"fence" integer DEFAULT 0 NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "outbound_obligations_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbound_obligation_request" UNIQUE("workspace_id","request_id"),
	CONSTRAINT "outbound_obligation_amount" CHECK ("outbound_billing_obligations"."quoted_amount">=0)
);
--> statement-breakpoint
CREATE TABLE "outbound_prospect_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"prospect_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"snapshot" jsonb NOT NULL,
	CONSTRAINT "outbound_prospect_revisions_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbound_prospect_revisions_parent_id" UNIQUE("workspace_id","prospect_id","id"),
	CONSTRAINT "outbound_prospect_revisions_version" UNIQUE("workspace_id","prospect_id","version")
);
--> statement-breakpoint
CREATE TABLE "outbound_prospects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "outbound_prospects_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbound_prospects_version" CHECK ("outbound_prospects"."version">0)
);
--> statement-breakpoint
CREATE TABLE "outbound_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"operation" text NOT NULL,
	"request_key" uuid NOT NULL,
	"body_digest" text NOT NULL,
	"resource_id" uuid NOT NULL,
	"resource_kind" text NOT NULL,
	CONSTRAINT "outbound_receipts_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbound_receipt_key" UNIQUE("workspace_id","actor_id","operation","request_key")
);
--> statement-breakpoint
CREATE TABLE "outbound_selections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"draft_id" uuid NOT NULL,
	"slot" text NOT NULL,
	"revision_id" uuid NOT NULL,
	CONSTRAINT "outbound_selections_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbound_selection_slot" UNIQUE("workspace_id","draft_id","slot")
);
--> statement-breakpoint
CREATE TABLE "outbound_staging" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"prospect_id" uuid NOT NULL,
	"draft_id" uuid,
	"job_id" uuid NOT NULL,
	"context_id" uuid NOT NULL,
	"fingerprint" jsonb,
	"payload" jsonb NOT NULL,
	CONSTRAINT "outbound_staging_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbound_staging_job" UNIQUE("workspace_id","job_id")
);
--> statement-breakpoint
CREATE TABLE "outbound_message_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"draft_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"slot" text NOT NULL,
	"text" text NOT NULL,
	"code_point_count" integer NOT NULL,
	"provenance" text NOT NULL,
	CONSTRAINT "outbound_text_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbound_text_slot_id" UNIQUE("workspace_id","draft_id","slot","id"),
	CONSTRAINT "outbound_text_storage" CHECK ("outbound_message_revisions"."code_point_count"=char_length("outbound_message_revisions"."text") and "outbound_message_revisions"."code_point_count"<=10000 and position(chr(13) in "outbound_message_revisions"."text")=0),
	CONSTRAINT "outbound_text_provenance" CHECK ("outbound_message_revisions"."provenance" in ('edited','generated'))
);
--> statement-breakpoint
CREATE TABLE "outbound_usage_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"job_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"cycle" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "outbound_usage_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbound_usage_job" UNIQUE("workspace_id","job_id"),
	CONSTRAINT "outbound_usage_kind" CHECK ("outbound_usage_events"."kind" in ('generation','validation'))
);
--> statement-breakpoint
CREATE TABLE "outbound_validations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"prospect_id" uuid NOT NULL,
	"draft_id" uuid,
	"context_id" uuid NOT NULL,
	"slot" text,
	"revision_id" uuid,
	"identity_digest" text NOT NULL,
	"identity" jsonb NOT NULL,
	"cycle" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"result" jsonb,
	CONSTRAINT "outbound_validations_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "outbound_validation_exact_text" UNIQUE("workspace_id","draft_id","slot","revision_id","context_id","id"),
	CONSTRAINT "outbound_validations_context_id" UNIQUE("workspace_id","context_id","id"),
	CONSTRAINT "outbound_validation_identity" UNIQUE("workspace_id","identity_digest"),
	CONSTRAINT "outbound_validation_text_scope" CHECK (("outbound_validations"."draft_id" is null and "outbound_validations"."slot" is null and "outbound_validations"."revision_id" is null) or ("outbound_validations"."draft_id" is not null and "outbound_validations"."slot" is not null and "outbound_validations"."revision_id" is not null)),
	CONSTRAINT "outbound_validation_status" CHECK ("outbound_validations"."status" in ('pending','pass','block','unavailable'))
);
--> statement-breakpoint
ALTER TABLE "outbound_acceptances" ADD CONSTRAINT "outbound_acceptances_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_acceptances" ADD CONSTRAINT "outbound_acceptances_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_acceptances" ADD CONSTRAINT "outbound_acceptances_workspace_id_prospect_id_draft_id_outbound_draft_sets_workspace_id_prospect_id_id_fk" FOREIGN KEY ("workspace_id","prospect_id","draft_id") REFERENCES "public"."outbound_draft_sets"("workspace_id","prospect_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_acceptances" ADD CONSTRAINT "outbound_acceptances_workspace_id_draft_id_slot_revision_id_outbound_message_revisions_workspace_id_draft_id_slot_id_fk" FOREIGN KEY ("workspace_id","draft_id","slot","revision_id") REFERENCES "public"."outbound_message_revisions"("workspace_id","draft_id","slot","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_acceptances" ADD CONSTRAINT "outbound_acceptances_workspace_id_prospect_id_context_id_outbound_contexts_workspace_id_prospect_id_id_fk" FOREIGN KEY ("workspace_id","prospect_id","context_id") REFERENCES "public"."outbound_contexts"("workspace_id","prospect_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_acceptances" ADD CONSTRAINT "outbound_acceptances_workspace_id_draft_id_slot_revision_id_context_id_validation_id_outbound_validations_workspace_id_draft_id_slot_revision_id_context_id_id_fk" FOREIGN KEY ("workspace_id","draft_id","slot","revision_id","context_id","validation_id") REFERENCES "public"."outbound_validations"("workspace_id","draft_id","slot","revision_id","context_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_attempts" ADD CONSTRAINT "outbound_attempts_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_attempts" ADD CONSTRAINT "outbound_attempts_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_attempts" ADD CONSTRAINT "outbound_attempts_workspace_id_job_id_outbound_jobs_workspace_id_id_fk" FOREIGN KEY ("workspace_id","job_id") REFERENCES "public"."outbound_jobs"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_billing_commands" ADD CONSTRAINT "outbound_billing_commands_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_billing_commands" ADD CONSTRAINT "outbound_billing_commands_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_billing_commands" ADD CONSTRAINT "outbound_billing_commands_workspace_id_obligation_id_outbound_billing_obligations_workspace_id_id_fk" FOREIGN KEY ("workspace_id","obligation_id") REFERENCES "public"."outbound_billing_obligations"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_brief_revisions" ADD CONSTRAINT "outbound_brief_revisions_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_brief_revisions" ADD CONSTRAINT "outbound_brief_revisions_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_brief_revisions" ADD CONSTRAINT "outbound_brief_revisions_workspace_id_brief_id_outbound_briefs_workspace_id_id_fk" FOREIGN KEY ("workspace_id","brief_id") REFERENCES "public"."outbound_briefs"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_briefs" ADD CONSTRAINT "outbound_briefs_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_briefs" ADD CONSTRAINT "outbound_briefs_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_candidates" ADD CONSTRAINT "outbound_candidates_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_candidates" ADD CONSTRAINT "outbound_candidates_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_candidates" ADD CONSTRAINT "outbound_candidates_workspace_id_draft_id_outbound_draft_sets_workspace_id_id_fk" FOREIGN KEY ("workspace_id","draft_id") REFERENCES "public"."outbound_draft_sets"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_context_conflicts" ADD CONSTRAINT "outbound_context_conflicts_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_context_conflicts" ADD CONSTRAINT "outbound_context_conflicts_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_context_conflicts" ADD CONSTRAINT "outbound_context_conflicts_workspace_id_prospect_id_context_id_outbound_contexts_workspace_id_prospect_id_id_fk" FOREIGN KEY ("workspace_id","prospect_id","context_id") REFERENCES "public"."outbound_contexts"("workspace_id","prospect_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_context_conflicts" ADD CONSTRAINT "outbound_context_conflicts_workspace_id_prospect_id_resolved_context_id_outbound_contexts_workspace_id_prospect_id_id_fk" FOREIGN KEY ("workspace_id","prospect_id","resolved_context_id") REFERENCES "public"."outbound_contexts"("workspace_id","prospect_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_contexts" ADD CONSTRAINT "outbound_contexts_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_contexts" ADD CONSTRAINT "outbound_contexts_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_contexts" ADD CONSTRAINT "outbound_contexts_workspace_id_prospect_id_prospect_revision_id_outbound_prospect_revisions_workspace_id_prospect_id_id_fk" FOREIGN KEY ("workspace_id","prospect_id","prospect_revision_id") REFERENCES "public"."outbound_prospect_revisions"("workspace_id","prospect_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_contexts" ADD CONSTRAINT "outbound_contexts_workspace_id_brief_revision_id_outbound_brief_revisions_workspace_id_id_fk" FOREIGN KEY ("workspace_id","brief_revision_id") REFERENCES "public"."outbound_brief_revisions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_deletion_boundaries" ADD CONSTRAINT "outbound_deletion_boundaries_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_deletion_boundaries" ADD CONSTRAINT "outbound_deletion_boundaries_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_draft_sets" ADD CONSTRAINT "outbound_draft_sets_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_draft_sets" ADD CONSTRAINT "outbound_draft_sets_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_draft_sets" ADD CONSTRAINT "outbound_draft_sets_workspace_id_prospect_id_context_id_outbound_contexts_workspace_id_prospect_id_id_fk" FOREIGN KEY ("workspace_id","prospect_id","context_id") REFERENCES "public"."outbound_contexts"("workspace_id","prospect_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_jobs" ADD CONSTRAINT "outbound_jobs_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_jobs" ADD CONSTRAINT "outbound_jobs_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_billing_obligations" ADD CONSTRAINT "outbound_billing_obligations_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_billing_obligations" ADD CONSTRAINT "outbound_billing_obligations_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_billing_obligations" ADD CONSTRAINT "outbound_billing_obligations_workspace_id_job_id_outbound_jobs_workspace_id_id_fk" FOREIGN KEY ("workspace_id","job_id") REFERENCES "public"."outbound_jobs"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_prospect_revisions" ADD CONSTRAINT "outbound_prospect_revisions_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_prospect_revisions" ADD CONSTRAINT "outbound_prospect_revisions_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_prospect_revisions" ADD CONSTRAINT "outbound_prospect_revisions_workspace_id_prospect_id_outbound_prospects_workspace_id_id_fk" FOREIGN KEY ("workspace_id","prospect_id") REFERENCES "public"."outbound_prospects"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_prospects" ADD CONSTRAINT "outbound_prospects_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_prospects" ADD CONSTRAINT "outbound_prospects_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_receipts" ADD CONSTRAINT "outbound_receipts_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_receipts" ADD CONSTRAINT "outbound_receipts_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_selections" ADD CONSTRAINT "outbound_selections_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_selections" ADD CONSTRAINT "outbound_selections_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_selections" ADD CONSTRAINT "outbound_selections_workspace_id_draft_id_slot_revision_id_outbound_message_revisions_workspace_id_draft_id_slot_id_fk" FOREIGN KEY ("workspace_id","draft_id","slot","revision_id") REFERENCES "public"."outbound_message_revisions"("workspace_id","draft_id","slot","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_staging" ADD CONSTRAINT "outbound_staging_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_staging" ADD CONSTRAINT "outbound_staging_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_staging" ADD CONSTRAINT "outbound_staging_workspace_id_prospect_id_draft_id_outbound_draft_sets_workspace_id_prospect_id_id_fk" FOREIGN KEY ("workspace_id","prospect_id","draft_id") REFERENCES "public"."outbound_draft_sets"("workspace_id","prospect_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_staging" ADD CONSTRAINT "outbound_staging_workspace_id_prospect_id_job_id_outbound_jobs_workspace_id_prospect_id_id_fk" FOREIGN KEY ("workspace_id","prospect_id","job_id") REFERENCES "public"."outbound_jobs"("workspace_id","prospect_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_staging" ADD CONSTRAINT "outbound_staging_workspace_id_prospect_id_context_id_outbound_contexts_workspace_id_prospect_id_id_fk" FOREIGN KEY ("workspace_id","prospect_id","context_id") REFERENCES "public"."outbound_contexts"("workspace_id","prospect_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_message_revisions" ADD CONSTRAINT "outbound_message_revisions_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_message_revisions" ADD CONSTRAINT "outbound_message_revisions_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_message_revisions" ADD CONSTRAINT "outbound_message_revisions_workspace_id_draft_id_slot_candidate_id_outbound_candidates_workspace_id_draft_id_slot_id_fk" FOREIGN KEY ("workspace_id","draft_id","slot","candidate_id") REFERENCES "public"."outbound_candidates"("workspace_id","draft_id","slot","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_usage_events" ADD CONSTRAINT "outbound_usage_events_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_usage_events" ADD CONSTRAINT "outbound_usage_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_usage_events" ADD CONSTRAINT "outbound_usage_events_workspace_id_job_id_outbound_jobs_workspace_id_id_fk" FOREIGN KEY ("workspace_id","job_id") REFERENCES "public"."outbound_jobs"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_validations" ADD CONSTRAINT "outbound_validations_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_validations" ADD CONSTRAINT "outbound_validations_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_validations" ADD CONSTRAINT "outbound_validations_workspace_id_draft_id_slot_revision_id_outbound_message_revisions_workspace_id_draft_id_slot_id_fk" FOREIGN KEY ("workspace_id","draft_id","slot","revision_id") REFERENCES "public"."outbound_message_revisions"("workspace_id","draft_id","slot","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_validations" ADD CONSTRAINT "outbound_validations_workspace_id_prospect_id_draft_id_outbound_draft_sets_workspace_id_prospect_id_id_fk" FOREIGN KEY ("workspace_id","prospect_id","draft_id") REFERENCES "public"."outbound_draft_sets"("workspace_id","prospect_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_validations" ADD CONSTRAINT "outbound_validations_workspace_id_prospect_id_context_id_outbound_contexts_workspace_id_prospect_id_id_fk" FOREIGN KEY ("workspace_id","prospect_id","context_id") REFERENCES "public"."outbound_contexts"("workspace_id","prospect_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "outbound_active_acceptance" ON "outbound_acceptances" USING btree ("workspace_id","draft_id","slot") WHERE "outbound_acceptances"."active";--> statement-breakpoint
CREATE INDEX "outbound_runnable" ON "outbound_jobs" USING btree ("state","available_at");--> statement-breakpoint
CREATE INDEX "outbound_usage_window" ON "outbound_usage_events" USING btree ("workspace_id","kind","created_at");
--> statement-breakpoint
CREATE FUNCTION outbound_draft_identity_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.prospect_id IS DISTINCT FROM OLD.prospect_id OR NEW.mode IS DISTINCT FROM OLD.mode THEN
  RAISE EXCEPTION 'outbound draft identity is immutable' USING ERRCODE='23514';
 END IF;
 IF NEW.context_id IS DISTINCT FROM OLD.context_id AND NEW.context_epoch <= OLD.context_epoch THEN
  RAISE EXCEPTION 'outbound context adoption must advance epoch' USING ERRCODE='23514';
 END IF;
 IF NEW.context_epoch < OLD.context_epoch THEN
  RAISE EXCEPTION 'outbound epoch cannot decrease' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER outbound_draft_identity BEFORE UPDATE ON outbound_draft_sets FOR EACH ROW EXECUTE FUNCTION outbound_draft_identity_immutable();
--> statement-breakpoint
CREATE FUNCTION outbound_slot_matches_mode() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_mode text;
BEGIN
 SELECT mode INTO parent_mode FROM outbound_draft_sets WHERE workspace_id=NEW.workspace_id AND id=NEW.draft_id;
 IF parent_mode IS NOT NULL AND NOT ((parent_mode='connection_request' AND NEW.slot='note') OR (parent_mode='existing_connection' AND NEW.slot IN ('initial','follow_up_1','follow_up_2'))) THEN
  RAISE EXCEPTION 'outbound slot does not match mode' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER outbound_candidate_mode BEFORE INSERT OR UPDATE ON outbound_candidates FOR EACH ROW EXECUTE FUNCTION outbound_slot_matches_mode();
