CREATE TABLE billing_pilot_policies (
  policy_version varchar(80) PRIMARY KEY,
  policy_hash varchar(64) NOT NULL,
  policy_document jsonb NOT NULL,
  installed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_pilot_policies_hash_check CHECK (policy_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT billing_pilot_policies_version_hash_unique UNIQUE (policy_version, policy_hash)
);

CREATE TABLE billing_pilot_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE RESTRICT,
  policy_version varchar(80) NOT NULL REFERENCES billing_pilot_policies(policy_version) ON DELETE RESTRICT,
  policy_hash varchar(64) NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'active',
  source varchar(32) NOT NULL,
  source_operation_id uuid NOT NULL,
  issued_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CONSTRAINT billing_pilot_grants_workspace_unique UNIQUE (workspace_id),
  CONSTRAINT billing_pilot_grants_id_workspace_unique UNIQUE (id, workspace_id),
  CONSTRAINT billing_pilot_grants_id_workspace_policy_unique UNIQUE (id, workspace_id, policy_version, policy_hash),
  CONSTRAINT billing_pilot_grants_id_workspace_issuer_unique UNIQUE (id, workspace_id, issued_by),
  CONSTRAINT billing_pilot_grants_policy_tuple_fk FOREIGN KEY (policy_version, policy_hash)
    REFERENCES billing_pilot_policies(policy_version, policy_hash) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_grants_state_check CHECK (
    (state = 'active' AND revoked_at IS NULL) OR
    (state = 'revoked' AND revoked_at IS NOT NULL AND revoked_at >= created_at)
  ),
  CONSTRAINT billing_pilot_grants_source_check CHECK (source IN ('workspace_create', 'owner_enrollment'))
);

CREATE TABLE billing_pilot_actor_slots (
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  policy_version varchar(80) NOT NULL REFERENCES billing_pilot_policies(policy_version) ON DELETE RESTRICT,
  slot_ordinal smallint NOT NULL,
  workspace_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  source_operation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_pilot_actor_slots_pk PRIMARY KEY (actor_id, policy_version, slot_ordinal),
  CONSTRAINT billing_pilot_actor_slots_workspace_unique UNIQUE (workspace_id),
  CONSTRAINT billing_pilot_actor_slots_grant_unique UNIQUE (grant_id),
  CONSTRAINT billing_pilot_actor_slots_grant_fk FOREIGN KEY (grant_id, workspace_id, actor_id)
    REFERENCES billing_pilot_grants(id, workspace_id, issued_by) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_actor_slots_ordinal_check CHECK (slot_ordinal IN (1, 2))
);

CREATE TABLE billing_pilot_usage (
  grant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  meter varchar(80) NOT NULL,
  meter_kind varchar(16) NOT NULL,
  meter_limit bigint NOT NULL,
  used bigint,
  held bigint,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  totals_state varchar(16) NOT NULL DEFAULT 'verified',
  known_used_lower_bound bigint NOT NULL DEFAULT 0,
  known_held_lower_bound bigint NOT NULL DEFAULT 0,
  unavailable_reason varchar(64),
  opening_header_id uuid,
  opening_meter_sequence bigint,
  CONSTRAINT billing_pilot_usage_pk PRIMARY KEY (grant_id, meter),
  CONSTRAINT billing_pilot_usage_grant_workspace_meter_unique UNIQUE (grant_id, workspace_id, meter),
  CONSTRAINT billing_pilot_usage_tenant_fk FOREIGN KEY (grant_id, workspace_id)
    REFERENCES billing_pilot_grants(id, workspace_id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_usage_meter_check CHECK (meter IN (
    'creative.static', 'creative.video', 'intelligence.research', 'intelligence.competitors',
    'planning.relay', 'storage.bytes', 'publishing.connections', 'publishing.posts',
    'planning.campaigns', 'advertising.campaigns'
  )),
  CONSTRAINT billing_pilot_usage_kind_check CHECK (
    (meter IN ('creative.static','creative.video','intelligence.research','planning.relay','publishing.posts') AND meter_kind = 'lifetime') OR
    (meter IN ('intelligence.competitors','storage.bytes','publishing.connections','planning.campaigns','advertising.campaigns') AND meter_kind = 'capacity')
  ),
  CONSTRAINT billing_pilot_usage_limit_check CHECK (
    (meter='creative.static' AND meter_limit=50) OR
    (meter='creative.video' AND meter_limit=10) OR
    (meter='intelligence.research' AND meter_limit=20) OR
    (meter='intelligence.competitors' AND meter_limit=10) OR
    (meter='planning.relay' AND meter_limit=100) OR
    (meter='storage.bytes' AND meter_limit=1073741824) OR
    (meter='publishing.connections' AND meter_limit=5) OR
    (meter='publishing.posts' AND meter_limit=50) OR
    (meter='planning.campaigns' AND meter_limit=10) OR
    (meter='advertising.campaigns' AND meter_limit=10)
  ),
  CONSTRAINT billing_pilot_usage_bounds_check CHECK (
    meter_limit >= 0 AND version >= 1 AND
    known_used_lower_bound BETWEEN 0 AND 9000000000000000 AND
    known_held_lower_bound BETWEEN 0 AND 9000000000000000 AND
    ((used IS NULL AND held IS NULL) OR (used IS NOT NULL AND held IS NOT NULL AND used BETWEEN 0 AND 9000000000000000 AND held BETWEEN 0 AND 9000000000000000 AND used + held <= 9000000000000000)) AND
    ((meter_kind='lifetime' AND totals_state='verified' AND used IS NOT NULL AND held IS NOT NULL AND used + held <= meter_limit AND known_used_lower_bound=used AND known_held_lower_bound=held AND unavailable_reason IS NULL AND opening_header_id IS NULL AND opening_meter_sequence IS NULL) OR
     (meter_kind='capacity' AND opening_header_id IS NOT NULL AND opening_meter_sequence BETWEEN 1 AND 9000000000000000 AND
       ((totals_state='verified' AND used IS NOT NULL AND held IS NOT NULL AND known_used_lower_bound=used AND known_held_lower_bound=held AND unavailable_reason IS NULL) OR
        (totals_state='unavailable' AND used IS NULL AND held IS NULL AND unavailable_reason IN ('missing_source_binding','ambiguous_backing','missing_measurement','unconfirmed_deletion','legacy_quota_mismatch','inventory_limit_exceeded','reconciliation_required','missing_baseline'))))
    )
  )
);

CREATE TABLE billing_pilot_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  producer varchar(24) NOT NULL,
  operation_id uuid NOT NULL,
  job_or_resource_id text NOT NULL,
  idempotency_key varchar(128) NOT NULL,
  intent_json jsonb NOT NULL,
  intent_hash varchar(64) NOT NULL,
  policy_hash varchar(64) NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'held',
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_pilot_reservations_scope_fk FOREIGN KEY (grant_id, workspace_id)
    REFERENCES billing_pilot_grants(id, workspace_id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_reservations_idempotency_unique UNIQUE (grant_id, producer, idempotency_key),
  CONSTRAINT billing_pilot_reservations_operation_unique UNIQUE (grant_id, operation_id),
  CONSTRAINT billing_pilot_reservations_id_workspace_unique UNIQUE (id, workspace_id),
  CONSTRAINT billing_pilot_reservations_id_workspace_grant_unique UNIQUE (id, workspace_id, grant_id),
  CONSTRAINT billing_pilot_reservations_producer_check CHECK (producer IN ('creative', 'intelligence', 'planning', 'publishing', 'advertising')),
  CONSTRAINT billing_pilot_reservations_state_check CHECK (state IN ('held', 'partial', 'captured', 'released')),
  CONSTRAINT billing_pilot_reservations_version_check CHECK (version >= 1),
  CONSTRAINT billing_pilot_reservations_hash_check CHECK (intent_hash ~ '^[0-9a-f]{64}$' AND policy_hash ~ '^[0-9a-f]{64}$')
);

CREATE TABLE billing_pilot_reservation_lines (
  reservation_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  meter varchar(80) NOT NULL,
  requested bigint NOT NULL,
  committed bigint NOT NULL DEFAULT 0,
  held bigint NOT NULL,
  released bigint NOT NULL DEFAULT 0,
  version bigint NOT NULL DEFAULT 1,
  approved_growth bigint NOT NULL DEFAULT 0,
  producer_version bigint NOT NULL DEFAULT 0,
  evidence_revision text,
  result_hash varchar(64),
  resource_id text,
  evidence_id text,
  CONSTRAINT billing_pilot_reservation_lines_pk PRIMARY KEY (reservation_id, meter),
  CONSTRAINT billing_pilot_reservation_lines_workspace_meter_unique UNIQUE (reservation_id, workspace_id, meter),
  CONSTRAINT billing_pilot_reservation_lines_reservation_fk FOREIGN KEY (reservation_id, workspace_id)
    REFERENCES billing_pilot_reservations(id, workspace_id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_reservation_lines_meter_check CHECK (meter IN (
    'creative.static', 'creative.video', 'intelligence.research', 'intelligence.competitors',
    'planning.relay', 'storage.bytes', 'publishing.connections', 'publishing.posts',
    'planning.campaigns', 'advertising.campaigns'
  )),
  CONSTRAINT billing_pilot_reservation_lines_bounds_check CHECK (
    requested > 0 AND committed >= 0 AND held >= 0 AND released >= 0 AND
    committed + held + released = requested + approved_growth AND
    approved_growth >= 0 AND version >= 1 AND producer_version >= 0 AND
    ((producer_version = 0 AND approved_growth = 0 AND committed = 0 AND held = requested AND released = 0 AND evidence_revision IS NULL AND result_hash IS NULL AND resource_id IS NULL AND evidence_id IS NULL) OR
     (producer_version > 0 AND evidence_revision IS NOT NULL AND result_hash IS NOT NULL AND result_hash ~ '^[0-9a-f]{64}$' AND evidence_id IS NOT NULL))
  ),
  CONSTRAINT billing_pilot_reservation_lines_revision_unique UNIQUE (reservation_id, meter, evidence_revision)
);

CREATE INDEX billing_pilot_reservations_workspace_created_idx
  ON billing_pilot_reservations (workspace_id, created_at);

CREATE TABLE billing_pilot_settlement_evidence (
  reservation_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  evidence_version bigint NOT NULL,
  producer varchar(24) NOT NULL,
  producer_operation_id uuid NOT NULL,
  evidence_revision text NOT NULL,
  result_hash varchar(64) NOT NULL,
  outcome varchar(16) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_pilot_settlement_evidence_pk PRIMARY KEY (reservation_id, evidence_version),
  CONSTRAINT billing_pilot_settlement_evidence_revision_unique UNIQUE (reservation_id, evidence_revision),
  CONSTRAINT billing_pilot_settlement_evidence_operation_revision_unique UNIQUE (producer, producer_operation_id, evidence_revision),
  CONSTRAINT billing_pilot_settlement_evidence_reservation_fk FOREIGN KEY (reservation_id, workspace_id)
    REFERENCES billing_pilot_reservations(id, workspace_id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_settlement_evidence_producer_check CHECK (producer IN ('creative', 'intelligence', 'planning', 'publishing', 'advertising')),
  CONSTRAINT billing_pilot_settlement_evidence_version_check CHECK (evidence_version >= 1),
  CONSTRAINT billing_pilot_settlement_evidence_result_hash_check CHECK (result_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT billing_pilot_settlement_evidence_outcome_check CHECK (outcome IN ('capture', 'release'))
);

CREATE TABLE billing_pilot_opening_headers (
  id uuid PRIMARY KEY,
  grant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  policy_version varchar(80) NOT NULL,
  policy_hash varchar(64) NOT NULL,
  sequence bigint NOT NULL,
  predecessor_id uuid,
  cutover_at timestamptz NOT NULL,
  captured_at timestamptz NOT NULL,
  issuer_actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  source_kind varchar(24) NOT NULL,
  collector_version varchar(80) NOT NULL,
  collector_source_hash varchar(64) NOT NULL,
  inventory_hash varchar(64) NOT NULL,
  provenance jsonb NOT NULL,
  audit_id uuid NOT NULL REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_opening_headers_grant_fk FOREIGN KEY (grant_id, workspace_id, policy_version, policy_hash)
    REFERENCES billing_pilot_grants(id, workspace_id, policy_version, policy_hash) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_opening_headers_predecessor_fk FOREIGN KEY (predecessor_id, workspace_id, grant_id)
    REFERENCES billing_pilot_opening_headers(id, workspace_id, grant_id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_opening_headers_grant_sequence_unique UNIQUE (grant_id, sequence),
  CONSTRAINT billing_pilot_opening_headers_scope_unique UNIQUE (id, workspace_id, grant_id),
  CONSTRAINT billing_pilot_opening_headers_sequence_scope_unique UNIQUE (id, workspace_id, grant_id, sequence),
  CONSTRAINT billing_pilot_opening_headers_audit_unique UNIQUE (audit_id),
  CONSTRAINT billing_pilot_opening_headers_sequence_check CHECK (sequence BETWEEN 1 AND 9000000000000000),
  CONSTRAINT billing_pilot_opening_headers_source_check CHECK (
    (sequence=1 AND predecessor_id IS NULL AND source_kind='initial_enrollment') OR
    (sequence>1 AND predecessor_id IS NOT NULL AND source_kind='reconciliation')
  ),
  CONSTRAINT billing_pilot_opening_headers_hash_check CHECK (
    policy_hash ~ '^[0-9a-f]{64}$' AND collector_source_hash ~ '^[0-9a-f]{64}$' AND inventory_hash ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT billing_pilot_opening_headers_provenance_check CHECK (octet_length(provenance::text) <= 32768),
  CONSTRAINT billing_pilot_opening_headers_time_check CHECK (captured_at >= cutover_at)
);

CREATE TABLE billing_pilot_opening_meter_snapshots (
  header_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  header_sequence bigint NOT NULL,
  meter varchar(80) NOT NULL,
  totals_state varchar(16) NOT NULL,
  used bigint,
  held bigint,
  known_used_lower_bound bigint NOT NULL,
  known_held_lower_bound bigint NOT NULL,
  reason varchar(64),
  entry_count integer NOT NULL,
  entry_hash varchar(64) NOT NULL,
  collector_version varchar(80) NOT NULL,
  source_summary_hash varchar(64) NOT NULL,
  CONSTRAINT billing_pilot_opening_meter_snapshots_pk PRIMARY KEY (header_id, meter),
  CONSTRAINT billing_pilot_opening_meter_snapshots_scope_unique UNIQUE (header_id, workspace_id, grant_id, meter, header_sequence),
  CONSTRAINT billing_pilot_opening_meter_snapshots_entries_scope_unique UNIQUE (header_id, workspace_id, grant_id, meter),
  CONSTRAINT billing_pilot_opening_meter_snapshots_header_fk FOREIGN KEY (header_id, workspace_id, grant_id, header_sequence)
    REFERENCES billing_pilot_opening_headers(id, workspace_id, grant_id, sequence) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_opening_meter_snapshots_meter_check CHECK (meter IN ('intelligence.competitors','planning.campaigns','advertising.campaigns','publishing.connections','storage.bytes')),
  CONSTRAINT billing_pilot_opening_meter_snapshots_state_check CHECK (
    (totals_state='verified' AND used BETWEEN 0 AND 9000000000000000 AND held BETWEEN 0 AND 9000000000000000 AND used+held<=9000000000000000 AND known_used_lower_bound=used AND known_held_lower_bound=held AND reason IS NULL) OR
    (totals_state='unavailable' AND used IS NULL AND held IS NULL AND known_used_lower_bound BETWEEN 0 AND 9000000000000000 AND known_held_lower_bound BETWEEN 0 AND 9000000000000000 AND reason IN ('missing_source_binding','ambiguous_backing','missing_measurement','unconfirmed_deletion','legacy_quota_mismatch','inventory_limit_exceeded','reconciliation_required','missing_baseline'))
  ),
  CONSTRAINT billing_pilot_opening_meter_snapshots_count_check CHECK (entry_count BETWEEN 0 AND 10000),
  CONSTRAINT billing_pilot_opening_meter_snapshots_hash_check CHECK (entry_hash ~ '^[0-9a-f]{64}$' AND source_summary_hash ~ '^[0-9a-f]{64}$')
);

CREATE TABLE billing_pilot_opening_entries (
  header_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  meter varchar(80) NOT NULL,
  entry_ordinal integer NOT NULL,
  source_kind varchar(32) NOT NULL,
  source_id uuid NOT NULL,
  source_fingerprint varchar(64) NOT NULL,
  resource_kind varchar(32),
  resource_id uuid,
  classification varchar(16) NOT NULL,
  quantity bigint,
  known_lower_bound bigint NOT NULL,
  source_version varchar(128) NOT NULL,
  backing_hash varchar(64) NOT NULL,
  CONSTRAINT billing_pilot_opening_entries_pk PRIMARY KEY (header_id, meter, entry_ordinal),
  CONSTRAINT billing_pilot_opening_entries_source_unique UNIQUE (header_id, meter, source_kind, source_id),
  CONSTRAINT billing_pilot_opening_entries_scope_unique UNIQUE (header_id, workspace_id, grant_id, meter, entry_ordinal),
  CONSTRAINT billing_pilot_opening_entries_snapshot_fk FOREIGN KEY (header_id, workspace_id, grant_id, meter)
    REFERENCES billing_pilot_opening_meter_snapshots(header_id, workspace_id, grant_id, meter) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_opening_entries_ordinal_check CHECK (entry_ordinal BETWEEN 0 AND 9999),
  CONSTRAINT billing_pilot_opening_entries_hash_check CHECK (source_fingerprint ~ '^[0-9a-f]{64}$' AND backing_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT billing_pilot_opening_entries_source_check CHECK (
    (source_kind='intelligence_competitor' AND meter='intelligence.competitors') OR
    (source_kind='planning_campaign' AND meter='planning.campaigns') OR
    (source_kind='advertising_campaign' AND meter='advertising.campaigns') OR
    (source_kind IN ('publishing_account','publishing_oauth_flow') AND meter='publishing.connections') OR
    (source_kind IN ('creative_media','creative_media_effect','creative_job') AND meter='storage.bytes')
  ),
  CONSTRAINT billing_pilot_opening_entries_resource_check CHECK (
    (resource_kind IS NULL AND resource_id IS NULL) OR
    (meter='intelligence.competitors' AND resource_kind='competitor' AND resource_id IS NOT NULL) OR
    (meter='planning.campaigns' AND resource_kind='planning_campaign' AND resource_id IS NOT NULL) OR
    (meter='advertising.campaigns' AND resource_kind='advertising_campaign' AND resource_id IS NOT NULL) OR
    (meter='publishing.connections' AND resource_kind='publishing_connection' AND resource_id IS NOT NULL) OR
    (meter='storage.bytes' AND resource_kind='creative_media' AND resource_id IS NOT NULL)
  ),
  CONSTRAINT billing_pilot_opening_entries_quantity_check CHECK (
    known_lower_bound BETWEEN 0 AND 9000000000000000 AND
    ((classification IN ('used','held') AND resource_kind IS NOT NULL AND quantity BETWEEN 1 AND 9000000000000000 AND known_lower_bound=quantity) OR
     (classification='released' AND resource_kind IS NOT NULL AND quantity BETWEEN 1 AND 9000000000000000 AND known_lower_bound=0) OR
     (classification='unresolved' AND quantity IS NULL))
  ),
  CONSTRAINT billing_pilot_opening_entries_classification_check CHECK (classification IN ('used','held','released','unresolved'))
);

ALTER TABLE billing_pilot_usage ADD CONSTRAINT billing_pilot_usage_opening_snapshot_fk
  FOREIGN KEY (opening_header_id, workspace_id, grant_id, meter, opening_meter_sequence)
  REFERENCES billing_pilot_opening_meter_snapshots(header_id, workspace_id, grant_id, meter, header_sequence)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE billing_pilot_resource_allocations (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  meter varchar(80) NOT NULL,
  producer varchar(24) NOT NULL,
  resource_kind varchar(32) NOT NULL,
  resource_id uuid NOT NULL,
  current_generation bigint NOT NULL,
  row_version bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_pilot_resource_allocations_grant_fk FOREIGN KEY (grant_id, workspace_id)
    REFERENCES billing_pilot_grants(id, workspace_id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_resource_allocations_resource_unique UNIQUE (workspace_id, grant_id, meter, producer, resource_kind, resource_id),
  CONSTRAINT billing_pilot_resource_allocations_scope_unique UNIQUE (id, workspace_id, grant_id, meter),
  CONSTRAINT billing_pilot_resource_allocations_generation_check CHECK (current_generation BETWEEN 1 AND 9000000000000000 AND row_version BETWEEN 1 AND 9000000000000000),
  CONSTRAINT billing_pilot_resource_allocations_kind_check CHECK (
    (meter='intelligence.competitors' AND producer='intelligence' AND resource_kind='competitor') OR
    (meter='planning.campaigns' AND producer='planning' AND resource_kind='planning_campaign') OR
    (meter='advertising.campaigns' AND producer='advertising' AND resource_kind='advertising_campaign') OR
    (meter='publishing.connections' AND producer='publishing' AND resource_kind='publishing_connection') OR
    (meter='storage.bytes' AND producer='creative' AND resource_kind='creative_media')
  )
);

CREATE TABLE billing_pilot_allocation_generations (
  allocation_id uuid NOT NULL,
  generation bigint NOT NULL,
  workspace_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  meter varchar(80) NOT NULL,
  backing varchar(24) NOT NULL,
  opening_header_id uuid,
  opening_entry_ordinal integer,
  reservation_id uuid,
  birth_operation_id uuid NOT NULL,
  state varchar(16) NOT NULL,
  quantity bigint NOT NULL,
  current_effect_id uuid,
  row_version bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_pilot_allocation_generations_pk PRIMARY KEY (allocation_id, generation),
  CONSTRAINT billing_pilot_allocation_generations_scope_unique UNIQUE (allocation_id, generation, workspace_id, grant_id, meter),
  CONSTRAINT billing_pilot_allocation_generations_grant_fk FOREIGN KEY (allocation_id, workspace_id, grant_id, meter)
    REFERENCES billing_pilot_resource_allocations(id, workspace_id, grant_id, meter) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_allocation_generations_opening_fk FOREIGN KEY (opening_header_id, workspace_id, grant_id, meter, opening_entry_ordinal)
    REFERENCES billing_pilot_opening_entries(header_id, workspace_id, grant_id, meter, entry_ordinal) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_allocation_generations_reservation_fk FOREIGN KEY (reservation_id, workspace_id, grant_id)
    REFERENCES billing_pilot_reservations(id, workspace_id, grant_id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_allocation_generations_line_fk FOREIGN KEY (reservation_id, workspace_id, meter)
    REFERENCES billing_pilot_reservation_lines(reservation_id, workspace_id, meter) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_allocation_generations_opening_unique UNIQUE (opening_header_id, meter, opening_entry_ordinal),
  CONSTRAINT billing_pilot_allocation_generations_reservation_unique UNIQUE (reservation_id, meter),
  CONSTRAINT billing_pilot_allocation_generations_effect_backing_check CHECK (
    (backing='opening_capacity' AND opening_header_id IS NOT NULL AND opening_entry_ordinal IS NOT NULL AND reservation_id IS NULL) OR
    (backing='pilot_reservation' AND reservation_id IS NOT NULL AND opening_header_id IS NULL AND opening_entry_ordinal IS NULL)
  ),
  CONSTRAINT billing_pilot_allocation_generations_state_check CHECK (state IN ('held','used','released') AND quantity BETWEEN 1 AND 9000000000000000 AND row_version BETWEEN 1 AND 9000000000000000 AND generation BETWEEN 1 AND 9000000000000000)
);

CREATE TABLE billing_pilot_capacity_effects (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  allocation_id uuid NOT NULL,
  generation bigint NOT NULL,
  meter varchar(80) NOT NULL,
  producer varchar(24) NOT NULL,
  operation_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  domain_operation varchar(64) NOT NULL,
  request_key varchar(128) NOT NULL,
  request_digest varchar(128) NOT NULL,
  intent_hash varchar(64) NOT NULL,
  effect varchar(16) NOT NULL,
  previous_resource_version bigint,
  current_resource_version bigint NOT NULL,
  before_state varchar(16) NOT NULL,
  after_state varchar(16) NOT NULL,
  units bigint NOT NULL,
  audit_id uuid NOT NULL REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
  evidence_revision varchar(128) NOT NULL,
  result_hash varchar(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_pilot_capacity_effects_scope_unique UNIQUE (id, allocation_id, generation, workspace_id, grant_id, meter),
  CONSTRAINT billing_pilot_capacity_effects_request_scope_unique UNIQUE (id, allocation_id, generation, workspace_id, grant_id),
  CONSTRAINT billing_pilot_capacity_effects_audit_unique UNIQUE (audit_id),
  CONSTRAINT billing_pilot_capacity_effects_operation_unique UNIQUE (workspace_id, producer, operation_id),
  CONSTRAINT billing_pilot_capacity_effects_generation_effect_unique UNIQUE (allocation_id, generation, effect),
  CONSTRAINT billing_pilot_capacity_effects_generation_fk FOREIGN KEY (allocation_id, generation, workspace_id, grant_id, meter)
    REFERENCES billing_pilot_allocation_generations(allocation_id, generation, workspace_id, grant_id, meter) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_capacity_effects_effect_check CHECK (
    (effect='create' AND before_state='held' AND after_state='used' AND previous_resource_version IS NULL) OR
    (effect='restore' AND before_state='held' AND after_state='used' AND previous_resource_version IS NOT NULL AND current_resource_version>previous_resource_version) OR
    (effect='archive' AND before_state='used' AND after_state='released' AND previous_resource_version IS NOT NULL AND current_resource_version>previous_resource_version)
  ),
  CONSTRAINT billing_pilot_capacity_effects_kind_check CHECK (
    (meter='intelligence.competitors' AND producer='intelligence' AND domain_operation IN ('intelligence.competitor.create','intelligence.competitor.archive','intelligence.competitor.restore')) OR
    (meter='planning.campaigns' AND producer='planning' AND domain_operation IN ('planning.campaign.create','planning.campaign.archive','planning.campaign.restore')) OR
    (meter='advertising.campaigns' AND producer='advertising' AND domain_operation IN ('advertising.campaign.create','advertising.campaign.archive','advertising.campaign.restore'))
  ),
  CONSTRAINT billing_pilot_capacity_effects_value_check CHECK (generation BETWEEN 1 AND 9000000000000000 AND current_resource_version BETWEEN 1 AND 9000000000000000 AND (previous_resource_version IS NULL OR previous_resource_version BETWEEN 1 AND 9000000000000000) AND units=1),
  CONSTRAINT billing_pilot_capacity_effects_hash_check CHECK (intent_hash ~ '^[0-9a-f]{64}$' AND result_hash ~ '^[0-9a-f]{64}$' AND request_digest ~ '^[0-9a-f]{64,128}$')
);

ALTER TABLE billing_pilot_allocation_generations ADD CONSTRAINT billing_pilot_allocation_generations_current_effect_fk
  FOREIGN KEY (current_effect_id, allocation_id, generation, workspace_id, grant_id, meter)
  REFERENCES billing_pilot_capacity_effects(id, allocation_id, generation, workspace_id, grant_id, meter)
  DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE billing_pilot_resource_allocations ADD CONSTRAINT billing_pilot_resource_allocations_current_generation_fk
  FOREIGN KEY (id, current_generation, workspace_id, grant_id, meter)
  REFERENCES billing_pilot_allocation_generations(allocation_id, generation, workspace_id, grant_id, meter)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE billing_pilot_capacity_request_bindings (
  id uuid NOT NULL UNIQUE,
  workspace_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  domain_operation varchar(64) NOT NULL,
  request_key varchar(128) NOT NULL,
  request_digest varchar(128),
  state varchar(16) NOT NULL,
  grant_id uuid NOT NULL,
  allocation_id uuid,
  generation bigint,
  resource_id uuid,
  operation_id uuid,
  effect_id uuid,
  audit_id uuid NOT NULL REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
  scrub_audit_id uuid REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  scrubbed_at timestamptz,
  CONSTRAINT billing_pilot_capacity_request_bindings_pk PRIMARY KEY (workspace_id, actor_id, domain_operation, request_key),
  CONSTRAINT billing_pilot_capacity_request_bindings_audit_unique UNIQUE (audit_id),
  CONSTRAINT billing_pilot_capacity_request_bindings_scrub_audit_unique UNIQUE (scrub_audit_id),
  CONSTRAINT billing_pilot_capacity_request_bindings_grant_fk FOREIGN KEY (grant_id, workspace_id)
    REFERENCES billing_pilot_grants(id, workspace_id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_capacity_request_bindings_effect_fk FOREIGN KEY (effect_id, allocation_id, generation, workspace_id, grant_id)
    REFERENCES billing_pilot_capacity_effects(id, allocation_id, generation, workspace_id, grant_id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_capacity_request_bindings_domain_check CHECK (domain_operation IN ('intelligence.competitor.create','intelligence.competitor.archive','intelligence.competitor.restore','planning.campaign.create','planning.campaign.archive','planning.campaign.restore','advertising.campaign.create','advertising.campaign.archive','advertising.campaign.restore')),
  CONSTRAINT billing_pilot_capacity_request_bindings_key_check CHECK (length(request_key) BETWEEN 16 AND 128 AND request_key !~ '[^\x21-\x7e]'),
  CONSTRAINT billing_pilot_capacity_request_bindings_state_check CHECK (
    (state='committed' AND request_digest ~ '^[0-9a-f]{64,128}$' AND allocation_id IS NOT NULL AND generation IS NOT NULL AND resource_id IS NOT NULL AND operation_id IS NOT NULL AND effect_id IS NOT NULL AND scrub_audit_id IS NULL AND scrubbed_at IS NULL) OR
    (state='scrubbed' AND scrubbed_at IS NOT NULL AND ((allocation_id IS NULL AND generation IS NULL AND resource_id IS NULL AND operation_id IS NULL AND effect_id IS NULL) OR (allocation_id IS NOT NULL AND generation IS NOT NULL AND resource_id IS NOT NULL AND operation_id IS NOT NULL AND effect_id IS NOT NULL)))
  )
);

CREATE FUNCTION public.billing_pilot_reject_append_only_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'pilot append-only row cannot be changed' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER billing_pilot_policies_immutable
BEFORE UPDATE OR DELETE ON billing_pilot_policies
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_reject_append_only_mutation();

CREATE FUNCTION public.billing_pilot_guard_grant_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pilot grant provenance is immutable' USING ERRCODE = '55000';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR
     NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR
     NEW.policy_version IS DISTINCT FROM OLD.policy_version OR
     NEW.policy_hash IS DISTINCT FROM OLD.policy_hash OR
     NEW.source IS DISTINCT FROM OLD.source OR
     NEW.source_operation_id IS DISTINCT FROM OLD.source_operation_id OR
     NEW.issued_by IS DISTINCT FROM OLD.issued_by OR
     NEW.created_at IS DISTINCT FROM OLD.created_at OR
     OLD.state <> 'active' OR NEW.state <> 'revoked' OR NEW.revoked_at IS NULL
  THEN
    RAISE EXCEPTION 'pilot grant provenance is immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER billing_pilot_grants_immutable_provenance
BEFORE UPDATE OR DELETE ON billing_pilot_grants
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_guard_grant_transition();

CREATE TRIGGER billing_pilot_actor_slots_immutable
BEFORE UPDATE OR DELETE ON billing_pilot_actor_slots
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_reject_append_only_mutation();

CREATE TRIGGER billing_pilot_settlement_evidence_immutable
BEFORE UPDATE OR DELETE ON billing_pilot_settlement_evidence
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_reject_append_only_mutation();

CREATE FUNCTION public.billing_pilot_enforce_evidence_version()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  reservation_producer varchar(24);
  previous_version bigint;
BEGIN
  SELECT producer INTO reservation_producer
  FROM billing_pilot_reservations
  WHERE id = NEW.reservation_id AND workspace_id = NEW.workspace_id
  FOR UPDATE;
  IF NOT FOUND OR reservation_producer IS DISTINCT FROM NEW.producer THEN
    RAISE EXCEPTION 'pilot evidence does not match its producer reservation' USING ERRCODE = '23514';
  END IF;
  SELECT coalesce(max(evidence_version), 0) INTO previous_version
  FROM billing_pilot_settlement_evidence
  WHERE reservation_id = NEW.reservation_id;
  IF NEW.evidence_version <> previous_version + 1 THEN
    RAISE EXCEPTION 'pilot evidence version must increase by one' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER billing_pilot_settlement_evidence_version
BEFORE INSERT ON billing_pilot_settlement_evidence
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_enforce_evidence_version();

CREATE FUNCTION public.billing_pilot_reject_truncate()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'pilot provenance cannot be truncated' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER billing_pilot_policies_no_truncate BEFORE TRUNCATE ON billing_pilot_policies
FOR EACH STATEMENT EXECUTE FUNCTION public.billing_pilot_reject_truncate();
CREATE TRIGGER billing_pilot_grants_no_truncate BEFORE TRUNCATE ON billing_pilot_grants
FOR EACH STATEMENT EXECUTE FUNCTION public.billing_pilot_reject_truncate();
CREATE TRIGGER billing_pilot_actor_slots_no_truncate BEFORE TRUNCATE ON billing_pilot_actor_slots
FOR EACH STATEMENT EXECUTE FUNCTION public.billing_pilot_reject_truncate();
CREATE TRIGGER billing_pilot_settlement_evidence_no_truncate BEFORE TRUNCATE ON billing_pilot_settlement_evidence
FOR EACH STATEMENT EXECUTE FUNCTION public.billing_pilot_reject_truncate();

CREATE FUNCTION public.billing_pilot_validate_opening_header()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  grant_row billing_pilot_grants%ROWTYPE;
  latest_row billing_pilot_opening_headers%ROWTYPE;
  workspace_owner uuid;
  audit_row identity_audit_events%ROWTYPE;
BEGIN
  SELECT * INTO grant_row FROM billing_pilot_grants
  WHERE id=NEW.grant_id AND workspace_id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND OR grant_row.policy_version<>NEW.policy_version OR grant_row.policy_hash<>NEW.policy_hash THEN
    RAISE EXCEPTION 'opening header grant policy mismatch' USING ERRCODE='23514';
  END IF;
  SELECT owner_user_id INTO workspace_owner FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  IF workspace_owner IS DISTINCT FROM NEW.issuer_actor_id OR NOT EXISTS (
    SELECT 1 FROM identity_memberships WHERE workspace_id=NEW.workspace_id AND user_id=NEW.issuer_actor_id
  ) THEN
    RAISE EXCEPTION 'opening header issuer is not the current workspace owner' USING ERRCODE='23514';
  END IF;
  SELECT * INTO latest_row FROM billing_pilot_opening_headers
  WHERE grant_id=NEW.grant_id ORDER BY sequence DESC LIMIT 1;
  IF NEW.sequence=1 THEN
    IF FOUND OR NEW.predecessor_id IS NOT NULL OR NEW.source_kind<>'initial_enrollment' OR NEW.cutover_at<>grant_row.created_at OR NEW.issuer_actor_id<>grant_row.issued_by THEN
      RAISE EXCEPTION 'invalid initial opening header' USING ERRCODE='23514';
    END IF;
  ELSE
    IF NOT FOUND OR latest_row.id IS DISTINCT FROM NEW.predecessor_id OR latest_row.sequence+1<>NEW.sequence OR latest_row.cutover_at<>NEW.cutover_at OR latest_row.policy_version<>NEW.policy_version OR latest_row.policy_hash<>NEW.policy_hash OR NEW.source_kind<>'reconciliation' THEN
      RAISE EXCEPTION 'opening header successor does not extend the current chain' USING ERRCODE='23514';
    END IF;
  END IF;
  SELECT * INTO audit_row FROM identity_audit_events WHERE id=NEW.audit_id;
  IF NOT FOUND OR audit_row.workspace_id<>NEW.workspace_id OR audit_row.actor_user_id<>NEW.issuer_actor_id OR audit_row.action<>'billing.pilot.opening_recorded' OR audit_row.target_type<>'pilot_grant' OR audit_row.target_id<>NEW.grant_id::text OR audit_row.metadata->>'opening_id'<>NEW.id::text OR audit_row.metadata->>'sequence'<>NEW.sequence::text THEN
    RAISE EXCEPTION 'opening header audit proof mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER billing_pilot_opening_headers_insert_guard
BEFORE INSERT ON billing_pilot_opening_headers
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_validate_opening_header();
CREATE TRIGGER billing_pilot_opening_headers_immutable
BEFORE UPDATE OR DELETE ON billing_pilot_opening_headers
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_reject_append_only_mutation();
CREATE TRIGGER billing_pilot_opening_headers_no_truncate BEFORE TRUNCATE ON billing_pilot_opening_headers
FOR EACH STATEMENT EXECUTE FUNCTION public.billing_pilot_reject_truncate();

CREATE FUNCTION public.billing_pilot_entry_manifest_hash(target_header uuid, target_meter varchar)
RETURNS varchar
LANGUAGE sql
STABLE
AS $$
  SELECT encode(digest(coalesce(string_agg(entry_ordinal::text || ':' || backing_hash, E'\n' ORDER BY entry_ordinal), ''), 'sha256'), 'hex')
  FROM billing_pilot_opening_entries WHERE header_id=target_header AND meter=target_meter
$$;

CREATE FUNCTION public.billing_pilot_source_summary_hash(target_header uuid, target_meter varchar)
RETURNS varchar
LANGUAGE sql
STABLE
AS $$
  SELECT encode(digest(coalesce(string_agg(
    octet_length(source_kind)::text || ':' || source_kind ||
    octet_length(source_id::text)::text || ':' || source_id::text ||
    octet_length(source_fingerprint)::text || ':' || source_fingerprint ||
    octet_length(source_version)::text || ':' || source_version,
    E'\n' ORDER BY entry_ordinal), ''), 'sha256'), 'hex')
  FROM billing_pilot_opening_entries WHERE header_id=target_header AND meter=target_meter
$$;

CREATE FUNCTION public.billing_pilot_inventory_manifest_hash(target_header uuid)
RETURNS varchar
LANGUAGE sql
STABLE
AS $$
  SELECT encode(digest(coalesce(string_agg(
    meter || ':' || totals_state || ':' || coalesce(used::text,'~') || ':' || coalesce(held::text,'~') || ':' ||
    known_used_lower_bound::text || ':' || known_held_lower_bound::text || ':' || coalesce(reason,'~') || ':' || entry_count::text || ':' || entry_hash || ':' || source_summary_hash,
    E'\n' ORDER BY meter), ''), 'sha256'), 'hex')
  FROM billing_pilot_opening_meter_snapshots WHERE header_id=target_header
$$;

CREATE FUNCTION public.billing_pilot_check_opening_snapshot_completeness()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  snapshot_row billing_pilot_opening_meter_snapshots%ROWTYPE;
  actual_count integer;
  actual_used bigint;
  actual_held bigint;
  actual_lower bigint;
BEGIN
  IF (SELECT count(*) FROM billing_pilot_opening_meter_snapshots WHERE header_id=NEW.header_id)<>5 THEN
    RAISE EXCEPTION 'opening header must contain all five capacity meter snapshots' USING ERRCODE='23514';
  END IF;
  FOR snapshot_row IN SELECT * FROM billing_pilot_opening_meter_snapshots WHERE header_id=NEW.header_id LOOP
    SELECT count(*)::integer,
      coalesce(sum(quantity) FILTER (WHERE classification='used'),0),
      coalesce(sum(quantity) FILTER (WHERE classification='held'),0),
      coalesce(sum(known_lower_bound) FILTER (WHERE classification IN ('used','held','unresolved')),0)
    INTO actual_count,actual_used,actual_held,actual_lower
    FROM billing_pilot_opening_entries WHERE header_id=snapshot_row.header_id AND meter=snapshot_row.meter;
    IF actual_count<>snapshot_row.entry_count OR public.billing_pilot_entry_manifest_hash(snapshot_row.header_id,snapshot_row.meter)<>snapshot_row.entry_hash OR public.billing_pilot_source_summary_hash(snapshot_row.header_id,snapshot_row.meter)<>snapshot_row.source_summary_hash THEN
      RAISE EXCEPTION 'opening snapshot entry count or hash mismatch' USING ERRCODE='23514';
    END IF;
    IF snapshot_row.totals_state='verified' AND (snapshot_row.used<>actual_used OR snapshot_row.held<>actual_held OR snapshot_row.known_used_lower_bound<>actual_used OR snapshot_row.known_held_lower_bound<>actual_held) THEN
      RAISE EXCEPTION 'verified opening snapshot totals do not match entries' USING ERRCODE='23514';
    END IF;
    IF snapshot_row.totals_state='unavailable' AND snapshot_row.known_used_lower_bound+snapshot_row.known_held_lower_bound>actual_lower THEN
      RAISE EXCEPTION 'unavailable opening lower bounds exceed confirmed entries' USING ERRCODE='23514';
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM billing_pilot_opening_entries e
      WHERE e.header_id=NEW.header_id AND e.classification IN ('used','held')
      AND EXISTS (SELECT 1 FROM billing_pilot_opening_entries e2 WHERE e2.header_id=e.header_id AND e2.meter=e.meter AND e2.entry_ordinal<>e.entry_ordinal AND e2.classification IN ('used','held') AND e2.resource_kind=e.resource_kind AND e2.resource_id=e.resource_id))>0 THEN
    RAISE EXCEPTION 'opening manifest contains duplicate counted logical resources' USING ERRCODE='23514';
  END IF;
  IF public.billing_pilot_inventory_manifest_hash(NEW.header_id)<>(SELECT inventory_hash FROM billing_pilot_opening_headers WHERE id=NEW.header_id) THEN
    RAISE EXCEPTION 'opening inventory hash mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER billing_pilot_opening_snapshot_complete
AFTER INSERT ON billing_pilot_opening_meter_snapshots
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_check_opening_snapshot_completeness();
CREATE TRIGGER billing_pilot_opening_meter_snapshots_immutable
BEFORE UPDATE OR DELETE ON billing_pilot_opening_meter_snapshots
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_reject_append_only_mutation();
CREATE TRIGGER billing_pilot_opening_meter_snapshots_no_truncate BEFORE TRUNCATE ON billing_pilot_opening_meter_snapshots
FOR EACH STATEMENT EXECUTE FUNCTION public.billing_pilot_reject_truncate();

CREATE FUNCTION public.billing_pilot_validate_opening_entry()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM billing_pilot_opening_meter_snapshots
    WHERE header_id=NEW.header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter) THEN
    RAISE EXCEPTION 'opening entry has no matching tenant snapshot' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER billing_pilot_opening_entries_insert_guard BEFORE INSERT ON billing_pilot_opening_entries
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_validate_opening_entry();
CREATE TRIGGER billing_pilot_opening_entries_immutable BEFORE UPDATE OR DELETE ON billing_pilot_opening_entries
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_reject_append_only_mutation();
CREATE TRIGGER billing_pilot_opening_entries_no_truncate BEFORE TRUNCATE ON billing_pilot_opening_entries
FOR EACH STATEMENT EXECUTE FUNCTION public.billing_pilot_reject_truncate();

CREATE FUNCTION public.billing_pilot_validate_generation_birth()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  allocation_row billing_pilot_resource_allocations%ROWTYPE;
  entry_row billing_pilot_opening_entries%ROWTYPE;
  header_row billing_pilot_opening_headers%ROWTYPE;
  reservation_row billing_pilot_reservations%ROWTYPE;
  line_row billing_pilot_reservation_lines%ROWTYPE;
BEGIN
  SELECT * INTO allocation_row FROM billing_pilot_resource_allocations
  WHERE id=NEW.allocation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot allocation generation has no allocation' USING ERRCODE='23514'; END IF;
  IF NEW.generation=1 AND NEW.row_version=1 AND NEW.current_effect_id IS NULL THEN
    IF NEW.backing='opening_capacity' THEN
      SELECT * INTO entry_row FROM billing_pilot_opening_entries WHERE header_id=NEW.opening_header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter AND entry_ordinal=NEW.opening_entry_ordinal;
      SELECT * INTO header_row FROM billing_pilot_opening_headers WHERE id=NEW.opening_header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
      IF NOT FOUND OR entry_row.classification NOT IN ('used','held') OR entry_row.resource_id<>allocation_row.resource_id OR entry_row.resource_kind<>allocation_row.resource_kind OR NEW.quantity<>entry_row.quantity OR NEW.state<>entry_row.classification OR NEW.birth_operation_id<>header_row.id THEN
        RAISE EXCEPTION 'opening allocation generation does not match counted opening entry' USING ERRCODE='23514';
      END IF;
    ELSE
      SELECT * INTO reservation_row FROM billing_pilot_reservations WHERE id=NEW.reservation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
      SELECT * INTO line_row FROM billing_pilot_reservation_lines WHERE reservation_id=NEW.reservation_id AND workspace_id=NEW.workspace_id AND meter=NEW.meter;
      IF NOT FOUND OR reservation_row.producer<>allocation_row.producer OR reservation_row.operation_id<>NEW.birth_operation_id OR line_row.requested<>NEW.quantity OR NEW.state<>'held' OR reservation_row.job_or_resource_id<>allocation_row.resource_id::text THEN
        RAISE EXCEPTION 'pilot reservation allocation birth proof mismatch' USING ERRCODE='23514';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER billing_pilot_allocation_generations_birth_guard BEFORE INSERT ON billing_pilot_allocation_generations
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_validate_generation_birth();

CREATE FUNCTION public.billing_pilot_guard_allocation_generation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  effect_row billing_pilot_capacity_effects%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'pilot allocation generations are permanent' USING ERRCODE='55000'; END IF;
  IF NEW.allocation_id IS DISTINCT FROM OLD.allocation_id OR NEW.generation IS DISTINCT FROM OLD.generation OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.grant_id IS DISTINCT FROM OLD.grant_id OR NEW.meter IS DISTINCT FROM OLD.meter OR NEW.backing IS DISTINCT FROM OLD.backing OR NEW.opening_header_id IS DISTINCT FROM OLD.opening_header_id OR NEW.opening_entry_ordinal IS DISTINCT FROM OLD.opening_entry_ordinal OR NEW.reservation_id IS DISTINCT FROM OLD.reservation_id OR NEW.birth_operation_id IS DISTINCT FROM OLD.birth_operation_id OR NEW.quantity IS DISTINCT FROM OLD.quantity OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.row_version<>OLD.row_version+1 OR NEW.current_effect_id IS NULL THEN
    RAISE EXCEPTION 'pilot allocation generation provenance is immutable' USING ERRCODE='55000';
  END IF;
  SELECT * INTO effect_row FROM billing_pilot_capacity_effects WHERE id=NEW.current_effect_id AND allocation_id=NEW.allocation_id AND generation=NEW.generation AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter;
  IF NOT FOUND OR effect_row.before_state<>OLD.state OR effect_row.after_state<>NEW.state OR NOT ((OLD.state='held' AND NEW.state IN ('used','released')) OR (OLD.state='used' AND NEW.state='released')) THEN
    RAISE EXCEPTION 'pilot allocation generation transition lacks exact effect' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER billing_pilot_allocation_generations_guard BEFORE UPDATE OR DELETE ON billing_pilot_allocation_generations
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_guard_allocation_generation();
CREATE TRIGGER billing_pilot_allocation_generations_no_truncate BEFORE TRUNCATE ON billing_pilot_allocation_generations
FOR EACH STATEMENT EXECUTE FUNCTION public.billing_pilot_reject_truncate();

CREATE FUNCTION public.billing_pilot_guard_resource_allocation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  old_generation_state varchar(16);
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'pilot resource allocations are permanent' USING ERRCODE='55000'; END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.grant_id IS DISTINCT FROM OLD.grant_id OR NEW.meter IS DISTINCT FROM OLD.meter OR NEW.producer IS DISTINCT FROM OLD.producer OR NEW.resource_kind IS DISTINCT FROM OLD.resource_kind OR NEW.resource_id IS DISTINCT FROM OLD.resource_id OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.current_generation<>OLD.current_generation+1 OR NEW.row_version<>OLD.row_version+1 THEN
    RAISE EXCEPTION 'pilot resource allocation identity is immutable' USING ERRCODE='55000';
  END IF;
  SELECT state INTO old_generation_state FROM billing_pilot_allocation_generations WHERE allocation_id=OLD.id AND generation=OLD.current_generation FOR UPDATE;
  IF old_generation_state IS DISTINCT FROM 'released' OR NOT EXISTS (SELECT 1 FROM billing_pilot_allocation_generations WHERE allocation_id=NEW.id AND generation=NEW.current_generation AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter) THEN
    RAISE EXCEPTION 'pilot resource allocation can advance only from a released generation' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER billing_pilot_resource_allocations_guard BEFORE UPDATE OR DELETE ON billing_pilot_resource_allocations
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_guard_resource_allocation();
CREATE TRIGGER billing_pilot_resource_allocations_no_truncate BEFORE TRUNCATE ON billing_pilot_resource_allocations
FOR EACH STATEMENT EXECUTE FUNCTION public.billing_pilot_reject_truncate();

CREATE FUNCTION public.billing_pilot_validate_capacity_effect()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  allocation_row billing_pilot_resource_allocations%ROWTYPE;
  generation_row billing_pilot_allocation_generations%ROWTYPE;
  audit_row identity_audit_events%ROWTYPE;
  expected_action text;
  expected_target text;
  proof jsonb;
  proof_hash text;
BEGIN
  SELECT * INTO allocation_row FROM billing_pilot_resource_allocations WHERE id=NEW.allocation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter FOR UPDATE;
  SELECT * INTO generation_row FROM billing_pilot_allocation_generations WHERE allocation_id=NEW.allocation_id AND generation=NEW.generation AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter FOR UPDATE;
  IF NOT FOUND OR allocation_row.producer<>NEW.producer OR generation_row.state<>NEW.before_state OR generation_row.current_effect_id IS NOT NULL THEN
    RAISE EXCEPTION 'pilot effect does not match current allocation generation' USING ERRCODE='23514';
  END IF;
  expected_action := replace(NEW.domain_operation,'.create','.created');
  expected_action := replace(expected_action,'.archive','.archived');
  expected_action := replace(expected_action,'.restore','.restored');
  expected_target := CASE allocation_row.resource_kind WHEN 'competitor' THEN 'competitor' WHEN 'planning_campaign' THEN 'campaign' WHEN 'advertising_campaign' THEN 'advertising_campaign' ELSE 'resource' END;
  SELECT * INTO audit_row FROM identity_audit_events WHERE id=NEW.audit_id;
  IF NOT FOUND OR audit_row.workspace_id<>NEW.workspace_id OR audit_row.actor_user_id<>NEW.actor_id OR audit_row.action<>expected_action OR audit_row.target_type<>expected_target OR audit_row.target_id<>allocation_row.resource_id::text THEN
    RAISE EXCEPTION 'pilot capacity effect audit does not identify its exact domain transition' USING ERRCODE='23514';
  END IF;
  proof := jsonb_build_object(
    'workspaceId',NEW.workspace_id,'grantId',NEW.grant_id,'allocationId',NEW.allocation_id,'generation',NEW.generation,
    'meter',NEW.meter,'producer',NEW.producer,'resourceKind',allocation_row.resource_kind,'resourceId',allocation_row.resource_id,
    'backing',generation_row.backing,'openingHeaderId',generation_row.opening_header_id,'openingEntryOrdinal',generation_row.opening_entry_ordinal,
    'reservationId',generation_row.reservation_id,'operationId',NEW.operation_id,'actorId',NEW.actor_id,
    'domainOperation',NEW.domain_operation,'requestKey',NEW.request_key,'requestDigest',NEW.request_digest,'intentHash',NEW.intent_hash,
    'effect',NEW.effect,'previousResourceVersion',NEW.previous_resource_version,'currentResourceVersion',NEW.current_resource_version,
    'beforeState',NEW.before_state,'afterState',NEW.after_state,'units',NEW.units,'auditId',NEW.audit_id,'evidenceRevision',NEW.evidence_revision
  );
  proof_hash := encode(digest(proof::text,'sha256'),'hex');
  IF proof_hash<>NEW.result_hash THEN RAISE EXCEPTION 'pilot capacity effect result hash mismatch' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER billing_pilot_capacity_effects_insert_guard BEFORE INSERT ON billing_pilot_capacity_effects
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_validate_capacity_effect();
CREATE TRIGGER billing_pilot_capacity_effects_immutable BEFORE UPDATE OR DELETE ON billing_pilot_capacity_effects
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_reject_append_only_mutation();
CREATE TRIGGER billing_pilot_capacity_effects_no_truncate BEFORE TRUNCATE ON billing_pilot_capacity_effects
FOR EACH STATEMENT EXECUTE FUNCTION public.billing_pilot_reject_truncate();

CREATE FUNCTION public.billing_pilot_validate_request_binding()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  audit_row identity_audit_events%ROWTYPE;
  effect_row billing_pilot_capacity_effects%ROWTYPE;
  allocation_row billing_pilot_resource_allocations%ROWTYPE;
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT * INTO audit_row FROM identity_audit_events WHERE id=NEW.audit_id;
    IF NEW.state='committed' THEN
      SELECT * INTO effect_row FROM billing_pilot_capacity_effects WHERE id=NEW.effect_id AND allocation_id=NEW.allocation_id AND generation=NEW.generation AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
      SELECT * INTO allocation_row FROM billing_pilot_resource_allocations WHERE id=NEW.allocation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
      IF NOT FOUND OR effect_row.actor_id<>NEW.actor_id OR effect_row.domain_operation<>NEW.domain_operation OR effect_row.request_key<>NEW.request_key OR effect_row.request_digest<>NEW.request_digest OR effect_row.operation_id<>NEW.operation_id OR effect_row.audit_id<>NEW.audit_id OR allocation_row.resource_id<>NEW.resource_id OR audit_row.workspace_id<>NEW.workspace_id OR audit_row.actor_user_id<>NEW.actor_id THEN
        RAISE EXCEPTION 'capacity request binding does not match its immutable effect' USING ERRCODE='23514';
      END IF;
    ELSE
      IF audit_row.workspace_id<>NEW.workspace_id OR audit_row.actor_user_id<>NEW.actor_id OR audit_row.action<>'billing.pilot.request_blocked' OR audit_row.target_type<>'pilot_request' OR audit_row.target_id<>NEW.id::text THEN
        RAISE EXCEPTION 'scrubbed request tombstone lacks its exact blocked audit' USING ERRCODE='23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'pilot capacity request bindings are permanent' USING ERRCODE='55000'; END IF;
  SELECT * INTO audit_row FROM identity_audit_events WHERE id=NEW.scrub_audit_id;
  IF OLD.state<>'committed' OR NEW.state<>'scrubbed' OR NEW.scrubbed_at IS NULL OR NEW.id IS DISTINCT FROM OLD.id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.actor_id IS DISTINCT FROM OLD.actor_id OR NEW.domain_operation IS DISTINCT FROM OLD.domain_operation OR NEW.request_key IS DISTINCT FROM OLD.request_key OR NEW.request_digest IS DISTINCT FROM OLD.request_digest OR NEW.grant_id IS DISTINCT FROM OLD.grant_id OR NEW.allocation_id IS DISTINCT FROM OLD.allocation_id OR NEW.generation IS DISTINCT FROM OLD.generation OR NEW.resource_id IS DISTINCT FROM OLD.resource_id OR NEW.operation_id IS DISTINCT FROM OLD.operation_id OR NEW.effect_id IS DISTINCT FROM OLD.effect_id OR NEW.audit_id IS DISTINCT FROM OLD.audit_id OR audit_row.workspace_id<>NEW.workspace_id OR audit_row.actor_user_id<>NEW.actor_id OR audit_row.action<>'billing.pilot.request_scrubbed' OR audit_row.target_type<>'pilot_request' OR audit_row.target_id<>NEW.id::text THEN
    RAISE EXCEPTION 'pilot request binding permits only its exact scrub transition' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER billing_pilot_capacity_request_bindings_guard BEFORE INSERT OR UPDATE OR DELETE ON billing_pilot_capacity_request_bindings
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_validate_request_binding();
CREATE TRIGGER billing_pilot_capacity_request_bindings_no_truncate BEFORE TRUNCATE ON billing_pilot_capacity_request_bindings
FOR EACH STATEMENT EXECUTE FUNCTION public.billing_pilot_reject_truncate();

CREATE FUNCTION public.billing_pilot_require_effect_binding()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM billing_pilot_capacity_request_bindings WHERE effect_id=NEW.id AND allocation_id=NEW.allocation_id AND generation=NEW.generation AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND state='committed') THEN
    RAISE EXCEPTION 'capacity effect has no permanent request binding' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER billing_pilot_capacity_effects_require_request_binding
AFTER INSERT ON billing_pilot_capacity_effects
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_require_effect_binding();
