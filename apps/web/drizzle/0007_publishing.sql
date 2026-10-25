CREATE TABLE IF NOT EXISTS publishing_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('tiktok','instagram','youtube','linkedin')),
  provider_subject text NOT NULL,
  display_name text NOT NULL,
  handle text,
  status text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected','reconnect_required','disabled')),
  granted_scopes text[] NOT NULL DEFAULT '{}',
  mode_capabilities jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(mode_capabilities)='object'),
  credential_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id,id),
  UNIQUE (workspace_id,provider,provider_subject)
);
CREATE INDEX IF NOT EXISTS publishing_accounts_workspace_idx ON publishing_accounts(workspace_id,provider,status);

CREATE TABLE IF NOT EXISTS publishing_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  account_id uuid NOT NULL,
  key_id text NOT NULL,
  sealed_payload bytea NOT NULL,
  payload_version integer NOT NULL DEFAULT 1 CHECK (payload_version > 0),
  expires_at timestamptz,
  revoked_at timestamptz,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id,id),
  FOREIGN KEY (workspace_id,account_id) REFERENCES publishing_accounts(workspace_id,id) ON DELETE CASCADE
);
-- Generic opaque credential vault shared by Publishing and approved consumers.
-- subject_ref is an opaque domain-owned binding; it intentionally has no FK to
-- publishing_accounts so adjacent domains do not depend on social accounts.
CREATE TABLE IF NOT EXISTS publishing_credential_vault (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (length(provider) BETWEEN 1 AND 64),
  purpose text NOT NULL CHECK (length(purpose) BETWEEN 1 AND 32),
  subject_ref text NOT NULL CHECK (length(subject_ref) BETWEEN 1 AND 256),
  key_id text NOT NULL CHECK (length(key_id) BETWEEN 1 AND 64),
  payload_version integer NOT NULL DEFAULT 1 CHECK (payload_version = 1),
  sealed_payload bytea NOT NULL,
  expires_at timestamptz,
  revoked_at timestamptz,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id,id)
);
CREATE INDEX IF NOT EXISTS publishing_credential_vault_binding_idx ON publishing_credential_vault(workspace_id,provider,purpose,subject_ref,revoked_at);
ALTER TABLE publishing_accounts DROP CONSTRAINT IF EXISTS publishing_accounts_credential_fk;
ALTER TABLE publishing_accounts ADD CONSTRAINT publishing_accounts_credential_fk FOREIGN KEY (workspace_id,credential_id) REFERENCES publishing_credentials(workspace_id,id) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE IF NOT EXISTS publishing_policies (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  account_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('tiktok_direct','tiktok_inbox','instagram_reels','youtube_shorts','linkedin_video')),
  automation_enabled boolean NOT NULL DEFAULT false,
  daily_limit integer NOT NULL DEFAULT 1 CHECK (daily_limit BETWEEN 1 AND 10),
  time_zone text NOT NULL DEFAULT 'UTC',
  revision integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,account_id,mode),
  FOREIGN KEY (workspace_id,account_id) REFERENCES publishing_accounts(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS publishing_label_defaults (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  provider text NOT NULL,
  label text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,provider,label)
);

CREATE TABLE IF NOT EXISTS publishing_placements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  request_key uuid NOT NULL,
  request_digest text NOT NULL,
  draft_payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(draft_payload)='object'),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','scheduled','dispatching','processing','awaiting_user_action','published','blocked','failed','outcome_unknown','cancelled')),
  current_revision integer NOT NULL DEFAULT 1 CHECK (current_revision > 0),
  approved_digest text,
  automation_requested boolean NOT NULL DEFAULT false,
  reason text,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id,id),
  UNIQUE (workspace_id,request_key)
);
CREATE TABLE IF NOT EXISTS publishing_placement_snapshots (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  placement_id uuid NOT NULL,
  revision integer NOT NULL,
  creative_version_id uuid NOT NULL,
  media_id uuid NOT NULL,
  media_sha256 text NOT NULL CHECK (media_sha256 ~ '^[0-9a-fA-F]{64}$'),
  media_bytes bigint NOT NULL CHECK (media_bytes > 0),
  media_content_type text NOT NULL,
  account_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('tiktok_direct','tiktok_inbox','instagram_reels','youtube_shorts','linkedin_video')),
  caption text NOT NULL CHECK (length(caption) <= 5000),
  audience text NOT NULL CHECK (audience IN ('public','private','unknown','inbox_user_choice')),
  disclosures jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(disclosures)='array'),
  disclosure_policy_revision integer NOT NULL CHECK (disclosure_policy_revision > 0),
  source_revision integer NOT NULL CHECK (source_revision > 0),
  provider_options jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(provider_options)='object'),
  scheduled_at timestamptz NOT NULL,
  time_zone text NOT NULL,
  chosen_offset text NOT NULL,
  snapshot_digest text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,placement_id,revision),
  FOREIGN KEY (workspace_id,placement_id) REFERENCES publishing_placements(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,account_id) REFERENCES publishing_accounts(workspace_id,id)
);
CREATE TABLE IF NOT EXISTS publishing_reviews (
  workspace_id uuid NOT NULL,
  placement_id uuid NOT NULL,
  revision integer NOT NULL,
  reviewer_id uuid NOT NULL REFERENCES users(id),
  approved_digest text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,placement_id,revision),
  FOREIGN KEY (workspace_id,placement_id,revision) REFERENCES publishing_placement_snapshots(workspace_id,placement_id,revision)
);
CREATE TABLE IF NOT EXISTS publishing_commands (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  command_key uuid NOT NULL,
  command_digest text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,command_key)
);
CREATE TABLE IF NOT EXISTS publishing_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  placement_id uuid NOT NULL,
  initiator_user_id uuid NOT NULL REFERENCES users(id),
  job_kind text NOT NULL DEFAULT 'publish' CHECK (job_kind IN ('publish','reconcile','settlement','oauth_maintenance')),
  status text NOT NULL DEFAULT 'ready' CHECK (status IN ('ready','leased','waiting','complete','attention')),
  reason text,
  not_before timestamptz NOT NULL,
  lease_until timestamptz,
  fence bigint NOT NULL DEFAULT 0,
  effect_started_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id,placement_id) REFERENCES publishing_placements(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS publishing_jobs_claim_idx ON publishing_jobs(status,not_before);
CREATE TABLE IF NOT EXISTS publishing_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  placement_id uuid NOT NULL,
  operation_key uuid NOT NULL,
  phase text NOT NULL,
  status text NOT NULL CHECK (status IN ('started','acknowledged','unknown','failed','complete')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id,placement_id) REFERENCES publishing_placements(workspace_id,id) ON DELETE CASCADE,
  UNIQUE (workspace_id,operation_key,phase)
);
CREATE TABLE IF NOT EXISTS publishing_operation_headers (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  operation_key uuid NOT NULL,
  placement_id uuid NOT NULL,
  binding_digest text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,operation_key),
  FOREIGN KEY (workspace_id,placement_id) REFERENCES publishing_placements(workspace_id,id)
);
CREATE TABLE IF NOT EXISTS publishing_operation_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  operation_key uuid NOT NULL,
  observation_digest text NOT NULL,
  visibility text NOT NULL CHECK (visibility IN ('processing','inbox','public','private','unknown')),
  external_id text,
  provider_observed_at timestamptz,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id,operation_key,observation_digest),
  UNIQUE (workspace_id,operation_key,id),
  FOREIGN KEY (workspace_id,operation_key) REFERENCES publishing_operation_headers(workspace_id,operation_key)
);
CREATE TABLE IF NOT EXISTS publishing_operation_current (
  workspace_id uuid NOT NULL,
  operation_key uuid NOT NULL,
  observation_id uuid NOT NULL,
  PRIMARY KEY (workspace_id,operation_key),
  FOREIGN KEY (workspace_id,operation_key,observation_id) REFERENCES publishing_operation_observations(workspace_id,operation_key,id)
);
CREATE TABLE IF NOT EXISTS publishing_evidence_inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES publishing_jobs(id),
  fence bigint NOT NULL,
  evidence_digest text NOT NULL,
  redacted_evidence jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id,job_id,fence,evidence_digest)
);
CREATE TABLE IF NOT EXISTS publishing_allowance_days (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  account_id uuid NOT NULL,
  mode text NOT NULL,
  day_key date NOT NULL,
  time_zone text NOT NULL,
  reserved integer NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  unknown integer NOT NULL DEFAULT 0 CHECK (unknown >= 0),
  consumed integer NOT NULL DEFAULT 0 CHECK (consumed >= 0),
  PRIMARY KEY (workspace_id,account_id,mode,day_key),
  FOREIGN KEY (workspace_id,account_id) REFERENCES publishing_accounts(workspace_id,id)
);
CREATE TABLE IF NOT EXISTS publishing_allowance_reservations (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  placement_id uuid NOT NULL,
  account_id uuid NOT NULL,
  mode text NOT NULL,
  day_key date NOT NULL,
  state text NOT NULL CHECK (state IN ('reserved','unknown','consumed','released')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,placement_id),
  FOREIGN KEY (workspace_id,placement_id) REFERENCES publishing_placements(workspace_id,id)
);
CREATE TABLE IF NOT EXISTS publishing_settlements (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  placement_id uuid NOT NULL,
  provider_operation_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('reserved','capture_pending','captured','release_pending','released','unknown')),
  revision integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,placement_id),
  FOREIGN KEY (workspace_id,placement_id) REFERENCES publishing_placements(workspace_id,id)
);
CREATE TABLE IF NOT EXISTS publishing_connections_oauth (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  actor_user_id uuid NOT NULL REFERENCES users(id),
  provider text NOT NULL,
  state_hash text NOT NULL UNIQUE,
  status text NOT NULL CHECK (status IN ('pending','exchanging','exchange_unknown','selecting','complete','abandoned','attention')),
  lease_until timestamptz,
  encrypted_candidate bytea,
  reservation_key uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS publishing_feed_heads (
  workspace_id uuid PRIMARY KEY REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  next_sequence bigint NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS publishing_feed_events (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  sequence bigint NOT NULL,
  placement_id uuid NOT NULL,
  observation_id uuid,
  state text NOT NULL,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,sequence),
  FOREIGN KEY (workspace_id,placement_id) REFERENCES publishing_placements(workspace_id,id)
);
CREATE TABLE IF NOT EXISTS publishing_platform_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  requested_by uuid NOT NULL REFERENCES users(id),
  platform text NOT NULL CHECK (platform IN ('tiktok','instagram','youtube','linkedin','other')),
  details text NOT NULL CHECK (length(details) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id,id)
);
