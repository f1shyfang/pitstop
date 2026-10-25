-- Creative owns this migration. Shared Drizzle journal/registry integration is
-- assigned to Identity/root and is intentionally not edited here.
CREATE TABLE creative_creatives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  title varchar(200) NOT NULL,
  format_key varchar(120) NOT NULL,
  mode_key varchar(40) NOT NULL,
  origin jsonb NOT NULL DEFAULT '{}'::jsonb,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  CHECK (mode_key IN ('slideshow', 'ai:image', 'ai:video', 'video', 'image'))
);

CREATE TABLE creative_variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  creative_id uuid NOT NULL,
  parent_variant_id uuid,
  script_revision_id uuid,
  created_by uuid NOT NULL,
  lifecycle varchar(24) NOT NULL DEFAULT 'draft'
    CHECK (lifecycle IN ('draft', 'queued', 'running', 'ready', 'failed', 'archived')),
  draft_input jsonb NOT NULL DEFAULT '{}'::jsonb,
  draft_input_hash varchar(64) NOT NULL DEFAULT repeat('0', 64),
  submitted_input jsonb,
  input_hash varchar(64),
  result_manifest jsonb,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  CONSTRAINT creative_variants_creative_fk FOREIGN KEY (workspace_id, creative_id) REFERENCES creative_creatives(workspace_id, id),
  CONSTRAINT creative_variants_parent_fk FOREIGN KEY (workspace_id, parent_variant_id) REFERENCES creative_variants(workspace_id, id),
  CHECK ((submitted_input IS NULL) = (input_hash IS NULL))
);

CREATE TABLE creative_scripts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  creative_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  language varchar(8) NOT NULL,
  body jsonb NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, creative_id, revision),
  UNIQUE (workspace_id, creative_id, id),
  FOREIGN KEY (workspace_id, creative_id) REFERENCES creative_creatives(workspace_id, id)
);

ALTER TABLE creative_variants ADD CONSTRAINT creative_variants_script_revision_fk
  FOREIGN KEY (workspace_id, creative_id, script_revision_id)
  REFERENCES creative_scripts(workspace_id, creative_id, id);

CREATE TABLE creative_annotation_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  caption varchar(5000) NOT NULL DEFAULT '',
  feedback varchar(20) CHECK (feedback IN ('good', 'not_for_us') OR feedback IS NULL),
  edited_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, variant_id, revision),
  UNIQUE (workspace_id, variant_id, id),
  FOREIGN KEY (workspace_id, variant_id) REFERENCES creative_variants(workspace_id, id)
);

CREATE TABLE creative_annotation_heads (
  workspace_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, variant_id),
  FOREIGN KEY (workspace_id, variant_id) REFERENCES creative_variants(workspace_id, id),
  FOREIGN KEY (workspace_id, variant_id, revision_id)
    REFERENCES creative_annotation_revisions(workspace_id, variant_id, id)
);

CREATE TABLE creative_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  created_by uuid NOT NULL,
  object_key text NOT NULL UNIQUE,
  storage_version text,
  source_job_id uuid,
  upload_token_hash varchar(64) CHECK (upload_token_hash IS NULL OR upload_token_hash ~ '^[0-9a-f]{64}$'),
  multipart_upload_id text,
  multipart_state varchar(24) NOT NULL DEFAULT 'create_pending' CHECK (multipart_state IN ('create_pending', 'uploading', 'complete_pending', 'complete', 'abort_pending', 'aborted', 'unknown')),
  part_size integer NOT NULL DEFAULT 8388608 CHECK (part_size BETWEEN 5242880 AND 16777216),
  expected_parts integer NOT NULL DEFAULT 1 CHECK (expected_parts BETWEEN 1 AND 20),
  reservation_id text,
  context varchar(32) NOT NULL CHECK (context IN ('library', 'composer', 'custom', 'ai_reference', 'persona_base', 'product_image', 'slideshow_member', 'demo_video', 'pronunciation_audio', 'generated_output')),
  original_name varchar(255),
  declared_bytes bigint NOT NULL CHECK (declared_bytes >= 0),
  byte_size bigint CHECK (byte_size >= 0),
  mime varchar(100),
  checksum_sha256 varchar(64),
  width integer,
  height integer,
  duration_ms integer,
  status varchar(16) NOT NULL DEFAULT 'staging' CHECK (status IN ('staging', 'validating', 'ready', 'rejected', 'archived')),
  upload_state varchar(24) NOT NULL DEFAULT 'initializing' CHECK (upload_state IN ('initializing', 'staging', 'receiving', 'uploaded', 'multipart_creating', 'multipart_uploading', 'multipart_completing', 'validating', 'quota_commit_pending', 'cleanup_pending', 'complete')),
  quota_state varchar(24) NOT NULL DEFAULT 'reserve_pending' CHECK (quota_state IN ('reserve_pending', 'reserved', 'commit_pending', 'committed', 'release_pending', 'released', 'unknown', 'deleted')),
  recovery_lease_token uuid,
  recovery_lease_until timestamptz,
  recovery_fence bigint NOT NULL DEFAULT 0 CHECK (recovery_fence >= 0),
  expires_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  CHECK (byte_size IS NULL OR byte_size <= 104857600),
  CHECK (context <> 'generated_output' OR (source_job_id IS NOT NULL AND reservation_id IS NOT NULL AND quota_state = 'committed')),
  CHECK ((recovery_lease_token IS NULL) = (recovery_lease_until IS NULL)),
  CHECK (status <> 'ready' OR (byte_size IS NOT NULL AND mime IS NOT NULL AND checksum_sha256 IS NOT NULL AND storage_version IS NOT NULL AND quota_state = 'committed' AND upload_state = 'complete')),
  CHECK (quota_state <> 'deleted' OR (status IN ('rejected', 'archived') AND upload_state = 'complete'))
);

CREATE TABLE creative_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  created_by uuid NOT NULL,
  name varchar(200) NOT NULL,
  media_type varchar(16) NOT NULL CHECK (media_type IN ('image', 'video')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);

CREATE TABLE creative_set_members (
  workspace_id uuid NOT NULL,
  set_id uuid NOT NULL,
  media_id uuid NOT NULL,
  media_version integer NOT NULL CHECK (media_version > 0),
  position integer NOT NULL CHECK (position >= 0 AND position < 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, set_id, media_id),
  UNIQUE (workspace_id, set_id, position),
  FOREIGN KEY (workspace_id, set_id) REFERENCES creative_sets(workspace_id, id),
  FOREIGN KEY (workspace_id, media_id) REFERENCES creative_media(workspace_id, id)
);

CREATE TABLE creative_personas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  created_by uuid NOT NULL,
  name varchar(200) NOT NULL,
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  base_media_id uuid,
  base_media_version integer,
  base_reviewed_at timestamptz,
  training_artifact jsonb,
  training_job_id uuid,
  training_status varchar(16) NOT NULL DEFAULT 'draft' CHECK (training_status IN ('draft', 'quoted', 'training', 'ready', 'failed')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, base_media_id) REFERENCES creative_media(workspace_id, id),
  CHECK ((base_media_id IS NULL) = (base_media_version IS NULL)),
  CHECK (training_status NOT IN ('training', 'ready') OR (training_job_id IS NOT NULL AND base_media_id IS NOT NULL AND base_reviewed_at IS NOT NULL)),
  CHECK (training_status <> 'ready' OR training_artifact IS NOT NULL)
);

CREATE TABLE creative_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  operation varchar(40) NOT NULL,
  input_snapshot jsonb NOT NULL,
  input_hash varchar(64) NOT NULL,
  billing_quote_id text,
  price jsonb,
  capability_version text,
  expires_at timestamptz NOT NULL,
  approved_at timestamptz,
  consumed_by_job_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, consumed_by_job_id)
);

CREATE TABLE creative_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  quote_id uuid NOT NULL,
  operation varchar(40) NOT NULL,
  input_snapshot jsonb NOT NULL,
  input_hash varchar(64) NOT NULL,
  idempotency_key varchar(200) NOT NULL,
  request_hash varchar(64) NOT NULL,
  execution_state varchar(24) NOT NULL DEFAULT 'reservation_pending'
    CHECK (execution_state IN ('reservation_pending', 'queued', 'submitting', 'running', 'materializing', 'output_verified', 'failed_definitive', 'cancelled_confirmed', 'reconciling')),
  settlement_state varchar(24) NOT NULL DEFAULT 'reserve_pending'
    CHECK (settlement_state IN ('none', 'reserve_pending', 'reserved', 'capture_pending', 'captured', 'release_pending', 'released', 'reconciling')),
  provider_key varchar(80),
  provider_client_ref text NOT NULL,
  provider_external_id text,
  reservation_id text,
  reserve_intent_at timestamptz,
  output_quota_reservation_id text,
  output_quota_key varchar(220),
  output_quota_bytes bigint,
  output_quota_state varchar(24) NOT NULL DEFAULT 'none' CHECK (output_quota_state IN ('none', 'reserve_pending', 'reserved', 'commit_pending', 'committed', 'release_pending', 'released', 'unknown')),
  output_quota_intent_at timestamptz,
  cancellation_requested_at timestamptz,
  error_code varchar(80),
  error_detail varchar(500),
  result_manifest jsonb,
  materialization_intents jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(materialization_intents) = 'object'),
  lease_token uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  deadline_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  CONSTRAINT creative_jobs_quote_uq UNIQUE (workspace_id, quote_id),
  UNIQUE (workspace_id, actor_id, operation, idempotency_key),
  UNIQUE (provider_key, provider_external_id),
  FOREIGN KEY (workspace_id, quote_id) REFERENCES creative_quotes(workspace_id, id),
  CHECK ((execution_state = 'output_verified') = (result_manifest IS NOT NULL)),
  CHECK (output_quota_state = 'none' OR (output_quota_key IS NOT NULL AND output_quota_bytes IS NOT NULL AND output_quota_bytes > 0)),
  CHECK (output_quota_state NOT IN ('reserved', 'commit_pending', 'committed') OR output_quota_reservation_id IS NOT NULL)
);

ALTER TABLE creative_quotes ADD CONSTRAINT creative_quotes_job_fk
  FOREIGN KEY (workspace_id, consumed_by_job_id) REFERENCES creative_jobs(workspace_id, id);

ALTER TABLE creative_media ADD CONSTRAINT creative_media_source_job_fk
  FOREIGN KEY (workspace_id, source_job_id) REFERENCES creative_jobs(workspace_id, id);

CREATE TABLE creative_media_effects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  media_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  effect_kind varchar(24) NOT NULL CHECK (effect_kind IN ('reserve', 'multipart_create', 'complete', 'delete', 'release')),
  reservation_key varchar(220) NOT NULL,
  object_key text NOT NULL,
  multipart_upload_id text,
  object_version text,
  provider_request_id varchar(200),
  command_binding_sha256 varchar(64) NOT NULL CHECK (command_binding_sha256 ~ '^[0-9a-f]{64}$'),
  outcome varchar(16) NOT NULL DEFAULT 'intent' CHECK (outcome IN ('intent', 'confirmed', 'unknown', 'deleted', 'released')),
  recovery_lease_token uuid,
  recovery_lease_until timestamptz,
  recovery_fence bigint NOT NULL DEFAULT 0 CHECK (recovery_fence >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz,
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, media_id, effect_kind),
  FOREIGN KEY (workspace_id, media_id) REFERENCES creative_media(workspace_id, id),
  CHECK (length(reservation_key) BETWEEN 16 AND 220),
  CHECK (length(object_key) > 0),
  CHECK ((recovery_lease_token IS NULL) = (recovery_lease_until IS NULL))
);
CREATE INDEX creative_media_effects_recovery_idx
  ON creative_media_effects(outcome, updated_at)
  WHERE outcome IN ('intent', 'unknown');

ALTER TABLE creative_personas ADD CONSTRAINT creative_personas_training_job_fk
  FOREIGN KEY (workspace_id, training_job_id) REFERENCES creative_jobs(workspace_id, id);

CREATE TABLE creative_job_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  job_id uuid NOT NULL,
  event_type varchar(80) NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, job_id) REFERENCES creative_jobs(workspace_id, id)
);

CREATE TABLE creative_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  job_id uuid,
  kind varchar(40) NOT NULL CHECK (kind IN ('reserve', 'dispatch', 'materialize', 'capture', 'release', 'reconcile', 'cancel', 'cleanup')),
  operation_key varchar(220) NOT NULL UNIQUE,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'leased', 'done', 'dead')),
  lease_token uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error_code varchar(80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, job_id) REFERENCES creative_jobs(workspace_id, id)
);

CREATE TABLE creative_distribution_retentions (
  workspace_id uuid NOT NULL,
  placement_id uuid NOT NULL,
  placement_revision integer NOT NULL CHECK (placement_revision > 0),
  media_id uuid NOT NULL,
  creative_version_id uuid NOT NULL,
  media_version integer NOT NULL CHECK (media_version > 0),
  source_job_id uuid NOT NULL,
  execution_approval_id uuid NOT NULL,
  source_revision integer NOT NULL CHECK (source_revision > 0),
  disclosure_policy_revision integer NOT NULL CHECK (disclosure_policy_revision > 0),
  mandatory_disclosures jsonb NOT NULL CHECK (jsonb_typeof(mandatory_disclosures) = 'array'),
  object_key text NOT NULL CHECK (length(object_key) > 0),
  object_version text NOT NULL CHECK (length(object_version) > 0),
  checksum_sha256 varchar(64) NOT NULL CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size BETWEEN 1 AND 52428800),
  content_type varchar(100) NOT NULL CHECK (content_type = 'video/mp4'),
  created_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  PRIMARY KEY (workspace_id, placement_id, placement_revision, media_id),
  FOREIGN KEY (workspace_id, media_id) REFERENCES creative_media(workspace_id, id),
  FOREIGN KEY (workspace_id, creative_version_id) REFERENCES creative_variants(workspace_id, id),
  FOREIGN KEY (workspace_id, source_job_id) REFERENCES creative_jobs(workspace_id, id),
  FOREIGN KEY (workspace_id, execution_approval_id) REFERENCES creative_quotes(workspace_id, id)
);

CREATE INDEX creative_distribution_retentions_media_active_idx
  ON creative_distribution_retentions(workspace_id, media_id) WHERE released_at IS NULL;
CREATE INDEX creative_distribution_retentions_placement_active_idx
  ON creative_distribution_retentions(workspace_id, placement_id, placement_revision) WHERE released_at IS NULL;

CREATE TABLE creative_provider_inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_key varchar(80) NOT NULL,
  event_id varchar(200) NOT NULL,
  workspace_id uuid NOT NULL,
  job_id uuid NOT NULL,
  event_type varchar(80) NOT NULL,
  occurred_at timestamptz NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_key, event_id),
  FOREIGN KEY (workspace_id, job_id) REFERENCES creative_jobs(workspace_id, id)
);

CREATE INDEX creative_creatives_workspace_created_idx ON creative_creatives(workspace_id, created_at DESC, id DESC);
CREATE INDEX creative_variants_workspace_created_idx ON creative_variants(workspace_id, created_at DESC, id DESC);
CREATE INDEX creative_media_workspace_status_idx ON creative_media(workspace_id, status, created_at DESC, id DESC);
CREATE INDEX creative_media_recovery_idx ON creative_media(upload_state, quota_state, updated_at) WHERE upload_state <> 'complete';
CREATE INDEX creative_media_expiry_idx ON creative_media(expires_at) WHERE upload_state <> 'complete';
CREATE INDEX creative_sets_workspace_created_idx ON creative_sets(workspace_id, created_at DESC, id DESC);
CREATE INDEX creative_personas_workspace_created_idx ON creative_personas(workspace_id, created_at DESC, id DESC);
CREATE INDEX creative_jobs_due_idx ON creative_jobs(execution_state, next_attempt_at) WHERE execution_state NOT IN ('output_verified', 'failed_definitive', 'cancelled_confirmed');
CREATE INDEX creative_outbox_due_idx ON creative_outbox(status, next_attempt_at) WHERE status IN ('pending', 'leased');
CREATE INDEX creative_outbox_job_idx ON creative_outbox(workspace_id, job_id, kind);
