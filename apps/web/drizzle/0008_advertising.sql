-- Paid advertising domain. Identity owns workspace/actor identity tables and
-- shared journal registration; this migration uses their canonical UUID keys.
CREATE TABLE advertising_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  provider varchar(32) NOT NULL CHECK (provider = 'meta'),
  provider_connection_subject varchar(255) NOT NULL,
  secret_ref text,
  credential_actor_id uuid NOT NULL REFERENCES identity_users(id) ON DELETE RESTRICT,
  state varchar(32) NOT NULL CHECK (state IN ('connecting','connected','expired','error','disconnected')),
  connection_revision bigint NOT NULL DEFAULT 1 CHECK (connection_revision > 0),
  last_verified_at timestamptz,
  revoked_at timestamptz,
  safe_error varchar(200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (provider, provider_connection_subject)
);
CREATE INDEX advertising_connections_workspace_idx ON advertising_connections (workspace_id, state);

CREATE TABLE advertising_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  provider varchar(32) NOT NULL CHECK (provider = 'meta'),
  external_account_id varchar(128) NOT NULL,
  name varchar(255) NOT NULL,
  currency varchar(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  minor_unit_exponent integer NOT NULL CHECK (minor_unit_exponent BETWEEN 0 AND 4),
  provider_timezone varchar(128) NOT NULL,
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  state varchar(32) NOT NULL CHECK (state IN ('connected','expired','error','disconnected')),
  account_revision bigint NOT NULL DEFAULT 1 CHECK (account_revision > 0),
  verified_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (provider, external_account_id),
  UNIQUE (workspace_id, connection_id, external_account_id),
  FOREIGN KEY (workspace_id, connection_id) REFERENCES advertising_connections (workspace_id, id) ON DELETE RESTRICT
);
CREATE INDEX advertising_accounts_workspace_idx ON advertising_accounts (workspace_id, state);

CREATE TABLE advertising_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  account_id uuid,
  planning_reference uuid,
  planning_version varchar(128),
  name varchar(120) NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  objective varchar(80),
  lifecycle varchar(32) NOT NULL DEFAULT 'draft' CHECK (lifecycle IN ('draft','submitting','reconciliation_required','accepted','rejected','archived')),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  budget_mode varchar(16) CHECK (budget_mode IN ('daily','lifetime')),
  amount_minor bigint CHECK (amount_minor BETWEEN 1 AND 999999999999),
  currency varchar(3),
  starts_at timestamptz,
  ends_at timestamptz,
  display_timezone varchar(128),
  accepted_operation_id uuid,
  activation_state varchar(32) NOT NULL DEFAULT 'not_requested' CHECK (activation_state IN ('not_requested','submitting','reconciliation_required','accepted','failed_no_effect')),
  accepted_activation_operation_id uuid,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  CHECK ((activation_state IN ('not_requested','failed_no_effect') AND accepted_activation_operation_id IS NULL) OR activation_state IN ('submitting','reconciliation_required') OR accepted_activation_operation_id IS NOT NULL),
  CHECK ((budget_mode IS NULL AND amount_minor IS NULL AND currency IS NULL) OR (budget_mode IS NOT NULL AND amount_minor IS NOT NULL AND currency IS NOT NULL)),
  CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at),
  CHECK ((lifecycle IN ('draft','archived') AND account_id IS NULL) OR lifecycle IN ('draft','archived') OR account_id IS NOT NULL),
  FOREIGN KEY (workspace_id, account_id) REFERENCES advertising_accounts (workspace_id, id) ON DELETE RESTRICT
);
CREATE INDEX advertising_campaigns_workspace_lifecycle_idx ON advertising_campaigns (workspace_id, lifecycle, updated_at DESC, id);

CREATE TABLE advertising_ad_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  name varchar(120) NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  targeting jsonb NOT NULL DEFAULT '{}'::jsonb,
  placements jsonb NOT NULL DEFAULT '{}'::jsonb,
  starts_at timestamptz,
  ends_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, campaign_id, id),
  CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at),
  CHECK (octet_length(targeting::text) <= 32768 AND octet_length(placements::text) <= 32768),
  FOREIGN KEY (workspace_id, campaign_id) REFERENCES advertising_campaigns (workspace_id, id) ON DELETE RESTRICT
);
CREATE INDEX advertising_ad_sets_workspace_campaign_idx ON advertising_ad_sets (workspace_id, campaign_id, id);

CREATE TABLE advertising_ads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  ad_set_id uuid NOT NULL,
  name varchar(120) NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  creative_reference uuid,
  creative_version varchar(128),
  provider_image_hash varchar(255),
  page_id varchar(128),
  message text CHECK (message IS NULL OR length(message) <= 10000),
  destination_url varchar(2048),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, campaign_id, ad_set_id, id),
  CHECK (destination_url IS NULL OR destination_url ~ '^https://[^[:space:]]+$'),
  FOREIGN KEY (workspace_id, campaign_id, ad_set_id) REFERENCES advertising_ad_sets (workspace_id, campaign_id, id) ON DELETE RESTRICT
);
CREATE INDEX advertising_ads_workspace_campaign_set_idx ON advertising_ads (workspace_id, campaign_id, ad_set_id, id);

CREATE TABLE advertising_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  kind varchar(24) NOT NULL DEFAULT 'create_paused' CHECK (kind IN ('create_paused','activate')),
  creation_operation_id uuid,
  actor_id uuid NOT NULL,
  campaign_revision bigint NOT NULL CHECK (campaign_revision > 0),
  canonical_snapshot jsonb NOT NULL,
  snapshot_hash varchar(64) NOT NULL CHECK (snapshot_hash ~ '^[a-f0-9]{64}$'),
  dependency_versions jsonb NOT NULL,
  provider_inventory jsonb,
  provider_fingerprint varchar(64),
  provider_observed_at timestamptz,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  invalidated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, campaign_id, id),
  CHECK ((kind = 'activate' AND creation_operation_id IS NOT NULL AND provider_inventory IS NOT NULL AND provider_fingerprint ~ '^[a-f0-9]{64}$' AND provider_observed_at IS NOT NULL) OR kind = 'create_paused'),
  FOREIGN KEY (workspace_id, campaign_id) REFERENCES advertising_campaigns (workspace_id, id) ON DELETE RESTRICT
);
CREATE INDEX advertising_reviews_workspace_campaign_idx ON advertising_reviews (workspace_id, campaign_id, expires_at DESC);

CREATE TABLE advertising_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  review_id uuid NOT NULL,
  kind varchar(24) NOT NULL DEFAULT 'create_paused' CHECK (kind IN ('create_paused','activate')),
  creation_operation_id uuid,
  actor_id uuid NOT NULL,
  request_key varchar(128) NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  snapshot jsonb NOT NULL,
  snapshot_hash varchar(64) NOT NULL CHECK (snapshot_hash ~ '^[a-f0-9]{64}$'),
  account_revision bigint NOT NULL CHECK (account_revision > 0),
  connection_revision bigint NOT NULL CHECK (connection_revision > 0),
  state varchar(40) NOT NULL CHECK (state IN ('queued','running','reconciliation_required','accepted','rejected','manual_resolution_required')),
  fence bigint NOT NULL DEFAULT 0 CHECK (fence >= 0),
  lease_owner varchar(128),
  lease_expires_at timestamptz,
  dispatch_started_at timestamptz,
  outcome jsonb,
  safe_error varchar(300),
  accepted_at timestamptz,
  next_reconcile_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, actor_id, request_key),
  UNIQUE (workspace_id, review_id),
  UNIQUE (workspace_id, campaign_id, id),
  FOREIGN KEY (workspace_id, campaign_id) REFERENCES advertising_campaigns (workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, campaign_id, review_id) REFERENCES advertising_reviews (workspace_id, campaign_id, id) ON DELETE RESTRICT
);
ALTER TABLE advertising_reviews ADD CONSTRAINT advertising_reviews_creation_operation_fk FOREIGN KEY (workspace_id, campaign_id, creation_operation_id) REFERENCES advertising_operations (workspace_id, campaign_id, id) ON DELETE RESTRICT;
ALTER TABLE advertising_operations ADD CONSTRAINT advertising_operations_creation_operation_fk FOREIGN KEY (workspace_id, campaign_id, creation_operation_id) REFERENCES advertising_operations (workspace_id, campaign_id, id) ON DELETE RESTRICT;
CREATE INDEX advertising_operations_workspace_claim_idx ON advertising_operations (workspace_id, state, next_reconcile_at, created_at, id);
CREATE UNIQUE INDEX advertising_operations_one_activation_per_campaign_uq ON advertising_operations (workspace_id, campaign_id) WHERE kind = 'activate' AND state IN ('queued','running','reconciliation_required','manual_resolution_required','accepted');

CREATE TABLE advertising_operation_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  kind varchar(40) NOT NULL,
  stable_provider_key varchar(255) NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  request jsonb NOT NULL,
  state varchar(20) NOT NULL CHECK (state IN ('prepared','dispatching','confirmed','rejected','unknown')),
  provider_id varchar(255),
  parent_provider_id varchar(255),
  safe_evidence jsonb,
  dispatched_at timestamptz,
  fence bigint NOT NULL CHECK (fence > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, operation_id, ordinal),
  FOREIGN KEY (workspace_id, operation_id) REFERENCES advertising_operations (workspace_id, id) ON DELETE RESTRICT
);
CREATE INDEX advertising_operation_steps_workspace_operation_idx ON advertising_operation_steps (workspace_id, operation_id, ordinal);

CREATE TABLE advertising_remote_objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  account_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  local_kind varchar(32) NOT NULL CHECK (local_kind IN ('campaign','ad_set','ad_creative','ad')),
  local_id uuid NOT NULL,
  provider varchar(32) NOT NULL CHECK (provider = 'meta'),
  external_id varchar(255) NOT NULL,
  parent_external_id varchar(255),
  delivery_status varchar(40),
  status_observed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, account_id, external_id),
  FOREIGN KEY (workspace_id, account_id) REFERENCES advertising_accounts (workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, operation_id) REFERENCES advertising_operations (workspace_id, id) ON DELETE RESTRICT
);
CREATE INDEX advertising_remote_objects_workspace_account_idx ON advertising_remote_objects (workspace_id, account_id, local_kind, local_id);

CREATE TABLE advertising_oauth_states (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  initiating_session_hash varchar(64) NOT NULL CHECK (initiating_session_hash ~ '^[a-f0-9]{64}$'),
  state_hash varchar(64) NOT NULL UNIQUE CHECK (state_hash ~ '^[a-f0-9]{64}$'),
  flow_mode varchar(32) NOT NULL CHECK (flow_mode = 'confidential_code'),
  provider varchar(32) NOT NULL CHECK (provider = 'meta'),
  redirect_key varchar(64) NOT NULL,
  redirect_uri varchar(2048) NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  consumed_status varchar(32),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX advertising_oauth_states_workspace_expires_idx ON advertising_oauth_states (workspace_id, expires_at);

CREATE TABLE advertising_account_selections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  initiating_session_hash varchar(64) NOT NULL CHECK (initiating_session_hash ~ '^[a-f0-9]{64}$'),
  selection_hash varchar(64) NOT NULL UNIQUE CHECK (selection_hash ~ '^[a-f0-9]{64}$'),
  provider varchar(32) NOT NULL CHECK (provider = 'meta'),
  external_account_id varchar(128) NOT NULL,
  name varchar(255) NOT NULL,
  currency varchar(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  minor_unit_exponent integer NOT NULL CHECK (minor_unit_exponent BETWEEN 0 AND 4),
  provider_timezone varchar(128) NOT NULL,
  account_status integer NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, connection_id) REFERENCES advertising_connections (workspace_id, id) ON DELETE RESTRICT
);
CREATE INDEX advertising_account_selections_workspace_expiry_idx ON advertising_account_selections (workspace_id, expires_at);

CREATE TABLE advertising_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  actor_id uuid,
  operation_id uuid,
  campaign_id uuid,
  event_type varchar(80) NOT NULL,
  revision bigint,
  fence bigint,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, operation_id) REFERENCES advertising_operations (workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, campaign_id) REFERENCES advertising_campaigns (workspace_id, id) ON DELETE RESTRICT
);
CREATE INDEX advertising_audit_events_workspace_created_idx ON advertising_audit_events (workspace_id, created_at DESC, id);

-- Keep immutable operational evidence append-only for the application role.
CREATE FUNCTION advertising_reject_evidence_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'advertising operational evidence is immutable';
END;
$$;
CREATE TRIGGER advertising_audit_events_immutable BEFORE UPDATE OR DELETE ON advertising_audit_events FOR EACH ROW EXECUTE FUNCTION advertising_reject_evidence_mutation();
CREATE TRIGGER advertising_reviews_snapshot_immutable BEFORE UPDATE OF canonical_snapshot, snapshot_hash, dependency_versions, campaign_revision ON advertising_reviews FOR EACH ROW EXECUTE FUNCTION advertising_reject_evidence_mutation();
CREATE TRIGGER advertising_operations_snapshot_immutable BEFORE UPDATE OF snapshot, snapshot_hash, request_key, request_hash, review_id ON advertising_operations FOR EACH ROW EXECUTE FUNCTION advertising_reject_evidence_mutation();
CREATE TRIGGER advertising_operation_steps_request_immutable BEFORE UPDATE OF request, request_hash, stable_provider_key, ordinal, kind ON advertising_operation_steps FOR EACH ROW EXECUTE FUNCTION advertising_reject_evidence_mutation();

ALTER TABLE advertising_campaigns ADD CONSTRAINT advertising_campaign_accepted_operation_fk FOREIGN KEY (workspace_id, id, accepted_operation_id) REFERENCES advertising_operations (workspace_id, campaign_id, id) ON DELETE RESTRICT;
ALTER TABLE advertising_campaigns ADD CONSTRAINT advertising_campaign_accepted_activation_operation_fk FOREIGN KEY (workspace_id, id, accepted_activation_operation_id) REFERENCES advertising_operations (workspace_id, campaign_id, id) ON DELETE RESTRICT;
ALTER TABLE advertising_operations ADD CONSTRAINT advertising_operations_activation_requires_parent_check CHECK (kind <> 'activate' OR creation_operation_id IS NOT NULL);
CREATE UNIQUE INDEX advertising_campaigns_one_activation_operation_uq ON advertising_campaigns (workspace_id, accepted_activation_operation_id) WHERE accepted_activation_operation_id IS NOT NULL;
