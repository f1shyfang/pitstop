CREATE TABLE "intelligence_erasure_tombstones" (
	"workspace_id" uuid NOT NULL,
	"evidence_id" uuid NOT NULL,
	"key_id" varchar(64) NOT NULL,
	"token_kind" varchar(24) NOT NULL,
	"provider" varchar(48) DEFAULT '' NOT NULL,
	"provider_version" varchar(64) DEFAULT '' NOT NULL,
	"digest" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "intelligence_erasure_tombstones_pkey" PRIMARY KEY("workspace_id","evidence_id","token_kind","provider","provider_version","digest"),
	CONSTRAINT "intelligence_tombstone_key_check" CHECK (key_id ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "intelligence_tombstone_digest_check" CHECK (digest ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "intelligence_tombstone_kind_check" CHECK (token_kind IN ('external_id','source_url','excerpt','content')),
	CONSTRAINT "intelligence_tombstone_scope_check" CHECK ((token_kind = 'external_id' AND length(provider) > 0) OR (token_kind <> 'external_id' AND provider = '' AND provider_version = ''))
);
--> statement-breakpoint
CREATE TABLE "intelligence_evidence_erasures" (
	"workspace_id" uuid NOT NULL,
	"evidence_id" uuid NOT NULL,
	"key_id" varchar(64) NOT NULL,
	"protocol" varchar(32) DEFAULT 'intelligence-erasure-v1' NOT NULL,
	"reason" varchar(24) DEFAULT 'redacted' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "intelligence_evidence_erasures_pkey" PRIMARY KEY("workspace_id","evidence_id"),
	CONSTRAINT "intelligence_erasure_key_binding_uq" UNIQUE("workspace_id","evidence_id","key_id"),
	CONSTRAINT "intelligence_erasure_key_check" CHECK (key_id ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "intelligence_erasure_protocol_check" CHECK (protocol = 'intelligence-erasure-v1'),
	CONSTRAINT "intelligence_erasure_reason_check" CHECK (reason = 'redacted')
);
--> statement-breakpoint
ALTER TABLE "intelligence_erasure_tombstones" ADD CONSTRAINT "intelligence_tombstone_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_erasure_tombstones" ADD CONSTRAINT "intelligence_tombstone_coverage_fk" FOREIGN KEY ("workspace_id","evidence_id","key_id") REFERENCES "public"."intelligence_evidence_erasures"("workspace_id","evidence_id","key_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_evidence_erasures" ADD CONSTRAINT "intelligence_erasure_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_evidence_erasures" ADD CONSTRAINT "intelligence_erasure_evidence_fk" FOREIGN KEY ("workspace_id","evidence_id") REFERENCES "public"."intelligence_evidence"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "intelligence_tombstone_lookup_idx" ON "intelligence_erasure_tombstones" USING btree ("workspace_id","key_id","token_kind","provider","digest");--> statement-breakpoint
CREATE INDEX "intelligence_erasure_required_keys_idx" ON "intelligence_evidence_erasures" USING btree ("workspace_id","key_id");
--> statement-breakpoint
-- Tokens are derived by the private server adapter from locked original content.
-- Birth cannot certify already-erased history; the owning transaction must scrub.
CREATE FUNCTION public.intelligence_erasure_birth_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE erased_at timestamptz;
BEGIN
  PERFORM 1 FROM public.identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'erasure_workspace_missing' USING ERRCODE='23514'; END IF;
  PERFORM 1 FROM public.intelligence_workspace_state WHERE workspace_id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'erasure_state_missing' USING ERRCODE='23514'; END IF;
  SELECT redacted_at INTO erased_at FROM public.intelligence_evidence
    WHERE workspace_id=NEW.workspace_id AND id=NEW.evidence_id FOR UPDATE;
  IF NOT FOUND OR erased_at IS NOT NULL THEN
    RAISE EXCEPTION 'erasure_requires_original_source' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER intelligence_erasure_birth BEFORE INSERT ON public.intelligence_evidence_erasures
FOR EACH ROW EXECUTE FUNCTION public.intelligence_erasure_birth_guard();
--> statement-breakpoint
CREATE TRIGGER intelligence_tombstone_birth BEFORE INSERT ON public.intelligence_erasure_tombstones
FOR EACH ROW EXECUTE FUNCTION public.intelligence_erasure_birth_guard();
--> statement-breakpoint
CREATE FUNCTION public.intelligence_erasure_immutable_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='TRUNCATE' THEN
    RAISE EXCEPTION 'erasure_history_immutable' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' AND NOT EXISTS(SELECT 1 FROM public.identity_workspaces WHERE id=OLD.workspace_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'erasure_history_immutable' USING ERRCODE='23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER intelligence_erasure_immutable BEFORE UPDATE OR DELETE ON public.intelligence_evidence_erasures
FOR EACH ROW EXECUTE FUNCTION public.intelligence_erasure_immutable_guard();
--> statement-breakpoint
CREATE TRIGGER intelligence_erasure_no_truncate BEFORE TRUNCATE ON public.intelligence_evidence_erasures
FOR EACH STATEMENT EXECUTE FUNCTION public.intelligence_erasure_immutable_guard();
--> statement-breakpoint
CREATE TRIGGER intelligence_tombstone_immutable BEFORE UPDATE OR DELETE ON public.intelligence_erasure_tombstones
FOR EACH ROW EXECUTE FUNCTION public.intelligence_erasure_immutable_guard();
--> statement-breakpoint
CREATE TRIGGER intelligence_tombstone_no_truncate BEFORE TRUNCATE ON public.intelligence_erasure_tombstones
FOR EACH STATEMENT EXECUTE FUNCTION public.intelligence_erasure_immutable_guard();
--> statement-breakpoint
CREATE FUNCTION public.intelligence_erasure_commit_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE source_id uuid;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.identity_workspaces WHERE id=NEW.workspace_id) THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME='intelligence_evidence' THEN source_id:=NEW.id;
  ELSE source_id:=NEW.evidence_id; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.intelligence_evidence_erasures
      WHERE workspace_id=NEW.workspace_id AND evidence_id=source_id)
    OR NOT EXISTS(SELECT 1 FROM public.intelligence_evidence
      WHERE workspace_id=NEW.workspace_id AND id=source_id AND redacted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'erasure_requires_atomic_source_scrub' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER intelligence_erasure_commit AFTER INSERT ON public.intelligence_evidence_erasures
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_erasure_commit_guard();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER intelligence_source_erasure_commit AFTER UPDATE ON public.intelligence_evidence
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (OLD.redacted_at IS NULL AND NEW.redacted_at IS NOT NULL)
EXECUTE FUNCTION public.intelligence_erasure_commit_guard();
