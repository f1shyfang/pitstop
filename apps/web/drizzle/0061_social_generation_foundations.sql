CREATE TABLE "creative_social_acceptances" (
	"workspace_id" uuid NOT NULL,
	"acceptance_id" text NOT NULL,
	"set_id" text NOT NULL,
	"selection_version" integer NOT NULL,
	"revision_id" text NOT NULL,
	"validation_id" text NOT NULL,
	"state" text DEFAULT 'valid' NOT NULL,
	"warning_acknowledgements" text[] NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_acceptances_pk" PRIMARY KEY("workspace_id","acceptance_id"),
	CONSTRAINT "social_acceptance_valid" CHECK (state='valid')
);
--> statement-breakpoint
CREATE TABLE "creative_social_attempt_receipts" (
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"operation_id" varchar(200) NOT NULL,
	"attempt_id" uuid NOT NULL,
	"operation_version" integer NOT NULL,
	"reservation_id" text NOT NULL,
	"lease" text NOT NULL,
	"step" text NOT NULL,
	"attempt" integer NOT NULL,
	"recovery" boolean NOT NULL,
	"outcome" text NOT NULL,
	"requested_model_id" text NOT NULL,
	"served_model_id" text,
	"provider_response_id" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_attempt_receipts_pk" PRIMARY KEY("workspace_id","actor_id","operation_id","attempt_id","operation_version"),
	CONSTRAINT "social_attempt_bounds" CHECK (operation_version > 0 and attempt > 0 and lease <> '' and step <> '' and requested_model_id <> '' and input_tokens >= 0 and output_tokens >= 0),
	CONSTRAINT "social_attempt_outcome" CHECK (outcome in ('submission_intent','response','known_invalid_response','known_not_submitted','provider_unknown'))
);
--> statement-breakpoint
CREATE TABLE "creative_social_brief_versions" (
	"workspace_id" uuid NOT NULL,
	"brief_id" text NOT NULL,
	"revision" text NOT NULL,
	"head_version" integer NOT NULL,
	"is_head" boolean DEFAULT true NOT NULL,
	"fields" jsonb NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_brief_versions_pk" PRIMARY KEY("workspace_id","brief_id","revision"),
	CONSTRAINT "social_brief_head_version" UNIQUE("workspace_id","brief_id","head_version"),
	CONSTRAINT "social_brief_version_input" CHECK (head_version > 0 and jsonb_typeof(fields) = 'object')
);
--> statement-breakpoint
CREATE TABLE "creative_social_briefs" (
	"workspace_id" uuid NOT NULL,
	"brief_id" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "social_briefs_pk" PRIMARY KEY("workspace_id","brief_id")
);
--> statement-breakpoint
CREATE TABLE "creative_social_cleanup" (
	"workspace_id" uuid NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" text NOT NULL,
	"purge_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_cleanup_pk" PRIMARY KEY("workspace_id","resource_type","resource_id"),
	CONSTRAINT "social_cleanup_partials" CHECK (resource_type <> 'diagnostic_partial' or purge_at <= created_at + interval '24 hours')
);
--> statement-breakpoint
CREATE TABLE "creative_social_contexts" (
	"workspace_id" uuid NOT NULL,
	"context_id" text NOT NULL,
	"brief_id" text NOT NULL,
	"brief_revision" text NOT NULL,
	"parent_id" text,
	"actor_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"mode" text NOT NULL,
	"use" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"dependencies" jsonb NOT NULL,
	"signature" text NOT NULL,
	"admission_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_contexts_pk" PRIMARY KEY("workspace_id","context_id"),
	CONSTRAINT "social_context_brief" UNIQUE("workspace_id","brief_id","brief_revision","context_id"),
	CONSTRAINT "social_context_stage" UNIQUE("workspace_id","brief_id","brief_revision","context_id","stage"),
	CONSTRAINT "social_context_shape" CHECK (jsonb_typeof(evidence) = 'object' and stage in ('preparation','preview','confirmed') and mode in ('brand_only','rag') and "use" in ('generation','revision_recovery') and signature <> ''),
	CONSTRAINT "social_context_window" CHECK (case when stage='confirmed' and "use"='generation' then admission_until is not null and admission_until > created_at and admission_until <= created_at + interval '30 minutes' else admission_until is null end)
);
--> statement-breakpoint
CREATE TABLE "creative_social_delivery_attempts" (
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"operation_id" varchar(200) NOT NULL,
	"evidence_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"operation_version" integer NOT NULL,
	CONSTRAINT "social_delivery_attempts_pk" PRIMARY KEY("evidence_id","attempt_id")
);
--> statement-breakpoint
CREATE TABLE "creative_social_delivery_receipts" (
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"operation_id" varchar(200) NOT NULL,
	"evidence_id" uuid PRIMARY KEY NOT NULL,
	"reservation_id" text NOT NULL,
	"purpose" text NOT NULL,
	"input_hash" text NOT NULL,
	"request_hash" text NOT NULL,
	"operation_version" integer NOT NULL,
	"settlement_policy_version" text NOT NULL,
	"outcome" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_delivery_operation" UNIQUE("workspace_id","actor_id","operation_id","evidence_id"),
	CONSTRAINT "social_delivery_outcome" CHECK (operation_version > 0 and settlement_policy_version <> '' and outcome in ('delivered','confirmed_failure','unknown'))
);
--> statement-breakpoint
CREATE TABLE "creative_social_draft_sets" (
	"workspace_id" uuid NOT NULL,
	"set_id" text NOT NULL,
	"brief_id" text NOT NULL,
	"brief_revision" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "social_draft_sets_pk" PRIMARY KEY("workspace_id","set_id"),
	CONSTRAINT "social_set_brief" UNIQUE("workspace_id","brief_id","brief_revision","set_id")
);
--> statement-breakpoint
CREATE TABLE "creative_social_health" (
	"workspace_id" uuid NOT NULL,
	"deployment_id" text NOT NULL,
	"model_manifest_version" text NOT NULL,
	"stage_plan_version" text NOT NULL,
	"settlement_policy_version" text NOT NULL,
	"worker_checked_at" timestamp with time zone NOT NULL,
	"settlement_checked_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "social_health_pk" PRIMARY KEY("workspace_id","deployment_id"),
	CONSTRAINT "social_health_window" CHECK (expires_at > greatest(worker_checked_at,settlement_checked_at))
);
--> statement-breakpoint
CREATE TABLE "creative_social_operation_bindings" (
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"operation_id" varchar(200) NOT NULL,
	"clerk_user_id" text NOT NULL,
	"membership_id" uuid NOT NULL,
	"permission_version" integer NOT NULL,
	"dataset_workspace_id" uuid NOT NULL,
	"binding_version" integer NOT NULL,
	"membership_version" integer NOT NULL,
	"context_id" text NOT NULL,
	"brief_id" text NOT NULL,
	"brief_revision" text NOT NULL,
	"brief_head_version" integer NOT NULL,
	"platform" text NOT NULL,
	"subject" jsonb NOT NULL,
	"mode" text NOT NULL,
	"use" text NOT NULL,
	"target" jsonb,
	"purpose" text NOT NULL,
	"input_hash" text NOT NULL,
	"request_hash" text NOT NULL,
	"model_manifest_version" text NOT NULL,
	"stage_plan_version" text NOT NULL,
	"policy_version" text NOT NULL,
	"quote_id" uuid NOT NULL,
	"reservation_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_operation_bindings_pk" PRIMARY KEY("workspace_id","actor_id","operation_id"),
	CONSTRAINT "social_binding_hold" UNIQUE("workspace_id","reservation_id"),
	CONSTRAINT "social_binding_operation_hold" UNIQUE("workspace_id","actor_id","operation_id","reservation_id"),
	CONSTRAINT "social_binding_evidence" UNIQUE("workspace_id","actor_id","operation_id","reservation_id","input_hash","request_hash","purpose"),
	CONSTRAINT "social_binding_source" UNIQUE("workspace_id","actor_id","operation_id","context_id","brief_id","brief_revision"),
	CONSTRAINT "social_binding_identity" CHECK (operation_id <> '' and clerk_user_id <> '' and binding_version > 0 and membership_version > 0 and permission_version > 0 and brief_head_version > 0 and (reservation_id is null or reservation_id <> '')),
	CONSTRAINT "social_binding_scope" CHECK (platform in ('x','linkedin') and mode in ('brand_only','rag') and jsonb_typeof(subject)='object' and input_hash ~ '^[0-9a-f]{64}$' and request_hash ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "social_binding_use" CHECK (("use"='generation' and target is null and purpose in ('prepare','full','refine','validate')) or ("use"='revision_recovery' and target is not null and jsonb_typeof(target)='object' and target ?& array['variantId','revisionId','textHash','selectionVersion'] and purpose in ('recovery_prepare','validate')))
);
--> statement-breakpoint
CREATE TABLE "creative_social_operation_work" (
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"operation_id" varchar(200) NOT NULL,
	"context_id" text NOT NULL,
	"brief_id" text NOT NULL,
	"brief_revision" text NOT NULL,
	"work" jsonb NOT NULL,
	CONSTRAINT "social_operation_work_pk" PRIMARY KEY("workspace_id","actor_id","operation_id"),
	CONSTRAINT "social_work_shape" CHECK (jsonb_typeof(work)='object' and not (work ?| array['actor','sessionId','credentials','prompt']))
);
--> statement-breakpoint
CREATE TABLE "creative_social_permissions" (
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"clerk_user_id" text NOT NULL,
	"can_read" boolean DEFAULT false NOT NULL,
	"can_write" boolean DEFAULT false NOT NULL,
	"can_generate" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "social_permissions_pk" PRIMARY KEY("workspace_id","actor_id"),
	CONSTRAINT "social_permissions_version" CHECK (version > 0 and clerk_user_id <> '')
);
--> statement-breakpoint
CREATE TABLE "creative_social_replay_tombstones" (
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"operation_id" varchar(200) NOT NULL,
	"input_hash" text NOT NULL,
	"erased" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_replay_tombstones_pk" PRIMARY KEY("workspace_id","actor_id","operation_id"),
	CONSTRAINT "social_replay_hash" CHECK (operation_id <> '' and input_hash ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "creative_social_revisions" (
	"workspace_id" uuid NOT NULL,
	"set_id" text NOT NULL,
	"variant_id" text NOT NULL,
	"revision_id" text NOT NULL,
	"parent_id" text,
	"brief_id" text NOT NULL,
	"brief_revision" text NOT NULL,
	"context_id" text NOT NULL,
	"context_stage" text DEFAULT 'confirmed' NOT NULL,
	"origin" text NOT NULL,
	"body" text NOT NULL,
	"is_head" boolean DEFAULT true NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_revisions_pk" PRIMARY KEY("workspace_id","revision_id"),
	CONSTRAINT "social_variant_revision" UNIQUE("workspace_id","set_id","variant_id","revision_id"),
	CONSTRAINT "social_revision_confirmed" CHECK (context_stage='confirmed'),
	CONSTRAINT "social_revision_origin" CHECK (origin in ('generated','edit','context_adoption') and parent_id is distinct from revision_id)
);
--> statement-breakpoint
CREATE TABLE "creative_social_rollouts" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"deployment_id" text NOT NULL,
	"brand_only" boolean DEFAULT false NOT NULL,
	"rag" boolean DEFAULT false NOT NULL,
	"approved_by" uuid NOT NULL,
	"approved_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "creative_social_selections" (
	"workspace_id" uuid NOT NULL,
	"set_id" text NOT NULL,
	"version" integer NOT NULL,
	"variant_id" text,
	"revision_id" text,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_selections_pk" PRIMARY KEY("workspace_id","set_id","version"),
	CONSTRAINT "social_selected_revision" UNIQUE("workspace_id","set_id","version","revision_id"),
	CONSTRAINT "social_selection_pair" CHECK (version >= 0 and (variant_id is null) = (revision_id is null))
);
--> statement-breakpoint
CREATE TABLE "creative_social_validations" (
	"workspace_id" uuid NOT NULL,
	"revision_id" text NOT NULL,
	"validation_id" text NOT NULL,
	"context_signature" text NOT NULL,
	"signature" text NOT NULL,
	"checker_policy" text NOT NULL,
	"state" text NOT NULL,
	"findings" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_validations_pk" PRIMARY KEY("workspace_id","validation_id"),
	CONSTRAINT "social_validated_revision" UNIQUE("workspace_id","revision_id","validation_id","state"),
	CONSTRAINT "social_validation_state" CHECK (state in ('valid','blocked','unavailable'))
);
--> statement-breakpoint
CREATE TABLE "brand_social_attestations" (
	"workspace_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"product_id" uuid,
	"speaker_id" text,
	"source_id" text NOT NULL,
	"permission_version" integer NOT NULL,
	"revision" text NOT NULL,
	"source_fingerprint" text NOT NULL,
	"platform" text,
	"brief_id" text,
	"kind" text NOT NULL,
	"assertion" jsonb NOT NULL,
	"status" text NOT NULL,
	"processing" text NOT NULL,
	"public_output" text NOT NULL,
	"valid_from" timestamp with time zone,
	"valid_until" timestamp with time zone,
	"decided_by" uuid NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brand_social_attestations_pk" PRIMARY KEY("workspace_id","source_id","permission_version"),
	CONSTRAINT "brand_social_attestations_source" CHECK (source_id <> '' and revision <> '' and source_fingerprint <> '' and permission_version > 0 and jsonb_typeof(assertion) = 'object' and kind in ('identity','business_summary','support','rule')),
	CONSTRAINT "brand_social_attestations_scope" CHECK (platform in ('linkedin','x') and valid_from < valid_until),
	CONSTRAINT "brand_social_attestations_decision" CHECK (status in ('confirmed','unconfirmed','revoked') and processing in ('allowed','denied','unknown','revoked') and public_output in ('allowed','denied','unknown','revoked'))
);
--> statement-breakpoint
CREATE TABLE "brand_social_defaults" (
	"workspace_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"product_id" uuid,
	"speaker_id" text,
	"platform" text NOT NULL,
	"modes" text[] NOT NULL,
	"rule_policy_version" text NOT NULL,
	"mandatory_rule_ids" text[] NOT NULL,
	"approved_by" uuid NOT NULL,
	"version" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brand_social_defaults_pk" PRIMARY KEY("workspace_id"),
	CONSTRAINT "brand_social_defaults_scope" CHECK (version > 0 and platform in ('linkedin','x') and rule_policy_version <> '' and cardinality(modes) between 1 and 2 and modes <@ array['brand_only','rag']::text[])
);
--> statement-breakpoint
ALTER TABLE "creative_social_acceptances" ADD CONSTRAINT "creative_social_acceptances_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_acceptances" ADD CONSTRAINT "social_acceptance_selection_fk" FOREIGN KEY ("workspace_id","set_id","selection_version","revision_id") REFERENCES "public"."creative_social_selections"("workspace_id","set_id","version","revision_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_acceptances" ADD CONSTRAINT "social_acceptance_validation_fk" FOREIGN KEY ("workspace_id","revision_id","validation_id","state") REFERENCES "public"."creative_social_validations"("workspace_id","revision_id","validation_id","state") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_attempt_receipts" ADD CONSTRAINT "social_attempt_hold_fk" FOREIGN KEY ("workspace_id","actor_id","operation_id","reservation_id") REFERENCES "public"."creative_social_operation_bindings"("workspace_id","actor_id","operation_id","reservation_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_brief_versions" ADD CONSTRAINT "creative_social_brief_versions_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_brief_versions" ADD CONSTRAINT "social_brief_versions_brief_fk" FOREIGN KEY ("workspace_id","brief_id") REFERENCES "public"."creative_social_briefs"("workspace_id","brief_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_briefs" ADD CONSTRAINT "creative_social_briefs_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_briefs" ADD CONSTRAINT "creative_social_briefs_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_cleanup" ADD CONSTRAINT "creative_social_cleanup_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_contexts" ADD CONSTRAINT "creative_social_contexts_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_contexts" ADD CONSTRAINT "social_context_brief_fk" FOREIGN KEY ("workspace_id","brief_id","brief_revision") REFERENCES "public"."creative_social_brief_versions"("workspace_id","brief_id","revision") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_contexts" ADD CONSTRAINT "social_context_parent_fk" FOREIGN KEY ("workspace_id","brief_id","brief_revision","parent_id") REFERENCES "public"."creative_social_contexts"("workspace_id","brief_id","brief_revision","context_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_delivery_attempts" ADD CONSTRAINT "social_delivery_receipt_fk" FOREIGN KEY ("workspace_id","actor_id","operation_id","evidence_id") REFERENCES "public"."creative_social_delivery_receipts"("workspace_id","actor_id","operation_id","evidence_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_delivery_attempts" ADD CONSTRAINT "social_delivery_attempt_fk" FOREIGN KEY ("workspace_id","actor_id","operation_id","attempt_id","operation_version") REFERENCES "public"."creative_social_attempt_receipts"("workspace_id","actor_id","operation_id","attempt_id","operation_version") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_delivery_receipts" ADD CONSTRAINT "social_delivery_binding_fk" FOREIGN KEY ("workspace_id","actor_id","operation_id","reservation_id","input_hash","request_hash","purpose") REFERENCES "public"."creative_social_operation_bindings"("workspace_id","actor_id","operation_id","reservation_id","input_hash","request_hash","purpose") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_draft_sets" ADD CONSTRAINT "social_set_brief_fk" FOREIGN KEY ("workspace_id","brief_id","brief_revision") REFERENCES "public"."creative_social_brief_versions"("workspace_id","brief_id","revision") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_health" ADD CONSTRAINT "creative_social_health_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_operation_bindings" ADD CONSTRAINT "social_binding_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_operation_bindings" ADD CONSTRAINT "social_binding_actor_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_operation_work" ADD CONSTRAINT "social_work_binding_fk" FOREIGN KEY ("workspace_id","actor_id","operation_id","context_id","brief_id","brief_revision") REFERENCES "public"."creative_social_operation_bindings"("workspace_id","actor_id","operation_id","context_id","brief_id","brief_revision") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_operation_work" ADD CONSTRAINT "social_work_context_fk" FOREIGN KEY ("workspace_id","brief_id","brief_revision","context_id") REFERENCES "public"."creative_social_contexts"("workspace_id","brief_id","brief_revision","context_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_permissions" ADD CONSTRAINT "social_permissions_membership_fk" FOREIGN KEY ("workspace_id","actor_id") REFERENCES "public"."identity_memberships"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_replay_tombstones" ADD CONSTRAINT "social_replay_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_replay_tombstones" ADD CONSTRAINT "social_replay_actor_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_revisions" ADD CONSTRAINT "creative_social_revisions_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_revisions" ADD CONSTRAINT "social_revision_set_fk" FOREIGN KEY ("workspace_id","brief_id","brief_revision","set_id") REFERENCES "public"."creative_social_draft_sets"("workspace_id","brief_id","brief_revision","set_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_revisions" ADD CONSTRAINT "social_revision_context_fk" FOREIGN KEY ("workspace_id","brief_id","brief_revision","context_id","context_stage") REFERENCES "public"."creative_social_contexts"("workspace_id","brief_id","brief_revision","context_id","stage") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_revisions" ADD CONSTRAINT "social_revision_parent_fk" FOREIGN KEY ("workspace_id","set_id","variant_id","parent_id") REFERENCES "public"."creative_social_revisions"("workspace_id","set_id","variant_id","revision_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_rollouts" ADD CONSTRAINT "creative_social_rollouts_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_rollouts" ADD CONSTRAINT "creative_social_rollouts_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_selections" ADD CONSTRAINT "creative_social_selections_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_selections" ADD CONSTRAINT "social_selection_set_fk" FOREIGN KEY ("workspace_id","set_id") REFERENCES "public"."creative_social_draft_sets"("workspace_id","set_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_selections" ADD CONSTRAINT "social_selection_revision_fk" FOREIGN KEY ("workspace_id","set_id","variant_id","revision_id") REFERENCES "public"."creative_social_revisions"("workspace_id","set_id","variant_id","revision_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "creative_social_validations" ADD CONSTRAINT "social_validation_revision_fk" FOREIGN KEY ("workspace_id","revision_id") REFERENCES "public"."creative_social_revisions"("workspace_id","revision_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "brand_social_attestations" ADD CONSTRAINT "brand_social_attestations_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "brand_social_attestations" ADD CONSTRAINT "brand_social_attestations_profile_fk" FOREIGN KEY ("workspace_id","profile_id") REFERENCES "public"."brand_profiles"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "brand_social_attestations" ADD CONSTRAINT "brand_social_attestations_product_fk" FOREIGN KEY ("workspace_id","profile_id","product_id") REFERENCES "public"."brand_products"("workspace_id","profile_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "brand_social_attestations" ADD CONSTRAINT "brand_social_attestations_brief_fk" FOREIGN KEY ("workspace_id","brief_id") REFERENCES "public"."creative_social_briefs"("workspace_id","brief_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "brand_social_defaults" ADD CONSTRAINT "brand_social_defaults_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "brand_social_defaults" ADD CONSTRAINT "brand_social_defaults_profile_fk" FOREIGN KEY ("workspace_id","profile_id") REFERENCES "public"."brand_profiles"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "brand_social_defaults" ADD CONSTRAINT "brand_social_defaults_product_fk" FOREIGN KEY ("workspace_id","profile_id","product_id") REFERENCES "public"."brand_products"("workspace_id","profile_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "social_attempt_one_intent" ON "creative_social_attempt_receipts" USING btree ("workspace_id","actor_id","operation_id","step","attempt") WHERE outcome='submission_intent';
--> statement-breakpoint
CREATE UNIQUE INDEX "social_brief_one_head" ON "creative_social_brief_versions" USING btree ("workspace_id","brief_id") WHERE is_head;
--> statement-breakpoint
CREATE INDEX "social_cleanup_due" ON "creative_social_cleanup" USING btree ("purge_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "social_variant_one_head" ON "creative_social_revisions" USING btree ("workspace_id","set_id","variant_id") WHERE is_head;
--> statement-breakpoint
-- The heads may retire, a quote may acquire one reservation, and a replay
-- record may be marked erased. Every other change requires a new version.
-- Deletes remain available for the owner-authorized retention workflow.
CREATE FUNCTION guard_social_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_ARGV[0] = 'head' THEN
    IF OLD.is_head AND NOT NEW.is_head AND
       (to_jsonb(NEW) - 'is_head') = (to_jsonb(OLD) - 'is_head') THEN
      RETURN NEW;
    END IF;
  ELSIF TG_ARGV[0] = 'hold' THEN
    IF OLD.reservation_id IS NULL AND NEW.reservation_id IS NOT NULL AND
       (to_jsonb(NEW) - 'reservation_id') = (to_jsonb(OLD) - 'reservation_id') THEN
      RETURN NEW;
    END IF;
  ELSIF TG_ARGV[0] = 'erase' THEN
    IF NOT OLD.erased AND NEW.erased AND
       (to_jsonb(NEW) - 'erased') = (to_jsonb(OLD) - 'erased') THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'immutable social version' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER guard_social_head BEFORE UPDATE ON creative_social_brief_versions
  FOR EACH ROW EXECUTE FUNCTION guard_social_version('head');
--> statement-breakpoint
CREATE TRIGGER guard_social_head BEFORE UPDATE ON creative_social_revisions
  FOR EACH ROW EXECUTE FUNCTION guard_social_version('head');
--> statement-breakpoint
CREATE TRIGGER guard_social_hold BEFORE UPDATE ON creative_social_operation_bindings
  FOR EACH ROW EXECUTE FUNCTION guard_social_version('hold');
--> statement-breakpoint
CREATE TRIGGER guard_social_replay BEFORE UPDATE ON creative_social_replay_tombstones
  FOR EACH ROW EXECUTE FUNCTION guard_social_version('erase');
--> statement-breakpoint
CREATE TRIGGER guard_social_attestation BEFORE UPDATE ON brand_social_attestations
  FOR EACH ROW EXECUTE FUNCTION guard_social_version();
--> statement-breakpoint
CREATE TRIGGER guard_social_context BEFORE UPDATE ON creative_social_contexts
  FOR EACH ROW EXECUTE FUNCTION guard_social_version();
--> statement-breakpoint
CREATE TRIGGER guard_social_work BEFORE UPDATE ON creative_social_operation_work
  FOR EACH ROW EXECUTE FUNCTION guard_social_version();
--> statement-breakpoint
CREATE TRIGGER guard_social_selection BEFORE UPDATE ON creative_social_selections
  FOR EACH ROW EXECUTE FUNCTION guard_social_version();
--> statement-breakpoint
CREATE TRIGGER guard_social_validation BEFORE UPDATE ON creative_social_validations
  FOR EACH ROW EXECUTE FUNCTION guard_social_version();
--> statement-breakpoint
CREATE TRIGGER guard_social_acceptance BEFORE UPDATE ON creative_social_acceptances
  FOR EACH ROW EXECUTE FUNCTION guard_social_version();
--> statement-breakpoint
CREATE TRIGGER guard_social_attempt BEFORE UPDATE ON creative_social_attempt_receipts
  FOR EACH ROW EXECUTE FUNCTION guard_social_version();
--> statement-breakpoint
CREATE TRIGGER guard_social_delivery BEFORE UPDATE ON creative_social_delivery_receipts
  FOR EACH ROW EXECUTE FUNCTION guard_social_version();
--> statement-breakpoint
CREATE TRIGGER guard_social_delivery_link BEFORE UPDATE ON creative_social_delivery_attempts
  FOR EACH ROW EXECUTE FUNCTION guard_social_version();
