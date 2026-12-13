ALTER TABLE "creative_variants" ADD CONSTRAINT "creative_variants_custom_parent_uq" UNIQUE("workspace_id","creative_id","id");--> statement-breakpoint
CREATE TABLE "creative_custom_source_attachments" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"creative_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"request_key" uuid NOT NULL,
	"request_digest" text NOT NULL,
	"creative_version" integer NOT NULL,
	"variant_version" integer NOT NULL,
	"draft_input_hash" text NOT NULL,
	"media_id" uuid NOT NULL,
	"media_version" integer NOT NULL,
	"source_uploader_id" uuid NOT NULL,
	"reservation_id" uuid NOT NULL,
	"object_key" text NOT NULL,
	"object_version" text NOT NULL,
	"checksum_sha256" text NOT NULL,
	"byte_size" bigint NOT NULL,
	"mime" text NOT NULL,
	"kind" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"duration_ms" integer,
	"rights_policy_version" integer NOT NULL,
	"birth_audit_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "creative_csa_pkey" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "creative_csa_variant_uq" UNIQUE("workspace_id","variant_id"),
	CONSTRAINT "creative_csa_request_uq" UNIQUE("workspace_id","created_by","request_key"),
	CONSTRAINT "creative_csa_audit_uq" UNIQUE("birth_audit_id"),
	CONSTRAINT "creative_csa_versions_ck" CHECK (creative_version > 0 AND variant_version > 0 AND media_version > 0 AND rights_policy_version = 1),
	CONSTRAINT "creative_csa_digests_ck" CHECK (request_digest ~ '^[0-9a-f]{64}$' AND draft_input_hash ~ '^[0-9a-f]{64}$' AND checksum_sha256 ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "creative_csa_object_ck" CHECK (length(object_key) BETWEEN 1 AND 2048 AND length(object_version) BETWEEN 1 AND 1024 AND byte_size BETWEEN 1 AND 104857600 AND width > 0 AND height > 0),
	CONSTRAINT "creative_csa_kind_ck" CHECK ((kind = 'image' AND mime IN ('image/jpeg', 'image/png', 'image/webp') AND duration_ms IS NULL) OR (kind = 'video' AND mime IN ('video/mp4', 'video/quicktime') AND duration_ms IS NOT NULL AND duration_ms > 0))
);
--> statement-breakpoint
ALTER TABLE "creative_custom_source_attachments" ADD CONSTRAINT "creative_csa_variant_fk" FOREIGN KEY ("workspace_id","creative_id","variant_id") REFERENCES "public"."creative_variants"("workspace_id","creative_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creative_custom_source_attachments" ADD CONSTRAINT "creative_csa_media_fk" FOREIGN KEY ("workspace_id","media_id") REFERENCES "public"."creative_media"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creative_custom_source_attachments" ADD CONSTRAINT "creative_csa_reservation_fk" FOREIGN KEY ("reservation_id","workspace_id") REFERENCES "public"."billing_pilot_reservations"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creative_custom_source_attachments" ADD CONSTRAINT "creative_csa_actor_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creative_custom_source_attachments" ADD CONSTRAINT "creative_csa_uploader_fk" FOREIGN KEY ("source_uploader_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creative_custom_source_attachments" ADD CONSTRAINT "creative_csa_audit_fk" FOREIGN KEY ("birth_audit_id") REFERENCES "public"."identity_audit_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE FUNCTION creative_csa_check_source(r creative_custom_source_attachments)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1
    FROM creative_media m
    JOIN billing_pilot_resource_allocations a ON a.workspace_id = m.workspace_id
      AND a.resource_id = m.id AND a.meter = 'storage.bytes'
      AND a.producer = 'creative' AND a.resource_kind = 'creative_media'
    JOIN billing_pilot_allocation_generations g ON g.allocation_id = a.id
      AND g.generation = a.current_generation
    JOIN billing_pilot_storage_effects e ON e.id = g.current_storage_effect_id
    JOIN billing_pilot_reservations b ON b.id = g.reservation_id
      AND b.workspace_id = m.workspace_id AND b.grant_id = a.grant_id
    JOIN billing_pilot_reservation_lines l ON l.reservation_id = b.id
      AND l.workspace_id = m.workspace_id AND l.meter = a.meter
    WHERE m.workspace_id = r.workspace_id AND m.id = r.media_id
      AND m.context IN ('library', 'composer', 'custom') AND m.source_job_id IS NULL
      AND m.status = 'ready' AND m.upload_state = 'complete' AND m.quota_state = 'committed'
      AND m.quota_ledger_family = 'pilot' AND m.reservation_id = r.reservation_id::text
      AND m.created_by = r.source_uploader_id AND m.version = r.media_version
      AND m.object_key = r.object_key AND m.storage_version = r.object_version
      AND m.checksum_sha256 = r.checksum_sha256 AND m.byte_size = r.byte_size
      AND m.declared_bytes = r.byte_size AND m.mime = r.mime
      AND m.width = r.width AND m.height = r.height
      AND m.duration_ms IS NOT DISTINCT FROM r.duration_ms
      AND m.object_key = concat('creative/private/', m.workspace_id, '/uploads/', m.id)
      AND b.id = r.reservation_id AND b.state = 'captured' AND b.producer = 'creative'
      AND b.job_or_resource_id = m.id::text AND b.operation_id = m.id
      AND g.state = 'used' AND g.quantity = m.declared_bytes
      AND l.requested = m.declared_bytes AND l.committed = m.byte_size AND l.held = 0
      AND e.kind = 'capture' AND e.after_state = 'used' AND e.units = m.byte_size
      AND e.media_id = m.id AND e.actor_id = m.created_by AND e.object_version = m.storage_version
      AND e.checksum_sha256 = m.checksum_sha256
      AND e.binding_hash = encode(digest(convert_to(concat_ws(E'\n', m.workspace_id,
        m.id, m.created_by, m.declared_bytes, m.object_key), 'UTF8'), 'sha256'), 'hex')
      AND b.intent_hash = e.binding_hash
      AND NOT EXISTS (
        SELECT 1 FROM creative_instagram_copy_preparations d
        WHERE d.workspace_id = m.workspace_id AND d.output_media_id = m.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM creative_instagram_technical_receipts d
        WHERE d.workspace_id = m.workspace_id AND d.media_id = m.id
      )
  )
$$;
--> statement-breakpoint
CREATE FUNCTION creative_csa_birth_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.created_at IS DISTINCT FROM CURRENT_TIMESTAMP
    OR NOT creative_csa_check_source(NEW)
    OR NOT EXISTS (
      SELECT 1 FROM creative_creatives c
      JOIN creative_variants v ON v.workspace_id = c.workspace_id AND v.creative_id = c.id
      WHERE c.workspace_id = NEW.workspace_id AND c.id = NEW.creative_id
        AND c.version = NEW.creative_version AND c.archived_at IS NULL
        AND c.format_key = 'custom' AND c.mode_key = NEW.kind
        AND v.id = NEW.variant_id AND v.version = NEW.variant_version
        AND v.lifecycle = 'draft' AND v.submitted_input IS NULL AND v.result_manifest IS NULL
        AND v.draft_input_hash = NEW.draft_input_hash
        AND v.draft_input->>'formatKey' = 'custom' AND v.draft_input->>'modeKey' = NEW.kind
        AND v.draft_input->'media' = jsonb_build_array(
          jsonb_build_object('assetId', NEW.media_id, 'version', NEW.media_version))
        AND NOT EXISTS (
          SELECT 1 FROM creative_jobs j
          WHERE j.workspace_id = v.workspace_id AND j.input_snapshot->>'variantId' = v.id::text
        )
    ) THEN
    RAISE EXCEPTION 'Custom attachment requires an exact unsubmitted direct source draft'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER creative_csa_birth_guard BEFORE INSERT ON creative_custom_source_attachments
  FOR EACH ROW EXECUTE FUNCTION creative_csa_birth_guard();
--> statement-breakpoint
CREATE FUNCTION creative_csa_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT creative_csa_check_source(NEW)
    OR NOT EXISTS (
      SELECT 1 FROM identity_memberships m
      WHERE m.workspace_id = NEW.workspace_id AND m.user_id = NEW.created_by
    )
    OR NOT EXISTS (
      SELECT 1 FROM identity_audit_events a
      WHERE a.id = NEW.birth_audit_id AND a.workspace_id = NEW.workspace_id
        AND a.actor_user_id = NEW.created_by AND a.actor_kind = 'user'
        AND a.action = 'creative.custom_attachment.created'
        AND a.target_type = 'creative_custom_attachment' AND a.target_id = NEW.id::text
        AND a.metadata = '{}'::jsonb
    )
    OR NOT EXISTS (
      SELECT 1 FROM creative_variants v
      JOIN creative_creatives c ON c.workspace_id = v.workspace_id AND c.id = v.creative_id
      WHERE v.workspace_id = NEW.workspace_id AND v.id = NEW.variant_id
        AND c.archived_at IS NULL AND c.version = NEW.creative_version + 1
        AND v.version = NEW.variant_version + 1 AND v.lifecycle = 'ready'
        AND v.draft_input_hash = NEW.draft_input_hash AND v.input_hash = NEW.draft_input_hash
        AND v.submitted_input = v.draft_input
        AND v.result_manifest = jsonb_build_object('kind', 'custom_attachment', 'attachmentId', NEW.id)
    ) THEN
    RAISE EXCEPTION 'Custom attachment requires a current member, audit and frozen ready variant'
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER creative_csa_commit_guard AFTER INSERT ON creative_custom_source_attachments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION creative_csa_commit_guard();
--> statement-breakpoint
CREATE FUNCTION creative_csa_deny_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Custom attachment is immutable' USING ERRCODE = '55000';
END
$$;
--> statement-breakpoint
CREATE TRIGGER creative_csa_deny_mutation BEFORE UPDATE OR DELETE ON creative_custom_source_attachments
  FOR EACH ROW EXECUTE FUNCTION creative_csa_deny_mutation();
--> statement-breakpoint
CREATE TRIGGER creative_csa_deny_truncate BEFORE TRUNCATE ON creative_custom_source_attachments
  FOR EACH STATEMENT EXECUTE FUNCTION creative_csa_deny_mutation();
--> statement-breakpoint
CREATE FUNCTION creative_csa_frozen_variant_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE saved creative_custom_source_attachments;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.result_manifest->>'kind' = 'custom_attachment'
    AND ROW(NEW.lifecycle, NEW.draft_input, NEW.draft_input_hash, NEW.submitted_input,
      NEW.input_hash, NEW.result_manifest, NEW.version)
    IS DISTINCT FROM ROW(OLD.lifecycle, OLD.draft_input, OLD.draft_input_hash, OLD.submitted_input,
      OLD.input_hash, OLD.result_manifest, OLD.version) THEN
    RAISE EXCEPTION 'Custom attachment variant is immutable' USING ERRCODE = '55000';
  END IF;
  IF NEW.result_manifest->>'kind' = 'custom_attachment' THEN
    SELECT * INTO saved FROM creative_custom_source_attachments r
    WHERE r.workspace_id = NEW.workspace_id AND r.creative_id = NEW.creative_id
      AND r.variant_id = NEW.id AND NEW.result_manifest->>'attachmentId' = r.id::text;
    IF NOT FOUND OR NEW.lifecycle <> 'ready' OR NEW.version <> saved.variant_version + 1
      OR NEW.draft_input_hash <> saved.draft_input_hash
      OR NEW.input_hash IS DISTINCT FROM saved.draft_input_hash
      OR NEW.submitted_input IS DISTINCT FROM NEW.draft_input
      OR NEW.result_manifest <> jsonb_build_object('kind', 'custom_attachment', 'attachmentId', saved.id)
    THEN
      RAISE EXCEPTION 'Custom attachment variant requires exact attachment proof'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER creative_csa_frozen_variant_guard BEFORE INSERT OR UPDATE ON creative_variants
  FOR EACH ROW EXECUTE FUNCTION creative_csa_frozen_variant_guard();
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM identity_audit_events WHERE action = 'creative.custom_attachment.created') THEN
    RAISE EXCEPTION 'Custom attachment audit action already exists' USING ERRCODE = '23514';
  END IF;
END
$$;
--> statement-breakpoint
CREATE FUNCTION creative_csa_audit_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM creative_custom_source_attachments r
    WHERE r.birth_audit_id = NEW.id AND r.workspace_id = NEW.workspace_id
      AND r.created_by = NEW.actor_user_id AND r.id::text = NEW.target_id
  ) THEN
    RAISE EXCEPTION 'Custom attachment audit requires original receipt' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER creative_csa_audit_commit_guard AFTER INSERT ON identity_audit_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.action = 'creative.custom_attachment.created') EXECUTE FUNCTION creative_csa_audit_commit_guard();
--> statement-breakpoint
CREATE FUNCTION creative_csa_audit_mutation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.action = 'creative.custom_attachment.created'
    OR (TG_OP = 'UPDATE' AND NEW.action = 'creative.custom_attachment.created') THEN
    RAISE EXCEPTION 'Custom attachment audit is immutable' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER creative_csa_audit_mutation_guard BEFORE UPDATE OR DELETE ON identity_audit_events
  FOR EACH ROW EXECUTE FUNCTION creative_csa_audit_mutation_guard();
