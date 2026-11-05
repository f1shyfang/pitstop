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
  creation_transaction_id bigint NOT NULL DEFAULT txid_current(),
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
  creation_transaction_id bigint NOT NULL DEFAULT txid_current(),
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
    known_used_lower_bound + known_held_lower_bound <= 9000000000000000 AND
    ((used IS NULL AND held IS NULL) OR (used IS NOT NULL AND held IS NOT NULL AND used BETWEEN 0 AND 9000000000000000 AND held BETWEEN 0 AND 9000000000000000 AND used + held <= 9000000000000000)) AND
    ((meter_kind='lifetime' AND totals_state='verified' AND used IS NOT NULL AND held IS NOT NULL AND used + held <= meter_limit AND known_used_lower_bound=used AND known_held_lower_bound=held AND unavailable_reason IS NULL AND opening_header_id IS NULL AND opening_meter_sequence IS NULL) OR
     (meter_kind='capacity' AND opening_header_id IS NOT NULL AND opening_meter_sequence IS NOT NULL AND opening_meter_sequence BETWEEN 1 AND 9000000000000000 AND
       ((totals_state='verified' AND used IS NOT NULL AND held IS NOT NULL AND known_used_lower_bound=used AND known_held_lower_bound=held AND unavailable_reason IS NULL) OR
        (totals_state='unavailable' AND used IS NULL AND held IS NULL AND unavailable_reason IS NOT NULL AND unavailable_reason IN ('missing_source_binding','ambiguous_backing','missing_measurement','unconfirmed_deletion','legacy_quota_mismatch','inventory_limit_exceeded','reconciliation_required','missing_baseline'))))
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
  creation_transaction_id bigint NOT NULL DEFAULT txid_current(),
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
    (totals_state='verified' AND used IS NOT NULL AND held IS NOT NULL AND used BETWEEN 0 AND 9000000000000000 AND held BETWEEN 0 AND 9000000000000000 AND used+held<=9000000000000000 AND known_used_lower_bound=used AND known_held_lower_bound=held AND reason IS NULL) OR
    (totals_state='unavailable' AND used IS NULL AND held IS NULL AND known_used_lower_bound BETWEEN 0 AND 9000000000000000 AND known_held_lower_bound BETWEEN 0 AND 9000000000000000 AND reason IS NOT NULL AND reason IN ('missing_source_binding','ambiguous_backing','missing_measurement','unconfirmed_deletion','legacy_quota_mismatch','inventory_limit_exceeded','reconciliation_required','missing_baseline'))
  ),
  CONSTRAINT billing_pilot_opening_meter_snapshots_lower_bound_sum_check CHECK (known_used_lower_bound + known_held_lower_bound <= 9000000000000000),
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
  known_used_lower_bound bigint NOT NULL,
  known_held_lower_bound bigint NOT NULL,
  backing_provenance jsonb NOT NULL,
  source_version varchar(128) NOT NULL,
  backing_hash varchar(64) NOT NULL,
  CONSTRAINT billing_pilot_opening_entries_pk PRIMARY KEY (header_id, meter, entry_ordinal),
  CONSTRAINT billing_pilot_opening_entries_source_unique UNIQUE (header_id, meter, source_kind, source_id),
  CONSTRAINT billing_pilot_opening_entries_scope_unique UNIQUE (header_id, workspace_id, grant_id, meter, entry_ordinal),
  CONSTRAINT billing_pilot_opening_entries_snapshot_fk FOREIGN KEY (header_id, workspace_id, grant_id, meter)
    REFERENCES billing_pilot_opening_meter_snapshots(header_id, workspace_id, grant_id, meter) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_opening_entries_ordinal_check CHECK (entry_ordinal BETWEEN 0 AND 9999),
  CONSTRAINT billing_pilot_opening_entries_hash_check CHECK (source_fingerprint ~ '^[0-9a-f]{64}$' AND backing_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT billing_pilot_opening_entries_provenance_size_check CHECK (octet_length(backing_provenance::text) <= 32768),
  CONSTRAINT billing_pilot_opening_entries_source_check CHECK (
    (source_kind='intelligence_competitor' AND meter='intelligence.competitors') OR
    (source_kind='planning_campaign' AND meter='planning.campaigns') OR
    (source_kind='advertising_campaign' AND meter='advertising.campaigns') OR
    (source_kind IN ('publishing_account','publishing_oauth_flow') AND meter='publishing.connections') OR
    (source_kind IN ('creative_media','creative_media_effect','creative_job') AND meter='storage.bytes')
  ),
  CONSTRAINT billing_pilot_opening_entries_resource_check CHECK (
    (resource_kind IS NULL AND resource_id IS NULL) OR
    (resource_kind IS NOT NULL AND resource_id IS NOT NULL AND (
      (meter='intelligence.competitors' AND resource_kind='competitor') OR
      (meter='planning.campaigns' AND resource_kind='planning_campaign') OR
      (meter='advertising.campaigns' AND resource_kind='advertising_campaign') OR
      (meter='publishing.connections' AND resource_kind='publishing_connection') OR
      (meter='storage.bytes' AND resource_kind='creative_media')
    ))
  ),
  CONSTRAINT billing_pilot_opening_entries_quantity_check CHECK (
    known_lower_bound BETWEEN 0 AND 9000000000000000 AND known_used_lower_bound BETWEEN 0 AND 9000000000000000 AND known_held_lower_bound BETWEEN 0 AND 9000000000000000 AND known_used_lower_bound+known_held_lower_bound<=9000000000000000 AND
    known_lower_bound=known_used_lower_bound+known_held_lower_bound AND
    ((classification='used' AND resource_kind IS NOT NULL AND quantity IS NOT NULL AND quantity BETWEEN 1 AND 9000000000000000 AND known_lower_bound=quantity AND known_used_lower_bound=quantity AND known_held_lower_bound=0) OR
     (classification='held' AND resource_kind IS NOT NULL AND quantity IS NOT NULL AND quantity BETWEEN 1 AND 9000000000000000 AND known_lower_bound=quantity AND known_used_lower_bound=0 AND known_held_lower_bound=quantity) OR
     (classification='released' AND resource_kind IS NOT NULL AND quantity IS NOT NULL AND quantity BETWEEN 1 AND 9000000000000000 AND known_lower_bound=0 AND known_used_lower_bound=0 AND known_held_lower_bound=0) OR
     (classification='unresolved' AND quantity IS NULL AND known_lower_bound=known_used_lower_bound+known_held_lower_bound))
  ),
  CONSTRAINT billing_pilot_opening_entries_classification_check CHECK (classification IN ('used','held','released','unresolved'))
);

ALTER TABLE billing_pilot_usage ADD CONSTRAINT billing_pilot_usage_opening_snapshot_fk
  FOREIGN KEY (opening_header_id, workspace_id, grant_id, meter, opening_meter_sequence)
  REFERENCES billing_pilot_opening_meter_snapshots(header_id, workspace_id, grant_id, meter, header_sequence)
  ON DELETE RESTRICT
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
  current_storage_effect_id uuid,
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
  CONSTRAINT billing_pilot_allocation_generations_meter_effect_check CHECK ((meter='storage.bytes' AND current_effect_id IS NULL) OR (meter<>'storage.bytes' AND current_storage_effect_id IS NULL)),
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
  CONSTRAINT billing_pilot_capacity_effects_domain_effect_check CHECK (
    (effect='create' AND domain_operation IN ('intelligence.competitor.create','planning.campaign.create','advertising.campaign.create')) OR
    (effect='archive' AND domain_operation IN ('intelligence.competitor.archive','planning.campaign.archive','advertising.campaign.archive')) OR
    (effect='restore' AND domain_operation IN ('intelligence.competitor.restore','planning.campaign.restore','advertising.campaign.restore'))
  ),
  CONSTRAINT billing_pilot_capacity_effects_value_check CHECK (generation BETWEEN 1 AND 9000000000000000 AND current_resource_version BETWEEN 1 AND 9000000000000000 AND (previous_resource_version IS NULL OR previous_resource_version BETWEEN 1 AND 9000000000000000) AND units=1),
  CONSTRAINT billing_pilot_capacity_effects_hash_check CHECK (intent_hash ~ '^[0-9a-f]{64}$' AND result_hash ~ '^[0-9a-f]{64}$' AND request_digest ~ '^[0-9a-f]{64,128}$')
);

ALTER TABLE billing_pilot_allocation_generations ADD CONSTRAINT billing_pilot_allocation_generations_current_effect_fk
  FOREIGN KEY (current_effect_id, allocation_id, generation, workspace_id, grant_id, meter)
  REFERENCES billing_pilot_capacity_effects(id, allocation_id, generation, workspace_id, grant_id, meter)
  ON DELETE RESTRICT
  DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE billing_pilot_resource_allocations ADD CONSTRAINT billing_pilot_resource_allocations_current_generation_fk
  FOREIGN KEY (id, current_generation, workspace_id, grant_id, meter)
  REFERENCES billing_pilot_allocation_generations(allocation_id, generation, workspace_id, grant_id, meter)
  ON DELETE RESTRICT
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
  CONSTRAINT billing_pilot_capacity_request_bindings_key_check CHECK (length(request_key) BETWEEN 16 AND 128 AND request_key !~ '[^!-~]'),
  CONSTRAINT billing_pilot_capacity_request_bindings_state_check CHECK (
    (state='committed' AND request_digest IS NOT NULL AND request_digest ~ '^[0-9a-f]{64,128}$' AND allocation_id IS NOT NULL AND generation IS NOT NULL AND resource_id IS NOT NULL AND operation_id IS NOT NULL AND effect_id IS NOT NULL AND scrub_audit_id IS NULL AND scrubbed_at IS NULL) OR
    (state='scrubbed' AND scrubbed_at IS NOT NULL AND ((allocation_id IS NULL AND generation IS NULL AND resource_id IS NULL AND operation_id IS NULL AND effect_id IS NULL) OR (allocation_id IS NOT NULL AND generation IS NOT NULL AND resource_id IS NOT NULL AND operation_id IS NOT NULL AND effect_id IS NOT NULL)))
  )
);

CREATE FUNCTION public.billing_pilot_stamp_creation_transaction()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.creation_transaction_id := txid_current();
  RETURN NEW;
END;
$$;
CREATE TRIGGER billing_pilot_grants_creation_transaction
BEFORE INSERT ON billing_pilot_grants
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_stamp_creation_transaction();
CREATE TRIGGER billing_pilot_usage_creation_transaction
BEFORE INSERT ON billing_pilot_usage
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_stamp_creation_transaction();
CREATE TRIGGER billing_pilot_opening_headers_creation_transaction
BEFORE INSERT ON billing_pilot_opening_headers
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_stamp_creation_transaction();

CREATE FUNCTION public.billing_pilot_guard_usage_projection()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  grant_row billing_pilot_grants%ROWTYPE;
  latest_header billing_pilot_opening_headers%ROWTYPE;
  snapshot_row billing_pilot_opening_meter_snapshots%ROWTYPE;
  workspace_owner uuid;
  actual_used bigint;
  actual_held bigint;
  opening_used bigint;
  opening_held bigint;
  is_initial_placeholder_transition boolean := false;
BEGIN
  IF NEW.grant_id IS DISTINCT FROM OLD.grant_id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.meter IS DISTINCT FROM OLD.meter OR NEW.meter_kind IS DISTINCT FROM OLD.meter_kind OR NEW.meter_limit IS DISTINCT FROM OLD.meter_limit OR NEW.creation_transaction_id IS DISTINCT FROM OLD.creation_transaction_id OR NEW.version<>OLD.version+1 OR NEW.updated_at<OLD.updated_at THEN
    RAISE EXCEPTION 'pilot usage identity or compare-and-swap version changed' USING ERRCODE='40001';
  END IF;
  SELECT owner_user_id INTO workspace_owner FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot usage workspace disappeared' USING ERRCODE='23514'; END IF;
  SELECT * INTO grant_row FROM billing_pilot_grants WHERE id=NEW.grant_id AND workspace_id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot usage grant scope disappeared' USING ERRCODE='23514'; END IF;

  IF NEW.meter_kind='lifetime' THEN
    IF NEW.opening_header_id IS NOT NULL OR NEW.opening_meter_sequence IS NOT NULL OR NEW.totals_state<>'verified' OR NEW.used IS NULL OR NEW.held IS NULL OR NEW.known_used_lower_bound<>NEW.used OR NEW.known_held_lower_bound<>NEW.held OR NEW.unavailable_reason IS NOT NULL THEN
      RAISE EXCEPTION 'lifetime pilot usage projection is invalid' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.meter_kind<>'capacity' OR NEW.opening_header_id IS NULL OR NEW.opening_meter_sequence IS NULL THEN
    RAISE EXCEPTION 'capacity pilot usage projection has no opening pointer' USING ERRCODE='23514';
  END IF;
  SELECT * INTO latest_header FROM billing_pilot_opening_headers
  WHERE grant_id=NEW.grant_id ORDER BY sequence DESC LIMIT 1;
  IF NOT FOUND OR latest_header.id IS DISTINCT FROM NEW.opening_header_id OR latest_header.sequence IS DISTINCT FROM NEW.opening_meter_sequence OR latest_header.workspace_id IS DISTINCT FROM NEW.workspace_id OR latest_header.policy_version IS DISTINCT FROM grant_row.policy_version OR latest_header.policy_hash IS DISTINCT FROM grant_row.policy_hash THEN
    RAISE EXCEPTION 'pilot usage pointer is not the latest accepted opening header' USING ERRCODE='40001';
  END IF;
  SELECT * INTO snapshot_row FROM billing_pilot_opening_meter_snapshots
  WHERE header_id=NEW.opening_header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter AND header_sequence=NEW.opening_meter_sequence;
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot usage pointer has no matching meter snapshot' USING ERRCODE='23514'; END IF;

  IF OLD.version=1 AND OLD.totals_state='unavailable' AND OLD.used IS NULL AND OLD.held IS NULL AND
     OLD.known_used_lower_bound=0 AND OLD.known_held_lower_bound=0 AND OLD.unavailable_reason='missing_source_binding' AND
     OLD.opening_header_id=NEW.opening_header_id AND OLD.opening_meter_sequence=1 AND
     NEW.opening_header_id=OLD.opening_header_id AND NEW.opening_meter_sequence=OLD.opening_meter_sequence AND
     NEW.version=2 AND grant_row.creation_transaction_id=txid_current() AND
     latest_header.creation_transaction_id=txid_current() AND OLD.creation_transaction_id=txid_current() THEN
    IF latest_header.sequence<>1 OR latest_header.predecessor_id IS NOT NULL OR latest_header.source_kind<>'initial_enrollment' OR
       NEW.totals_state IS DISTINCT FROM snapshot_row.totals_state OR NEW.used IS DISTINCT FROM snapshot_row.used OR
       NEW.held IS DISTINCT FROM snapshot_row.held OR
       NEW.known_used_lower_bound IS DISTINCT FROM snapshot_row.known_used_lower_bound OR
       NEW.known_held_lower_bound IS DISTINCT FROM snapshot_row.known_held_lower_bound OR
       NEW.unavailable_reason IS DISTINCT FROM snapshot_row.reason THEN
      RAISE EXCEPTION 'initial pilot placeholder must exactly match its same-transaction immutable snapshot' USING ERRCODE='23514';
    END IF;
    is_initial_placeholder_transition := true;
  END IF;

  IF NEW.opening_header_id IS DISTINCT FROM OLD.opening_header_id THEN
    IF latest_header.sequence<>OLD.opening_meter_sequence+1 OR latest_header.predecessor_id IS DISTINCT FROM OLD.opening_header_id OR latest_header.cutover_at IS DISTINCT FROM grant_row.created_at THEN
      RAISE EXCEPTION 'pilot opening pointer does not extend the previous cutover' USING ERRCODE='40001';
    END IF;
    IF NEW.totals_state IS DISTINCT FROM snapshot_row.totals_state OR NEW.used IS DISTINCT FROM snapshot_row.used OR NEW.held IS DISTINCT FROM snapshot_row.held OR NEW.known_used_lower_bound IS DISTINCT FROM snapshot_row.known_used_lower_bound OR NEW.known_held_lower_bound IS DISTINCT FROM snapshot_row.known_held_lower_bound OR NEW.unavailable_reason IS DISTINCT FROM snapshot_row.reason THEN
      RAISE EXCEPTION 'pilot usage reconciliation differs from the immutable snapshot' USING ERRCODE='23514';
    END IF;
  END IF;

  IF NEW.totals_state='verified' AND NOT is_initial_placeholder_transition AND (
    OLD.totals_state IS DISTINCT FROM 'verified' OR
    snapshot_row.totals_state IS DISTINCT FROM 'verified'
  ) AND NEW.opening_header_id IS NOT DISTINCT FROM OLD.opening_header_id THEN
    RAISE EXCEPTION 'unavailable pilot totals require a verified successor snapshot' USING ERRCODE='23514';
  END IF;

  IF NEW.totals_state='verified' THEN
    PERFORM 1 FROM billing_pilot_resource_allocations a
    JOIN billing_pilot_allocation_generations g
      ON g.allocation_id=a.id AND g.generation=a.current_generation AND g.workspace_id=a.workspace_id AND g.grant_id=a.grant_id AND g.meter=a.meter
    WHERE a.grant_id=NEW.grant_id AND a.workspace_id=NEW.workspace_id AND a.meter=NEW.meter
    ORDER BY a.id FOR UPDATE OF a,g;
    SELECT
      coalesce(sum(g.quantity) FILTER (WHERE g.state='used'),0),
      coalesce(sum(g.quantity) FILTER (WHERE g.state='held'),0)
    INTO actual_used,actual_held
    FROM billing_pilot_resource_allocations a
    JOIN billing_pilot_allocation_generations g
      ON g.allocation_id=a.id AND g.generation=a.current_generation AND g.workspace_id=a.workspace_id AND g.grant_id=a.grant_id AND g.meter=a.meter
    WHERE a.grant_id=NEW.grant_id AND a.workspace_id=NEW.workspace_id AND a.meter=NEW.meter;
    IF NEW.meter='storage.bytes' THEN
      PERFORM 1 FROM billing_pilot_generated_output_allocations a
      WHERE a.grant_id=NEW.grant_id AND a.workspace_id=NEW.workspace_id
      ORDER BY a.id FOR UPDATE;
      SELECT actual_used+coalesce(sum(actual_bytes) FILTER (WHERE state='used'),0),
             actual_held+coalesce(sum(requested_bytes) FILTER (WHERE state='held'),0)
        INTO actual_used,actual_held
        FROM billing_pilot_generated_output_allocations
       WHERE grant_id=NEW.grant_id AND workspace_id=NEW.workspace_id;
    END IF;
    IF NEW.used IS DISTINCT FROM actual_used OR NEW.held IS DISTINCT FROM actual_held OR NEW.known_used_lower_bound IS DISTINCT FROM actual_used OR NEW.known_held_lower_bound IS DISTINCT FROM actual_held OR NEW.unavailable_reason IS NOT NULL THEN
      RAISE EXCEPTION 'verified pilot usage differs from current allocation generations' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.totals_state='unavailable' THEN
    IF NEW.used IS NOT NULL OR NEW.held IS NOT NULL OR NEW.unavailable_reason IS NULL THEN
      RAISE EXCEPTION 'unavailable pilot totals cannot be guessed or rewritten' USING ERRCODE='23514';
    END IF;
    IF NEW.opening_header_id IS NOT DISTINCT FROM OLD.opening_header_id THEN
      PERFORM 1 FROM billing_pilot_resource_allocations a
      JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation AND g.workspace_id=a.workspace_id AND g.grant_id=a.grant_id AND g.meter=a.meter
      WHERE a.grant_id=NEW.grant_id AND a.workspace_id=NEW.workspace_id AND a.meter=NEW.meter
      ORDER BY a.id FOR UPDATE OF a,g;
      SELECT coalesce(sum(e.quantity) FILTER (WHERE e.classification='used'),0),
             coalesce(sum(e.quantity) FILTER (WHERE e.classification='held'),0)
      INTO opening_used,opening_held
      FROM billing_pilot_opening_entries e
      JOIN billing_pilot_allocation_generations birth ON birth.opening_header_id=e.header_id AND birth.opening_entry_ordinal=e.entry_ordinal AND birth.workspace_id=e.workspace_id AND birth.grant_id=e.grant_id AND birth.meter=e.meter AND birth.generation=1 AND birth.backing='opening_capacity'
      WHERE e.header_id=NEW.opening_header_id AND e.workspace_id=NEW.workspace_id AND e.grant_id=NEW.grant_id AND e.meter=NEW.meter;
      SELECT coalesce(sum(g.quantity) FILTER (WHERE g.state='used'),0),
             coalesce(sum(g.quantity) FILTER (WHERE g.state='held'),0)
      INTO actual_used,actual_held
      FROM billing_pilot_resource_allocations a
      JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation AND g.workspace_id=a.workspace_id AND g.grant_id=a.grant_id AND g.meter=a.meter
      WHERE a.grant_id=NEW.grant_id AND a.workspace_id=NEW.workspace_id AND a.meter=NEW.meter;
      IF NEW.meter='storage.bytes' THEN
        PERFORM 1 FROM billing_pilot_generated_output_allocations a
        WHERE a.grant_id=NEW.grant_id AND a.workspace_id=NEW.workspace_id
        ORDER BY a.id FOR UPDATE;
        SELECT actual_used+coalesce(sum(actual_bytes) FILTER (WHERE state='used'),0),
               actual_held+coalesce(sum(requested_bytes) FILTER (WHERE state='held'),0)
          INTO actual_used,actual_held
          FROM billing_pilot_generated_output_allocations
         WHERE grant_id=NEW.grant_id AND workspace_id=NEW.workspace_id;
      END IF;
      IF snapshot_row.known_used_lower_bound<opening_used OR snapshot_row.known_held_lower_bound<opening_held OR
         NEW.known_used_lower_bound IS DISTINCT FROM snapshot_row.known_used_lower_bound-opening_used+actual_used OR
         NEW.known_held_lower_bound IS DISTINCT FROM snapshot_row.known_held_lower_bound-opening_held+actual_held OR
         (NOT is_initial_placeholder_transition AND NEW.unavailable_reason IS DISTINCT FROM OLD.unavailable_reason) THEN
        RAISE EXCEPTION 'unavailable pilot projection does not match persisted opening entries and current allocation effects' USING ERRCODE='23514';
      END IF;
    END IF;
  ELSE
    RAISE EXCEPTION 'unknown pilot totals state' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER billing_pilot_usage_projection_guard
BEFORE UPDATE ON billing_pilot_usage
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_guard_usage_projection();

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
     NEW.creation_transaction_id IS DISTINCT FROM OLD.creation_transaction_id OR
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
  IF jsonb_typeof(NEW.provenance) IS DISTINCT FROM 'object' OR
     NEW.provenance->>'protocol' IS DISTINCT FROM 'mvp-opening-v1' OR
     jsonb_typeof(NEW.provenance->'collectors') IS DISTINCT FROM 'array' OR
     jsonb_typeof(NEW.provenance->'stage_manifests') IS DISTINCT FROM 'object' OR
     (SELECT count(*) FROM jsonb_object_keys(NEW.provenance->'stage_manifests'))<>5 OR
     NOT (NEW.provenance->'stage_manifests' ?& ARRAY['intelligence.competitors','planning.campaigns','advertising.campaigns','publishing.connections','storage.bytes']) THEN
    RAISE EXCEPTION 'opening header provenance is incomplete' USING ERRCODE='23514';
  END IF;
  SELECT owner_user_id INTO workspace_owner FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  SELECT * INTO grant_row FROM billing_pilot_grants
  WHERE id=NEW.grant_id AND workspace_id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND OR grant_row.policy_version<>NEW.policy_version OR grant_row.policy_hash<>NEW.policy_hash THEN
    RAISE EXCEPTION 'opening header grant policy mismatch' USING ERRCODE='23514';
  END IF;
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
  IF NOT FOUND OR audit_row.workspace_id IS DISTINCT FROM NEW.workspace_id OR audit_row.actor_user_id IS DISTINCT FROM NEW.issuer_actor_id OR audit_row.action IS DISTINCT FROM 'billing.pilot.opening_recorded' OR audit_row.target_type IS DISTINCT FROM 'pilot_grant' OR audit_row.target_id IS DISTINCT FROM NEW.grant_id::text OR audit_row.metadata->>'opening_id' IS DISTINCT FROM NEW.id::text OR audit_row.metadata->>'sequence' IS DISTINCT FROM NEW.sequence::text THEN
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

CREATE FUNCTION public.billing_pilot_field_bytes(value text)
RETURNS bytea
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE WHEN value IS NULL THEN convert_to('N;','UTF8') ELSE
    convert_to('S' || octet_length(convert_to(value,'UTF8'))::text || ':','UTF8') || convert_to(value,'UTF8') || convert_to(';','UTF8') END
$$;

CREATE FUNCTION public.billing_pilot_entry_backing_hash(target billing_pilot_opening_entries)
RETURNS varchar
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT encode(digest(
    public.billing_pilot_field_bytes('mvp-opening-entry-backing-v1') ||
    public.billing_pilot_field_bytes(target.header_id::text) || public.billing_pilot_field_bytes(target.workspace_id::text) ||
    public.billing_pilot_field_bytes(target.grant_id::text) || public.billing_pilot_field_bytes(target.meter) ||
    public.billing_pilot_field_bytes(target.entry_ordinal::text) || public.billing_pilot_field_bytes(target.source_kind) ||
    public.billing_pilot_field_bytes(target.source_id::text) || public.billing_pilot_field_bytes(target.source_fingerprint) ||
    public.billing_pilot_field_bytes(target.source_version) || public.billing_pilot_field_bytes(target.resource_kind) ||
    public.billing_pilot_field_bytes(target.resource_id::text) || public.billing_pilot_field_bytes(target.classification) ||
    public.billing_pilot_field_bytes(target.quantity::text) || public.billing_pilot_field_bytes(target.known_lower_bound::text) ||
    public.billing_pilot_field_bytes(target.known_used_lower_bound::text) || public.billing_pilot_field_bytes(target.known_held_lower_bound::text) ||
    public.billing_pilot_field_bytes(target.backing_provenance->>'protocol') || public.billing_pilot_field_bytes(target.backing_provenance->>'kind') ||
    public.billing_pilot_field_bytes(target.backing_provenance->>'reason') || public.billing_pilot_field_bytes(target.backing_provenance->>'allocation_id') ||
    public.billing_pilot_field_bytes(target.backing_provenance->>'generation') || public.billing_pilot_field_bytes(target.backing_provenance->>'reservation_id') ||
    public.billing_pilot_field_bytes(target.backing_provenance->>'reservation_operation_id') || public.billing_pilot_field_bytes(target.backing_provenance->>'reservation_line_version') ||
    public.billing_pilot_field_bytes(target.backing_provenance->>'opening_header_id') || public.billing_pilot_field_bytes(target.backing_provenance->>'opening_entry_ordinal') ||
    public.billing_pilot_field_bytes(target.backing_provenance->>'opening_audit_id') || public.billing_pilot_field_bytes(target.backing_provenance->>'current_effect_id') ||
    public.billing_pilot_field_bytes(target.backing_provenance->>'effect_operation_id') || public.billing_pilot_field_bytes(target.backing_provenance->>'effect_audit_id') ||
    public.billing_pilot_field_bytes(target.backing_provenance->>'request_binding_id') || public.billing_pilot_field_bytes(target.backing_provenance->>'domain_receipt_id') ||
    public.billing_pilot_field_bytes(target.backing_provenance->>'domain_operation_id') || public.billing_pilot_field_bytes(target.backing_provenance->>'domain_audit_id') ||
    public.billing_pilot_field_bytes(target.backing_provenance->>'resource_version') || public.billing_pilot_field_bytes(target.backing_provenance->>'backing_state') ||
    public.billing_pilot_field_bytes(target.backing_provenance->>'backing_quantity'), 'sha256'), 'hex')
$$;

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
  target_header uuid;
  snapshot_row billing_pilot_opening_meter_snapshots%ROWTYPE;
  actual_count integer;
  actual_used bigint;
  actual_held bigint;
  stage_manifest jsonb;
  expected_stages jsonb;
  stage_item jsonb;
  stage_name text;
  stage_count integer;
  all_stages_exhausted boolean;
BEGIN
  IF TG_TABLE_NAME='billing_pilot_opening_headers' THEN
    target_header := NEW.id;
  ELSE
    target_header := NEW.header_id;
  END IF;
  IF (SELECT count(*) FROM billing_pilot_opening_meter_snapshots WHERE header_id=target_header)<>5 THEN
    RAISE EXCEPTION 'opening header must contain all five capacity meter snapshots' USING ERRCODE='23514';
  END IF;
  FOR snapshot_row IN SELECT * FROM billing_pilot_opening_meter_snapshots WHERE header_id=target_header LOOP
    stage_manifest := (SELECT provenance->'stage_manifests'->snapshot_row.meter FROM billing_pilot_opening_headers WHERE id=target_header);
    expected_stages := CASE snapshot_row.meter
      WHEN 'intelligence.competitors' THEN '["intelligence_competitor"]'::jsonb
      WHEN 'planning.campaigns' THEN '["planning_campaign"]'::jsonb
      WHEN 'advertising.campaigns' THEN '["advertising_campaign"]'::jsonb
      WHEN 'publishing.connections' THEN '["publishing_account","publishing_oauth_flow"]'::jsonb
      WHEN 'storage.bytes' THEN '["creative_media","creative_media_effect","creative_job"]'::jsonb
      ELSE '[]'::jsonb END;
    IF jsonb_typeof(stage_manifest) IS DISTINCT FROM 'array' OR jsonb_array_length(stage_manifest)<>jsonb_array_length(expected_stages) THEN
      RAISE EXCEPTION 'opening stage manifest has an invalid fixed stage set' USING ERRCODE='23514';
    END IF;
    stage_count := 0;
    all_stages_exhausted := true;
    FOR stage_item IN SELECT value FROM jsonb_array_elements(stage_manifest) LOOP
      stage_name := expected_stages->>stage_count;
      IF jsonb_typeof(stage_item) IS DISTINCT FROM 'object' OR
         (SELECT count(*) FROM jsonb_object_keys(stage_item))<>5 OR
         NOT (stage_item ?& ARRAY['sourceKind','entryCount','firstSourceId','lastSourceId','exhausted']) OR
         stage_item->>'sourceKind' IS DISTINCT FROM stage_name OR
         jsonb_typeof(stage_item->'entryCount') IS DISTINCT FROM 'number' OR
         jsonb_typeof(stage_item->'exhausted') IS DISTINCT FROM 'boolean' OR
         jsonb_typeof(stage_item->'firstSourceId') NOT IN ('string','null') OR
         jsonb_typeof(stage_item->'lastSourceId') NOT IN ('string','null') OR
         (stage_item->>'entryCount')::integer IS DISTINCT FROM (SELECT count(*)::integer FROM billing_pilot_opening_entries WHERE header_id=target_header AND meter=snapshot_row.meter AND source_kind=stage_name) OR
         (stage_item->>'firstSourceId') IS DISTINCT FROM (SELECT source_id::text FROM billing_pilot_opening_entries WHERE header_id=target_header AND meter=snapshot_row.meter AND source_kind=stage_name ORDER BY source_id LIMIT 1) OR
         (stage_item->>'lastSourceId') IS DISTINCT FROM (SELECT source_id::text FROM billing_pilot_opening_entries WHERE header_id=target_header AND meter=snapshot_row.meter AND source_kind=stage_name ORDER BY source_id DESC LIMIT 1) THEN
        RAISE EXCEPTION 'opening stage manifest differs from persisted entries' USING ERRCODE='23514';
      END IF;
      IF stage_item->'exhausted' IS DISTINCT FROM 'true'::jsonb THEN
        all_stages_exhausted := false;
      END IF;
      stage_count := stage_count + 1;
    END LOOP;
    SELECT count(*)::integer,
      coalesce(sum(known_used_lower_bound),0),
      coalesce(sum(known_held_lower_bound),0)
    INTO actual_count,actual_used,actual_held
    FROM billing_pilot_opening_entries WHERE header_id=snapshot_row.header_id AND meter=snapshot_row.meter;
    IF actual_count>0 AND ((SELECT min(entry_ordinal) FROM billing_pilot_opening_entries WHERE header_id=snapshot_row.header_id AND meter=snapshot_row.meter)<>0 OR (SELECT max(entry_ordinal) FROM billing_pilot_opening_entries WHERE header_id=snapshot_row.header_id AND meter=snapshot_row.meter)<>actual_count-1) THEN
      RAISE EXCEPTION 'opening entry ordinals are not a continuous prefix' USING ERRCODE='23514';
    END IF;
    IF EXISTS (SELECT 1 FROM billing_pilot_opening_entries e WHERE e.header_id=snapshot_row.header_id AND e.meter=snapshot_row.meter AND e.backing_hash IS DISTINCT FROM public.billing_pilot_entry_backing_hash(e)) THEN
      RAISE EXCEPTION 'opening entry complete-field backing hash mismatch' USING ERRCODE='23514';
    END IF;
    IF actual_count<>snapshot_row.entry_count OR public.billing_pilot_entry_manifest_hash(snapshot_row.header_id,snapshot_row.meter)<>snapshot_row.entry_hash OR public.billing_pilot_source_summary_hash(snapshot_row.header_id,snapshot_row.meter)<>snapshot_row.source_summary_hash THEN
      RAISE EXCEPTION 'opening snapshot entry count or hash mismatch' USING ERRCODE='23514';
    END IF;
    IF snapshot_row.totals_state='verified' AND (NOT all_stages_exhausted OR EXISTS (SELECT 1 FROM billing_pilot_opening_entries e WHERE e.header_id=snapshot_row.header_id AND e.meter=snapshot_row.meter AND e.classification='unresolved') OR snapshot_row.used<>actual_used OR snapshot_row.held<>actual_held OR snapshot_row.known_used_lower_bound<>actual_used OR snapshot_row.known_held_lower_bound<>actual_held) THEN
      RAISE EXCEPTION 'verified opening snapshot totals do not match entries' USING ERRCODE='23514';
    END IF;
    IF snapshot_row.totals_state='unavailable' AND (snapshot_row.known_used_lower_bound<>actual_used OR snapshot_row.known_held_lower_bound<>actual_held) THEN
      RAISE EXCEPTION 'unavailable opening lower bounds differ from per-entry confirmed components' USING ERRCODE='23514';
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM billing_pilot_opening_entries e
      WHERE e.header_id=target_header AND e.classification IN ('used','held')
      AND EXISTS (SELECT 1 FROM billing_pilot_opening_entries e2 WHERE e2.header_id=e.header_id AND e2.meter=e.meter AND e2.entry_ordinal<>e.entry_ordinal AND e2.classification IN ('used','held') AND e2.resource_kind=e.resource_kind AND e2.resource_id=e.resource_id))>0 THEN
    RAISE EXCEPTION 'opening manifest contains duplicate counted logical resources' USING ERRCODE='23514';
  END IF;
  IF EXISTS (SELECT 1 FROM billing_pilot_opening_entries e JOIN billing_pilot_opening_entries e2
      ON e2.header_id=e.header_id AND e2.meter=e.meter AND e2.entry_ordinal>e.entry_ordinal
      AND e2.resource_kind=e.resource_kind AND e2.resource_id=e.resource_id
      WHERE e.header_id=target_header AND e.resource_id IS NOT NULL
      AND (e.known_used_lower_bound>0 OR e.known_held_lower_bound>0)
      AND (e2.known_used_lower_bound>0 OR e2.known_held_lower_bound>0)) THEN
    RAISE EXCEPTION 'opening manifest duplicates confirmed logical occupancy' USING ERRCODE='23514';
  END IF;
  IF public.billing_pilot_inventory_manifest_hash(target_header)<>(SELECT inventory_hash FROM billing_pilot_opening_headers WHERE id=target_header) THEN
    RAISE EXCEPTION 'opening inventory hash mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER billing_pilot_opening_snapshot_complete
AFTER INSERT ON billing_pilot_opening_meter_snapshots
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_check_opening_snapshot_completeness();
CREATE CONSTRAINT TRIGGER billing_pilot_opening_header_complete
AFTER INSERT ON billing_pilot_opening_headers
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_check_opening_snapshot_completeness();
CREATE CONSTRAINT TRIGGER billing_pilot_opening_entry_manifest_complete
AFTER INSERT ON billing_pilot_opening_entries
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_check_opening_snapshot_completeness();
CREATE TRIGGER billing_pilot_opening_meter_snapshots_immutable
BEFORE UPDATE OR DELETE ON billing_pilot_opening_meter_snapshots
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_reject_append_only_mutation();
CREATE TRIGGER billing_pilot_opening_meter_snapshots_no_truncate BEFORE TRUNCATE ON billing_pilot_opening_meter_snapshots
FOR EACH STATEMENT EXECUTE FUNCTION public.billing_pilot_reject_truncate();

CREATE FUNCTION public.billing_pilot_decode_intelligence_receipt_locator(locator text)
RETURNS TABLE(workspace_id uuid, actor_id uuid, operation text, key text)
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  encoded bytea;
  position integer := 6;
  length_start integer;
  length_text text;
  field_length integer;
  fields text[] := ARRAY[]::text[];
  field_index integer;
  byte_index integer;
  key_index integer;
  rebuilt text;
BEGIN
  IF locator IS NULL OR octet_length(locator)>244 THEN RETURN; END IF;
  encoded := convert_to(locator,'UTF8');
  IF octet_length(encoded)>244 OR substring(encoded from 1 for 5)<>convert_to('imr1;','UTF8') THEN RETURN; END IF;
  FOR byte_index IN 0..octet_length(encoded)-1 LOOP
    IF get_byte(encoded,byte_index)>127 THEN RETURN; END IF;
  END LOOP;
  FOR field_index IN 1..4 LOOP
    IF position>octet_length(encoded) OR get_byte(encoded,position-1)<>83 THEN RETURN; END IF;
    position := position+1;
    length_start := position;
    WHILE position<=octet_length(encoded) AND get_byte(encoded,position-1) BETWEEN 48 AND 57 LOOP
      position := position+1;
    END LOOP;
    IF position=length_start OR position-length_start>3 OR position>octet_length(encoded) OR get_byte(encoded,position-1)<>58 THEN RETURN; END IF;
    length_text := convert_from(substring(encoded from length_start for position-length_start),'UTF8');
    IF length_text !~ '^(0|[1-9][0-9]*)$' THEN RETURN; END IF;
    field_length := length_text::integer;
    position := position+1;
    IF field_length<1 OR position+field_length>octet_length(encoded) OR get_byte(encoded,position+field_length-1)<>59 THEN RETURN; END IF;
    fields := array_append(fields,convert_from(substring(encoded from position for field_length),'UTF8'));
    position := position+field_length+1;
  END LOOP;
  IF position<>octet_length(encoded)+1 OR cardinality(fields)<>4 OR
     fields[1] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' OR
     fields[2] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' OR
     fields[3] NOT IN ('competitor.create','competitor.archive') OR
     char_length(fields[4]) NOT BETWEEN 16 AND 128 THEN RETURN; END IF;
  FOR key_index IN 1..char_length(fields[4]) LOOP
    IF ascii(substr(fields[4],key_index,1)) NOT BETWEEN 33 AND 126 THEN RETURN; END IF;
  END LOOP;
  rebuilt := 'imr1;' || 'S'||octet_length(fields[1])::text||':'||fields[1]||';' ||
    'S'||octet_length(fields[2])::text||':'||fields[2]||';' ||
    'S'||octet_length(fields[3])::text||':'||fields[3]||';' ||
    'S'||octet_length(fields[4])::text||':'||fields[4]||';';
  IF rebuilt IS DISTINCT FROM locator THEN RETURN; END IF;
  workspace_id := fields[1]::uuid;
  actor_id := fields[2]::uuid;
  operation := fields[3];
  key := fields[4];
  RETURN NEXT;
END;
$$;

CREATE FUNCTION public.billing_pilot_validate_opening_entry()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  receipt_ref record;
  receipt_row intelligence_mutation_receipts%ROWTYPE;
  domain_row intelligence_competitors%ROWTYPE;
  header_row billing_pilot_opening_headers%ROWTYPE;
BEGIN
  IF jsonb_typeof(NEW.backing_provenance) IS DISTINCT FROM 'object' OR
     (SELECT count(*) FROM jsonb_object_keys(NEW.backing_provenance))<>21 OR
     NOT (NEW.backing_provenance ?& ARRAY['protocol','kind','reason','allocation_id','generation','reservation_id','reservation_operation_id','reservation_line_version','opening_header_id','opening_entry_ordinal','opening_audit_id','current_effect_id','effect_operation_id','effect_audit_id','request_binding_id','domain_receipt_id','domain_operation_id','domain_audit_id','resource_version','backing_state','backing_quantity']) OR
     NEW.backing_provenance->>'protocol' IS DISTINCT FROM 'mvp-opening-backing-v1' OR
     coalesce(NEW.backing_provenance->>'kind','') NOT IN ('precutover_inventory','opening_allocation','pilot_allocation','unavailable') OR
     EXISTS (SELECT 1 FROM jsonb_each(NEW.backing_provenance) j WHERE jsonb_typeof(j.value) NOT IN ('string','null')) THEN
    RAISE EXCEPTION 'opening entry backing provenance is not a closed validated object' USING ERRCODE='23514';
  END IF;
  IF NEW.backing_provenance->>'kind'='unavailable' THEN
    IF NEW.backing_provenance->>'reason' IS NULL OR
       NEW.backing_provenance->>'reason' NOT IN ('missing_source_binding','ambiguous_backing','missing_measurement','unconfirmed_deletion','legacy_quota_mismatch','inventory_limit_exceeded','reconciliation_required','missing_baseline') OR
       EXISTS (SELECT 1 FROM jsonb_each(NEW.backing_provenance) j WHERE j.key NOT IN ('protocol','kind','reason','domain_receipt_id') AND j.value <> 'null'::jsonb) OR
       NEW.classification IS DISTINCT FROM 'unresolved' OR NEW.quantity IS NOT NULL OR
       ((NEW.known_used_lower_bound>0 OR NEW.known_held_lower_bound>0) AND (
         NEW.resource_kind IS NULL OR NEW.resource_id IS NULL OR
         NEW.backing_provenance->>'reason' IS DISTINCT FROM 'reconciliation_required' OR
         NOT (
           (NEW.meter='intelligence.competitors' AND NEW.source_kind='intelligence_competitor' AND NEW.resource_kind='competitor') OR
           (NEW.meter='planning.campaigns' AND NEW.source_kind='planning_campaign' AND NEW.resource_kind='planning_campaign') OR
           (NEW.meter='advertising.campaigns' AND NEW.source_kind='advertising_campaign' AND NEW.resource_kind='advertising_campaign') OR
           (NEW.meter='publishing.connections' AND NEW.source_kind IN ('publishing_account','publishing_oauth_flow') AND NEW.resource_kind='publishing_connection') OR
           (NEW.meter='storage.bytes' AND NEW.source_kind IN ('creative_media','creative_media_effect','creative_job') AND NEW.resource_kind='creative_media')
         )
       )) OR
       NEW.backing_provenance->>'backing_state' IS NOT NULL OR NEW.backing_provenance->>'backing_quantity' IS NOT NULL OR
       (NEW.backing_provenance->>'domain_receipt_id' IS NOT NULL) THEN
      RAISE EXCEPTION 'unavailable opening backing contains unsupported claims' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.backing_provenance->>'kind'='precutover_inventory' THEN
    IF NEW.backing_provenance->>'reason' IS NOT NULL OR
       NEW.resource_id IS NULL OR
       NEW.backing_provenance->>'backing_state' IS DISTINCT FROM (CASE
         WHEN NEW.classification='unresolved' AND NEW.known_used_lower_bound>0 THEN 'used'
         WHEN NEW.classification='unresolved' AND NEW.known_held_lower_bound>0 THEN 'held'
         WHEN NEW.classification='unresolved' THEN NULL
         ELSE NEW.classification
       END) OR
       NEW.backing_provenance->>'backing_quantity' IS DISTINCT FROM (CASE
         WHEN NEW.classification='unresolved' AND NEW.known_used_lower_bound>0 THEN NEW.known_used_lower_bound::text
         WHEN NEW.classification='unresolved' AND NEW.known_held_lower_bound>0 THEN NEW.known_held_lower_bound::text
         WHEN NEW.classification='unresolved' THEN NULL
         ELSE NEW.quantity::text
       END) OR
       NEW.classification NOT IN ('used','held','released') OR
       EXISTS (SELECT 1 FROM jsonb_each(NEW.backing_provenance) j WHERE j.key NOT IN ('protocol','kind','reason','domain_receipt_id','resource_version','backing_state','backing_quantity') AND j.value <> 'null'::jsonb) OR
       (NEW.backing_provenance->>'domain_receipt_id' IS NOT NULL AND (NEW.meter<>'intelligence.competitors' OR NEW.source_kind<>'intelligence_competitor')) THEN
      RAISE EXCEPTION 'precutover inventory backing does not match its observed source row' USING ERRCODE='23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'pilot opening backing kind is not registered for source collection' USING ERRCODE='23514';
  END IF;
  IF NEW.backing_provenance->>'domain_receipt_id' IS NULL AND
     (NEW.backing_provenance->>'resource_version' IS NOT NULL OR NEW.backing_provenance->>'domain_operation_id' IS NOT NULL OR NEW.backing_provenance->>'domain_audit_id' IS NOT NULL) THEN
    RAISE EXCEPTION 'opening entry has source receipt fields without a strict locator' USING ERRCODE='23514';
  END IF;
  IF NEW.backing_provenance->>'domain_receipt_id' IS NOT NULL AND
     (NEW.backing_provenance->>'resource_version' IS NULL OR NEW.backing_provenance->>'domain_operation_id' IS NOT NULL OR NEW.backing_provenance->>'domain_audit_id' IS NOT NULL) THEN
    RAISE EXCEPTION 'opening entry receipt proof fields are incomplete or unsupported' USING ERRCODE='23514';
  END IF;
  IF NEW.classification='unresolved' AND (NEW.known_used_lower_bound>0 OR NEW.known_held_lower_bound>0) AND (
    NEW.resource_kind IS NULL OR NEW.resource_id IS NULL OR
    NEW.backing_provenance->>'kind' IS DISTINCT FROM 'unavailable' OR
    NEW.backing_provenance->>'reason' IS DISTINCT FROM 'reconciliation_required'
  ) THEN
    RAISE EXCEPTION 'unresolved lower bounds require unavailable backing and a scoped source resource' USING ERRCODE='23514';
  END IF;
  IF NEW.backing_provenance->>'domain_receipt_id' IS NOT NULL THEN
    SELECT * INTO receipt_ref
    FROM public.billing_pilot_decode_intelligence_receipt_locator(NEW.backing_provenance->>'domain_receipt_id');
    SELECT * INTO header_row FROM billing_pilot_opening_headers
    WHERE id=NEW.header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
    IF receipt_ref.workspace_id IS NULL OR receipt_ref.workspace_id IS DISTINCT FROM NEW.workspace_id OR
       receipt_ref.actor_id IS DISTINCT FROM header_row.issuer_actor_id OR
       receipt_ref.operation NOT IN ('competitor.create','competitor.archive') OR
       NEW.meter<>'intelligence.competitors' OR NEW.source_kind<>'intelligence_competitor' OR
       NEW.resource_kind<>'competitor' OR NEW.resource_id IS NULL OR NEW.source_id IS DISTINCT FROM NEW.resource_id OR
       NEW.backing_provenance->>'resource_version' IS NULL OR
       NEW.backing_provenance->>'resource_version' IS DISTINCT FROM NEW.source_version OR
       NEW.backing_provenance->>'resource_version' !~ '^[1-9][0-9]{0,15}$' THEN
      RAISE EXCEPTION 'opening Intelligence receipt locator is outside the exact source scope' USING ERRCODE='23514';
    END IF;
    SELECT * INTO receipt_row FROM intelligence_mutation_receipts
    WHERE workspace_id=receipt_ref.workspace_id AND actor_id=receipt_ref.actor_id AND
      operation=receipt_ref.operation AND key=receipt_ref.key;
    SELECT * INTO domain_row FROM intelligence_competitors
    WHERE workspace_id=NEW.workspace_id AND id=NEW.resource_id;
    IF receipt_row.workspace_id IS NULL OR receipt_row.state IS DISTINCT FROM 'committed' OR
       receipt_row.input_digest IS NULL OR receipt_row.expires_at<=now() OR domain_row.id IS NULL OR
       domain_row.version::text IS DISTINCT FROM NEW.source_version OR
       receipt_row.result->>'id' IS DISTINCT FROM NEW.resource_id::text OR
       receipt_row.result->>'version' IS DISTINCT FROM NEW.source_version OR
       (receipt_ref.operation='competitor.create' AND (NEW.classification<>'used' OR domain_row.archived_at IS NOT NULL OR receipt_row.result->>'outcome' IS DISTINCT FROM 'created')) OR
       (receipt_ref.operation='competitor.archive' AND (NEW.classification<>'released' OR domain_row.archived_at IS NULL OR receipt_row.result->>'outcome' IS DISTINCT FROM 'archived')) THEN
      RAISE EXCEPTION 'opening Intelligence receipt locator does not resolve to its exact current resource and operation' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.resource_kind IS NOT NULL AND NEW.resource_id IS NOT NULL AND
     (NEW.known_used_lower_bound>0 OR NEW.known_held_lower_bound>0) AND
     EXISTS (SELECT 1 FROM billing_pilot_opening_entries e
       WHERE e.header_id=NEW.header_id AND e.workspace_id=NEW.workspace_id AND e.grant_id=NEW.grant_id AND e.meter=NEW.meter
         AND e.resource_kind=NEW.resource_kind AND e.resource_id=NEW.resource_id
         AND (e.known_used_lower_bound>0 OR e.known_held_lower_bound>0)) THEN
    RAISE EXCEPTION 'opening manifest duplicates confirmed logical occupancy' USING ERRCODE='23514';
  END IF;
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
  prior_generation_state varchar(16);
BEGIN
  PERFORM id FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot allocation workspace is missing' USING ERRCODE='23514'; END IF;
  PERFORM id FROM billing_pilot_grants WHERE id=NEW.grant_id AND workspace_id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot allocation grant is missing' USING ERRCODE='23514'; END IF;
  SELECT * INTO allocation_row FROM billing_pilot_resource_allocations
  WHERE id=NEW.allocation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot allocation generation has no allocation' USING ERRCODE='23514'; END IF;
  IF NEW.generation=1 AND NEW.row_version=1 AND NEW.current_effect_id IS NULL THEN
    IF allocation_row.current_generation<>1 OR allocation_row.row_version<>1 THEN
      RAISE EXCEPTION 'initial allocation generation is not current' USING ERRCODE='23514';
    END IF;
    IF NEW.backing='opening_capacity' THEN
      SELECT * INTO entry_row FROM billing_pilot_opening_entries WHERE header_id=NEW.opening_header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter AND entry_ordinal=NEW.opening_entry_ordinal;
      SELECT * INTO header_row FROM billing_pilot_opening_headers WHERE id=NEW.opening_header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
      IF NOT FOUND OR entry_row.classification NOT IN ('used','held','released') OR entry_row.resource_id<>allocation_row.resource_id OR entry_row.resource_kind<>allocation_row.resource_kind OR NEW.quantity<>entry_row.quantity OR NEW.state<>entry_row.classification OR NEW.birth_operation_id<>header_row.id THEN
        RAISE EXCEPTION 'opening allocation generation does not match counted opening entry' USING ERRCODE='23514';
      END IF;
    ELSE
      SELECT * INTO reservation_row FROM billing_pilot_reservations WHERE id=NEW.reservation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
      SELECT * INTO line_row FROM billing_pilot_reservation_lines WHERE reservation_id=NEW.reservation_id AND workspace_id=NEW.workspace_id AND meter=NEW.meter;
      IF NOT FOUND OR reservation_row.producer<>allocation_row.producer OR reservation_row.operation_id<>NEW.birth_operation_id OR line_row.requested<>NEW.quantity OR line_row.held<>NEW.quantity OR NEW.state<>'held' OR reservation_row.job_or_resource_id<>allocation_row.resource_id::text THEN
        RAISE EXCEPTION 'pilot reservation allocation birth proof mismatch' USING ERRCODE='23514';
      END IF;
    END IF;
  ELSE
    SELECT state INTO prior_generation_state FROM billing_pilot_allocation_generations
    WHERE allocation_id=NEW.allocation_id AND generation=NEW.generation-1
      AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter;
    IF NEW.generation<2 OR NEW.row_version<>1 OR NEW.current_effect_id IS NOT NULL OR allocation_row.current_generation<>NEW.generation OR allocation_row.row_version<>NEW.generation OR prior_generation_state IS DISTINCT FROM 'released' OR NEW.backing<>'pilot_reservation' THEN
      RAISE EXCEPTION 'successor allocation generation lacks its released predecessor and reservation backing' USING ERRCODE='23514';
    END IF;
    SELECT * INTO reservation_row FROM billing_pilot_reservations WHERE id=NEW.reservation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
    SELECT * INTO line_row FROM billing_pilot_reservation_lines WHERE reservation_id=NEW.reservation_id AND workspace_id=NEW.workspace_id AND meter=NEW.meter;
    IF NOT FOUND OR reservation_row.producer<>allocation_row.producer OR reservation_row.operation_id<>NEW.birth_operation_id OR line_row.requested<>NEW.quantity OR line_row.held<>NEW.quantity OR NEW.state<>'held' OR reservation_row.job_or_resource_id<>allocation_row.resource_id::text THEN
      RAISE EXCEPTION 'successor allocation generation has no exact held reservation line' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER billing_pilot_allocation_generations_birth_guard BEFORE INSERT ON billing_pilot_allocation_generations
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_validate_generation_birth();

CREATE TABLE billing_pilot_storage_effects (
  id uuid PRIMARY KEY,
  allocation_id uuid NOT NULL,
  generation bigint NOT NULL,
  workspace_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  meter varchar(80) NOT NULL DEFAULT 'storage.bytes',
  producer varchar(24) NOT NULL DEFAULT 'creative',
  media_id uuid NOT NULL REFERENCES creative_media(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  kind varchar(16) NOT NULL,
  before_state varchar(16),
  after_state varchar(16) NOT NULL,
  units bigint NOT NULL,
  binding_hash varchar(64) NOT NULL,
  object_version text,
  checksum_sha256 varchar(64),
  predecessor_id uuid REFERENCES billing_pilot_storage_effects(id) ON DELETE RESTRICT,
  previous_version bigint NOT NULL,
  source_effect_id uuid REFERENCES creative_media_effects(id) ON DELETE RESTRICT,
  audit_id uuid NOT NULL UNIQUE REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_pilot_storage_effects_scope_unique UNIQUE(id,allocation_id,generation,workspace_id,grant_id,meter),
  CONSTRAINT billing_pilot_storage_effects_kind_unique UNIQUE(allocation_id,generation,kind),
  CONSTRAINT billing_pilot_storage_effects_generation_fk FOREIGN KEY(allocation_id,generation,workspace_id,grant_id,meter) REFERENCES billing_pilot_allocation_generations(allocation_id,generation,workspace_id,grant_id,meter) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_storage_effects_meter_check CHECK(meter='storage.bytes' AND producer='creative'),
  CONSTRAINT billing_pilot_storage_effects_units_check CHECK(units BETWEEN 1 AND 9000000000000000 AND previous_version>=0 AND binding_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT billing_pilot_storage_effects_capture_check CHECK((kind='capture' AND object_version IS NOT NULL AND checksum_sha256 IS NOT NULL AND checksum_sha256 ~ '^[0-9a-f]{64}$') OR (kind<>'capture' AND object_version IS NULL AND checksum_sha256 IS NULL)),
  CONSTRAINT billing_pilot_storage_effects_state_check CHECK(
    (kind='hold' AND before_state IS NULL AND after_state='held' AND predecessor_id IS NULL AND source_effect_id IS NULL) OR
    (kind='capture' AND before_state IS NOT NULL AND before_state='held' AND after_state='used' AND predecessor_id IS NOT NULL AND source_effect_id IS NULL) OR
    (kind='release_held' AND before_state IS NOT NULL AND before_state='held' AND after_state='released' AND predecessor_id IS NOT NULL AND source_effect_id IS NOT NULL) OR
    (kind='release_used' AND before_state IS NOT NULL AND before_state='used' AND after_state='released' AND predecessor_id IS NOT NULL AND source_effect_id IS NOT NULL)
  )
);
ALTER TABLE billing_pilot_allocation_generations ADD CONSTRAINT billing_pilot_allocation_generations_storage_effect_fk
  FOREIGN KEY(current_storage_effect_id,allocation_id,generation,workspace_id,grant_id,meter)
  REFERENCES billing_pilot_storage_effects(id,allocation_id,generation,workspace_id,grant_id,meter) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

CREATE FUNCTION public.billing_pilot_guard_allocation_generation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  effect_row billing_pilot_capacity_effects%ROWTYPE;
  storage_row billing_pilot_storage_effects%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'pilot allocation generations are permanent' USING ERRCODE='55000'; END IF;
  IF OLD.meter='storage.bytes' THEN
    IF (to_jsonb(NEW)-ARRAY['state','row_version','current_storage_effect_id']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','row_version','current_storage_effect_id']) OR NEW.row_version<>OLD.row_version+1 OR NEW.current_storage_effect_id IS NULL THEN
      RAISE EXCEPTION 'pilot storage generation provenance is immutable' USING ERRCODE='55000';
    END IF;
    SELECT * INTO storage_row FROM billing_pilot_storage_effects WHERE id=NEW.current_storage_effect_id AND allocation_id=NEW.allocation_id AND generation=NEW.generation AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter;
    IF NOT FOUND OR storage_row.previous_version<>OLD.row_version OR storage_row.predecessor_id IS DISTINCT FROM OLD.current_storage_effect_id OR storage_row.after_state<>NEW.state OR storage_row.units<>NEW.quantity OR NOT ((storage_row.kind='hold' AND OLD.state='held' AND NEW.state='held' AND OLD.current_storage_effect_id IS NULL) OR (storage_row.before_state=OLD.state AND ((OLD.state='held' AND NEW.state IN ('used','released')) OR (OLD.state='used' AND NEW.state='released')))) THEN
      RAISE EXCEPTION 'pilot storage generation transition lacks exact byte effect' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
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
  PERFORM id FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot resource allocation workspace is missing' USING ERRCODE='23514'; END IF;
  PERFORM id FROM billing_pilot_grants WHERE id=NEW.grant_id AND workspace_id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot resource allocation grant is missing' USING ERRCODE='23514'; END IF;
  SELECT state INTO old_generation_state FROM billing_pilot_allocation_generations WHERE allocation_id=OLD.id AND generation=OLD.current_generation FOR UPDATE;
  IF old_generation_state IS DISTINCT FROM 'released' THEN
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
  prior_effect billing_pilot_capacity_effects%ROWTYPE;
  prior_binding billing_pilot_capacity_request_bindings%ROWTYPE;
  prior_audit identity_audit_events%ROWTYPE;
  audit_row identity_audit_events%ROWTYPE;
  domain_row intelligence_competitors%ROWTYPE;
  receipt_row intelligence_mutation_receipts%ROWTYPE;
  workspace_owner uuid;
  expected_action text;
  expected_target text;
  proof jsonb;
  proof_hash text;
BEGIN
  SELECT owner_user_id INTO workspace_owner FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND OR workspace_owner IS DISTINCT FROM NEW.actor_id THEN
    RAISE EXCEPTION 'pilot capacity effect actor is not the locked workspace owner' USING ERRCODE='23514';
  END IF;
  PERFORM id FROM billing_pilot_grants WHERE id=NEW.grant_id AND workspace_id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot capacity effect grant is missing' USING ERRCODE='23514'; END IF;
  SELECT * INTO allocation_row FROM billing_pilot_resource_allocations WHERE id=NEW.allocation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter FOR UPDATE;
  SELECT * INTO generation_row FROM billing_pilot_allocation_generations WHERE allocation_id=NEW.allocation_id AND generation=NEW.generation AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter FOR UPDATE;
  IF allocation_row.id IS NULL OR generation_row.allocation_id IS NULL OR allocation_row.producer IS DISTINCT FROM NEW.producer OR generation_row.state IS DISTINCT FROM NEW.before_state THEN
    RAISE EXCEPTION 'pilot effect does not match current allocation generation' USING ERRCODE='23514';
  END IF;
  IF right(NEW.domain_operation, length('.'||NEW.effect)) IS DISTINCT FROM '.'||NEW.effect THEN
    RAISE EXCEPTION 'pilot effect does not match domain operation' USING ERRCODE='23514';
  END IF;
  IF NEW.effect IN ('create','restore') THEN
    IF generation_row.current_effect_id IS NOT NULL OR generation_row.state IS DISTINCT FROM 'held' OR NEW.before_state IS DISTINCT FROM 'held' OR NEW.after_state IS DISTINCT FROM 'used' THEN
      RAISE EXCEPTION 'pilot create or restore lacks a new held generation' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.effect='archive' THEN
    IF generation_row.current_effect_id IS NULL THEN
      IF generation_row.backing IS DISTINCT FROM 'opening_capacity' OR generation_row.state IS DISTINCT FROM 'used' OR NEW.previous_resource_version IS NULL OR NEW.current_resource_version<>NEW.previous_resource_version+1 THEN
        RAISE EXCEPTION 'pilot archive effect lacks a bound predecessor version' USING ERRCODE='23514';
      END IF;
    ELSE
      SELECT * INTO prior_effect FROM billing_pilot_capacity_effects
      WHERE id=generation_row.current_effect_id AND allocation_id=NEW.allocation_id AND generation=NEW.generation AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter;
      IF NEW.producer='intelligence' AND NEW.meter='intelligence.competitors' AND NEW.domain_operation='intelligence.competitor.archive' THEN
        IF prior_effect.id IS NULL OR prior_effect.effect IS DISTINCT FROM 'create' OR prior_effect.domain_operation IS DISTINCT FROM 'intelligence.competitor.create' OR prior_effect.after_state IS DISTINCT FROM 'used' OR prior_effect.before_state IS DISTINCT FROM 'held' OR prior_effect.previous_resource_version IS NOT NULL OR prior_effect.current_resource_version<>1 OR prior_effect.units<>1 OR NEW.previous_resource_version IS NULL OR prior_effect.current_resource_version>NEW.previous_resource_version THEN
          RAISE EXCEPTION 'pilot competitor archive does not extend its immutable used create lineage' USING ERRCODE='23514';
        END IF;
        SELECT * INTO prior_binding FROM billing_pilot_capacity_request_bindings
        WHERE effect_id=prior_effect.id AND allocation_id=NEW.allocation_id AND generation=NEW.generation
          AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND actor_id=prior_effect.actor_id
          AND domain_operation='intelligence.competitor.create' AND request_key=prior_effect.request_key
          AND request_digest=prior_effect.request_digest AND resource_id=allocation_row.resource_id
          AND operation_id=prior_effect.operation_id AND audit_id=prior_effect.audit_id AND state='committed';
        SELECT * INTO prior_audit FROM identity_audit_events WHERE id=prior_effect.audit_id;
        IF prior_binding.id IS NULL OR prior_audit.id IS NULL OR prior_audit.workspace_id IS DISTINCT FROM NEW.workspace_id OR prior_audit.actor_user_id IS DISTINCT FROM prior_effect.actor_id OR prior_audit.actor_kind IS DISTINCT FROM 'user' OR prior_audit.action IS DISTINCT FROM 'intelligence.competitor.created' OR prior_audit.target_type IS DISTINCT FROM 'competitor' OR prior_audit.target_id IS DISTINCT FROM allocation_row.resource_id::text OR prior_audit.metadata IS DISTINCT FROM jsonb_build_object('outcome','created') THEN
          RAISE EXCEPTION 'pilot competitor archive create predecessor lacks its permanent request and audit lineage' USING ERRCODE='23514';
        END IF;
      ELSIF prior_effect.id IS NULL OR prior_effect.after_state IS DISTINCT FROM 'used' OR prior_effect.current_resource_version IS DISTINCT FROM NEW.previous_resource_version THEN
        RAISE EXCEPTION 'pilot archive effect does not extend the current used effect' USING ERRCODE='23514';
      END IF;
    END IF;
    IF NEW.before_state IS DISTINCT FROM 'used' OR NEW.after_state IS DISTINCT FROM 'released' THEN
      RAISE EXCEPTION 'pilot archive effect does not extend the current used effect' USING ERRCODE='23514';
    END IF;
  END IF;
  expected_target := CASE allocation_row.resource_kind WHEN 'competitor' THEN 'competitor' WHEN 'planning_campaign' THEN 'campaign' WHEN 'advertising_campaign' THEN 'advertising_campaign' ELSE 'resource' END;
  SELECT * INTO audit_row FROM identity_audit_events WHERE id=NEW.audit_id;
  expected_action := CASE NEW.domain_operation
    WHEN 'intelligence.competitor.create' THEN 'intelligence.competitor.created'
    WHEN 'intelligence.competitor.archive' THEN 'intelligence.competitor.archived'
    WHEN 'intelligence.competitor.restore' THEN 'intelligence.competitor.restored'
    WHEN 'planning.campaign.create' THEN 'campaign.created'
    WHEN 'planning.campaign.archive' THEN 'campaign.archived'
    WHEN 'planning.campaign.restore' THEN 'campaign.restored'
    WHEN 'advertising.campaign.create' THEN 'advertising_campaign.created'
    WHEN 'advertising.campaign.archive' THEN 'advertising_campaign.archived'
    WHEN 'advertising.campaign.restore' THEN 'advertising_campaign.restored'
    ELSE NULL END;
  IF audit_row.id IS NULL OR audit_row.workspace_id IS DISTINCT FROM NEW.workspace_id OR audit_row.actor_user_id IS DISTINCT FROM NEW.actor_id OR audit_row.action IS DISTINCT FROM expected_action OR audit_row.target_type IS DISTINCT FROM expected_target OR audit_row.target_id IS DISTINCT FROM allocation_row.resource_id::text THEN
    RAISE EXCEPTION 'pilot capacity effect audit does not identify its exact domain transition' USING ERRCODE='23514';
  END IF;
  IF NEW.producer IS DISTINCT FROM 'intelligence' OR NEW.meter IS DISTINCT FROM 'intelligence.competitors' OR NEW.domain_operation='intelligence.competitor.restore' THEN
    RAISE EXCEPTION 'pilot owner effect has no registered current-owner verifier' USING ERRCODE='23514';
  END IF;
  SELECT * INTO domain_row FROM intelligence_competitors WHERE workspace_id=NEW.workspace_id AND id=allocation_row.resource_id FOR UPDATE;
  SELECT * INTO receipt_row FROM intelligence_mutation_receipts
  WHERE workspace_id=NEW.workspace_id AND actor_id=NEW.actor_id
    AND operation=replace(NEW.domain_operation,'intelligence.','') AND key=NEW.request_key
  FOR UPDATE;
  IF domain_row.id IS NULL OR domain_row.version IS DISTINCT FROM NEW.current_resource_version OR receipt_row.state IS DISTINCT FROM 'committed' OR receipt_row.input_digest IS DISTINCT FROM NEW.request_digest OR receipt_row.result->>'id' IS DISTINCT FROM domain_row.id::text OR (receipt_row.result->>'version')::integer IS DISTINCT FROM NEW.current_resource_version OR receipt_row.expires_at<=now() THEN
    RAISE EXCEPTION 'pilot owner effect lacks current Intelligence resource and receipt proof' USING ERRCODE='23514';
  END IF;
  IF NEW.effect='create' AND (NEW.previous_resource_version IS NOT NULL OR NEW.current_resource_version<>1 OR domain_row.archived_at IS NOT NULL OR receipt_row.result->>'outcome' IS DISTINCT FROM 'created') THEN
    RAISE EXCEPTION 'pilot competitor create proof does not match its new active resource' USING ERRCODE='23514';
  ELSIF NEW.effect='archive' AND (NEW.previous_resource_version IS NULL OR NEW.current_resource_version<>NEW.previous_resource_version+1 OR domain_row.archived_at IS NULL OR receipt_row.result->>'outcome' IS DISTINCT FROM 'archived') THEN
    RAISE EXCEPTION 'pilot competitor archive proof does not match its archived resource' USING ERRCODE='23514';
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
  receipt_row intelligence_mutation_receipts%ROWTYPE;
  workspace_owner uuid;
  receipt_operation text;
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT * INTO audit_row FROM identity_audit_events WHERE id=NEW.audit_id;
    SELECT owner_user_id INTO workspace_owner FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
    IF workspace_owner IS DISTINCT FROM NEW.actor_id OR audit_row.id IS NULL OR audit_row.workspace_id IS DISTINCT FROM NEW.workspace_id OR audit_row.actor_user_id IS DISTINCT FROM NEW.actor_id THEN
      RAISE EXCEPTION 'capacity request binding requires its current workspace owner and tenant audit' USING ERRCODE='23514';
    END IF;
    IF NEW.state='committed' THEN
      SELECT * INTO effect_row FROM billing_pilot_capacity_effects WHERE id=NEW.effect_id AND allocation_id=NEW.allocation_id AND generation=NEW.generation AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
      SELECT * INTO allocation_row FROM billing_pilot_resource_allocations WHERE id=NEW.allocation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
      IF effect_row.id IS NULL OR allocation_row.id IS NULL OR effect_row.actor_id IS DISTINCT FROM NEW.actor_id OR effect_row.domain_operation IS DISTINCT FROM NEW.domain_operation OR effect_row.request_key IS DISTINCT FROM NEW.request_key OR effect_row.request_digest IS DISTINCT FROM NEW.request_digest OR effect_row.operation_id IS DISTINCT FROM NEW.operation_id OR effect_row.audit_id IS DISTINCT FROM NEW.audit_id OR allocation_row.resource_id IS DISTINCT FROM NEW.resource_id OR audit_row.id IS NULL OR audit_row.action IS DISTINCT FROM (CASE NEW.domain_operation WHEN 'intelligence.competitor.create' THEN 'intelligence.competitor.created' WHEN 'intelligence.competitor.archive' THEN 'intelligence.competitor.archived' WHEN 'intelligence.competitor.restore' THEN 'intelligence.competitor.restored' WHEN 'planning.campaign.create' THEN 'campaign.created' WHEN 'planning.campaign.archive' THEN 'campaign.archived' WHEN 'planning.campaign.restore' THEN 'campaign.restored' WHEN 'advertising.campaign.create' THEN 'advertising_campaign.created' WHEN 'advertising.campaign.archive' THEN 'advertising_campaign.archived' WHEN 'advertising.campaign.restore' THEN 'advertising_campaign.restored' ELSE NULL END) OR audit_row.target_type IS DISTINCT FROM (CASE allocation_row.resource_kind WHEN 'competitor' THEN 'competitor' WHEN 'planning_campaign' THEN 'campaign' WHEN 'advertising_campaign' THEN 'advertising_campaign' ELSE 'resource' END) OR audit_row.target_id IS DISTINCT FROM NEW.resource_id::text THEN
        RAISE EXCEPTION 'capacity request binding does not match its immutable effect' USING ERRCODE='23514';
      END IF;
    ELSE
      receipt_operation := replace(NEW.domain_operation,'intelligence.','');
      IF NEW.domain_operation NOT IN ('intelligence.competitor.create','intelligence.competitor.archive','intelligence.competitor.restore') THEN
        RAISE EXCEPTION 'blocked request has no registered scrubbed domain receipt reader' USING ERRCODE='23514';
      END IF;
      SELECT * INTO receipt_row FROM intelligence_mutation_receipts
      WHERE workspace_id=NEW.workspace_id AND actor_id=NEW.actor_id AND operation=receipt_operation AND key=NEW.request_key;
      IF receipt_row.workspace_id IS NULL OR receipt_row.state IS DISTINCT FROM 'scrubbed' OR receipt_row.input_digest IS NOT NULL OR receipt_row.result IS NOT NULL OR audit_row.action IS DISTINCT FROM 'billing.pilot.request_blocked' OR audit_row.target_type IS DISTINCT FROM 'pilot_request' OR audit_row.target_id IS DISTINCT FROM NEW.id::text OR audit_row.metadata->>'reason' IS DISTINCT FROM 'scrubbed' THEN
        RAISE EXCEPTION 'scrubbed request tombstone lacks its exact blocked audit' USING ERRCODE='23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'pilot capacity request bindings are permanent' USING ERRCODE='55000'; END IF;
  SELECT * INTO audit_row FROM identity_audit_events WHERE id=NEW.scrub_audit_id;
  SELECT owner_user_id INTO workspace_owner FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  IF OLD.state<>'committed' OR NEW.state<>'scrubbed' OR NEW.scrubbed_at IS NULL OR NEW.id IS DISTINCT FROM OLD.id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.actor_id IS DISTINCT FROM OLD.actor_id OR NEW.domain_operation IS DISTINCT FROM OLD.domain_operation OR NEW.request_key IS DISTINCT FROM OLD.request_key OR NEW.request_digest IS DISTINCT FROM OLD.request_digest OR NEW.grant_id IS DISTINCT FROM OLD.grant_id OR NEW.allocation_id IS DISTINCT FROM OLD.allocation_id OR NEW.generation IS DISTINCT FROM OLD.generation OR NEW.resource_id IS DISTINCT FROM OLD.resource_id OR NEW.operation_id IS DISTINCT FROM OLD.operation_id OR NEW.effect_id IS DISTINCT FROM OLD.effect_id OR NEW.audit_id IS DISTINCT FROM OLD.audit_id OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.scrub_audit_id IS NULL OR workspace_owner IS DISTINCT FROM NEW.actor_id OR NEW.domain_operation NOT IN ('intelligence.competitor.create','intelligence.competitor.archive','intelligence.competitor.restore') OR audit_row.id IS NULL OR audit_row.workspace_id IS DISTINCT FROM NEW.workspace_id OR audit_row.actor_user_id IS DISTINCT FROM NEW.actor_id OR audit_row.action IS DISTINCT FROM 'billing.pilot.request_scrubbed' OR audit_row.target_type IS DISTINCT FROM 'pilot_request' OR audit_row.target_id IS DISTINCT FROM NEW.id::text OR audit_row.metadata->>'reason' IS DISTINCT FROM 'domain_receipt_scrubbed' THEN
    RAISE EXCEPTION 'pilot request binding permits only its exact scrub transition' USING ERRCODE='55000';
  END IF;
  receipt_operation := replace(NEW.domain_operation,'intelligence.','');
  SELECT * INTO receipt_row FROM intelligence_mutation_receipts
  WHERE workspace_id=NEW.workspace_id AND actor_id=NEW.actor_id AND operation=receipt_operation AND key=NEW.request_key;
  IF receipt_row.workspace_id IS NULL OR receipt_row.state IS DISTINCT FROM 'scrubbed' OR receipt_row.input_digest IS NOT NULL OR receipt_row.result IS NOT NULL THEN
    RAISE EXCEPTION 'pilot request scrub has no matching scrubbed Intelligence receipt' USING ERRCODE='23514';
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

CREATE FUNCTION public.billing_pilot_validate_storage_effect()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  media_row creative_media%ROWTYPE;
  source_row creative_media_effects%ROWTYPE;
  allocation_row billing_pilot_resource_allocations%ROWTYPE;
  generation_row billing_pilot_allocation_generations%ROWTYPE;
  predecessor_row billing_pilot_storage_effects%ROWTYPE;
  reservation_row billing_pilot_reservations%ROWTYPE;
  grant_row billing_pilot_grants%ROWTYPE;
  audit_row identity_audit_events%ROWTYPE;
BEGIN
  PERFORM id FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  SELECT * INTO grant_row FROM billing_pilot_grants WHERE id=NEW.grant_id AND workspace_id=NEW.workspace_id FOR UPDATE;
  PERFORM meter FROM billing_pilot_usage WHERE grant_id=NEW.grant_id ORDER BY meter FOR UPDATE;
  SELECT * INTO media_row FROM creative_media WHERE id=NEW.media_id AND workspace_id=NEW.workspace_id FOR UPDATE;
  SELECT * INTO allocation_row FROM billing_pilot_resource_allocations WHERE id=NEW.allocation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter='storage.bytes' AND producer='creative' AND resource_kind='creative_media' AND resource_id=NEW.media_id FOR UPDATE;
  SELECT * INTO generation_row FROM billing_pilot_allocation_generations WHERE allocation_id=NEW.allocation_id AND generation=NEW.generation AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter='storage.bytes' FOR UPDATE;
  SELECT * INTO reservation_row FROM billing_pilot_reservations WHERE id=generation_row.reservation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
  IF grant_row.id IS NULL OR media_row.id IS NULL OR allocation_row.id IS NULL OR generation_row.allocation_id IS NULL OR media_row.created_by IS DISTINCT FROM NEW.actor_id OR media_row.object_key IS DISTINCT FROM 'creative/private/'||NEW.workspace_id::text||'/uploads/'||NEW.media_id::text OR media_row.context='generated_output' OR media_row.declared_bytes IS DISTINCT FROM NEW.units OR generation_row.quantity IS DISTINCT FROM NEW.units OR reservation_row.producer IS DISTINCT FROM 'creative' OR reservation_row.job_or_resource_id IS DISTINCT FROM NEW.media_id::text OR reservation_row.idempotency_key IS DISTINCT FROM 'creative:upload:'||NEW.media_id::text OR NEW.binding_hash IS DISTINCT FROM encode(digest(concat_ws(E'\n',media_row.workspace_id::text,media_row.id::text,media_row.created_by::text,media_row.declared_bytes::text,media_row.object_key),'sha256'),'hex') OR reservation_row.intent_hash IS DISTINCT FROM NEW.binding_hash OR reservation_row.intent_json->>'actorId' IS DISTINCT FROM NEW.actor_id::text THEN
    RAISE EXCEPTION 'pilot storage effect lacks exact Creative intent and reservation' USING ERRCODE='23514';
  END IF;
  SELECT * INTO audit_row FROM identity_audit_events WHERE id=NEW.audit_id;
  IF audit_row.id IS NULL OR audit_row.workspace_id IS DISTINCT FROM NEW.workspace_id OR audit_row.action IS DISTINCT FROM 'billing.pilot.storage_transition' OR audit_row.target_type IS DISTINCT FROM 'creative_media' OR audit_row.target_id IS DISTINCT FROM NEW.media_id::text OR audit_row.metadata->>'transition' IS DISTINCT FROM NEW.kind OR (NEW.kind IN ('hold','capture') AND (audit_row.actor_user_id IS DISTINCT FROM NEW.actor_id OR audit_row.actor_kind IS DISTINCT FROM 'user')) OR (NEW.kind IN ('release_held','release_used') AND (audit_row.actor_user_id IS NOT NULL OR audit_row.actor_kind IS DISTINCT FROM 'system')) THEN
    RAISE EXCEPTION 'pilot storage effect lacks exact tenant transition audit' USING ERRCODE='23514';
  END IF;
  IF NEW.kind='hold' THEN
    IF generation_row.state<>'held' OR generation_row.current_storage_effect_id IS NOT NULL OR NEW.previous_version<>generation_row.row_version OR media_row.quota_ledger_family IS NOT NULL OR media_row.reservation_id IS NOT NULL OR media_row.status<>'staging' OR media_row.quota_state NOT IN ('reserve_pending','reserved') OR media_row.upload_state NOT IN ('initializing','multipart_creating','multipart_uploading') THEN
      RAISE EXCEPTION 'pilot storage hold requires unselected persisted intent' USING ERRCODE='23514';
    END IF;
  ELSE
    SELECT * INTO predecessor_row FROM billing_pilot_storage_effects WHERE id=NEW.predecessor_id AND allocation_id=NEW.allocation_id AND generation=NEW.generation;
    IF predecessor_row.id IS NULL OR generation_row.current_storage_effect_id IS DISTINCT FROM NEW.predecessor_id OR generation_row.row_version<>NEW.previous_version OR predecessor_row.after_state<>NEW.before_state OR generation_row.state<>NEW.before_state OR predecessor_row.binding_hash<>NEW.binding_hash OR media_row.quota_ledger_family IS DISTINCT FROM 'pilot' OR media_row.reservation_id IS DISTINCT FROM generation_row.reservation_id::text THEN
      RAISE EXCEPTION 'pilot storage effect does not extend its exact predecessor' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.kind IN ('hold','capture') THEN
    IF grant_row.state<>'active' OR NOT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=NEW.workspace_id AND user_id=NEW.actor_id) THEN
      RAISE EXCEPTION 'pilot storage admission and capture require active grant and current creator' USING ERRCODE='23514';
    END IF;
    IF NEW.kind='capture' AND (NEW.object_version IS DISTINCT FROM media_row.storage_version OR NEW.checksum_sha256 IS DISTINCT FROM media_row.checksum_sha256 OR media_row.byte_size IS DISTINCT FROM NEW.units OR media_row.storage_version IS NULL OR media_row.mime IS NULL OR media_row.checksum_sha256 IS NULL OR media_row.upload_state NOT IN ('quota_commit_pending','complete') OR NOT ((media_row.status='validating' AND media_row.quota_state='commit_pending' AND media_row.upload_state='quota_commit_pending') OR (media_row.status='ready' AND media_row.quota_state='committed' AND media_row.upload_state='complete'))) THEN
      RAISE EXCEPTION 'pilot storage capture lacks exact measured bytes' USING ERRCODE='23514';
    END IF;
  ELSE
    SELECT * INTO source_row FROM creative_media_effects WHERE id=NEW.source_effect_id AND workspace_id=NEW.workspace_id AND media_id=NEW.media_id FOR UPDATE;
    IF source_row.id IS NULL OR source_row.effect_kind<>'delete' OR source_row.outcome<>'deleted' OR source_row.actor_id IS DISTINCT FROM NEW.actor_id OR source_row.reservation_key IS DISTINCT FROM reservation_row.idempotency_key OR source_row.object_key IS DISTINCT FROM media_row.object_key OR source_row.object_version IS DISTINCT FROM media_row.storage_version OR source_row.multipart_upload_id IS DISTINCT FROM media_row.multipart_upload_id OR source_row.command_binding_sha256 IS DISTINCT FROM encode(digest(format('{"action":"delete","workspaceId":%s,"uploadId":%s,"actorId":%s,"reservationKey":%s,"objectKey":%s,"objectVersion":%s,"multipartUploadId":%s}',to_json(NEW.workspace_id::text)::text,to_json(NEW.media_id::text)::text,to_json(NEW.actor_id::text)::text,to_json(reservation_row.idempotency_key)::text,to_json(media_row.object_key)::text,coalesce(to_json(media_row.storage_version)::text,'null'),coalesce(to_json(media_row.multipart_upload_id)::text,'null')),'sha256'),'hex') OR source_row.provider_request_id IS NULL OR length(source_row.provider_request_id)=0 OR source_row.recovery_lease_token IS NULL OR source_row.recovery_lease_until IS NULL OR media_row.recovery_lease_until IS NULL OR source_row.recovery_fence<1 OR (NEW.kind='release_used' AND (predecessor_row.kind<>'capture' OR predecessor_row.object_version IS DISTINCT FROM source_row.object_version OR predecessor_row.checksum_sha256 IS DISTINCT FROM media_row.checksum_sha256)) OR source_row.recovery_lease_token IS DISTINCT FROM media_row.recovery_lease_token OR source_row.recovery_fence IS DISTINCT FROM media_row.recovery_fence OR source_row.recovery_lease_until IS DISTINCT FROM media_row.recovery_lease_until OR source_row.recovery_lease_until<=clock_timestamp() OR media_row.recovery_lease_until<=clock_timestamp() OR media_row.status<>'rejected' OR media_row.upload_state<>'cleanup_pending' THEN
      RAISE EXCEPTION 'pilot storage release lacks current exact durable deletion receipt' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER billing_pilot_storage_effects_insert_guard BEFORE INSERT ON billing_pilot_storage_effects FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_validate_storage_effect();
CREATE TRIGGER billing_pilot_storage_effects_immutable BEFORE UPDATE OR DELETE ON billing_pilot_storage_effects FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_reject_append_only_mutation();
CREATE TRIGGER billing_pilot_storage_effects_no_truncate BEFORE TRUNCATE ON billing_pilot_storage_effects FOR EACH STATEMENT EXECUTE FUNCTION public.billing_pilot_reject_truncate();
CREATE FUNCTION public.billing_pilot_storage_effect_complete()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE generation_row billing_pilot_allocation_generations%ROWTYPE;
BEGIN
  SELECT * INTO generation_row FROM billing_pilot_allocation_generations WHERE allocation_id=NEW.allocation_id AND generation=NEW.generation;
  IF generation_row.current_storage_effect_id IS NULL OR NOT EXISTS(SELECT 1 FROM billing_pilot_storage_effects e WHERE e.id=generation_row.current_storage_effect_id AND e.allocation_id=NEW.allocation_id AND e.generation=NEW.generation AND e.after_state=generation_row.state AND e.units=generation_row.quantity) THEN
    RAISE EXCEPTION 'pilot storage effect must be represented by current generation' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER billing_pilot_storage_effects_complete AFTER INSERT ON billing_pilot_storage_effects DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_storage_effect_complete();

CREATE FUNCTION public.billing_pilot_storage_generation_complete()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  generation_row billing_pilot_allocation_generations%ROWTYPE;
  line_row billing_pilot_reservation_lines%ROWTYPE;
  media_row creative_media%ROWTYPE;
  media_uuid uuid;
  used_total bigint;
  held_total bigint;
BEGIN
  IF NEW.meter<>'storage.bytes' THEN RETURN NULL; END IF;
  SELECT * INTO generation_row FROM billing_pilot_allocation_generations WHERE allocation_id=NEW.allocation_id AND generation=NEW.generation;
  IF generation_row.backing='opening_capacity' THEN RETURN NULL; END IF;
  SELECT resource_id INTO media_uuid FROM billing_pilot_resource_allocations WHERE id=NEW.allocation_id;
  SELECT * INTO media_row FROM creative_media WHERE id=media_uuid AND workspace_id=NEW.workspace_id;
  SELECT * INTO line_row FROM billing_pilot_reservation_lines WHERE reservation_id=generation_row.reservation_id AND meter='storage.bytes';
  IF generation_row.current_storage_effect_id IS NULL OR media_row.quota_ledger_family IS DISTINCT FROM 'pilot' OR media_row.reservation_id IS DISTINCT FROM generation_row.reservation_id::text OR
     (generation_row.state='held' AND line_row.held IS DISTINCT FROM generation_row.quantity) OR
     (generation_row.state='used' AND line_row.committed IS DISTINCT FROM generation_row.quantity) OR
     (generation_row.state='released' AND line_row.held IS DISTINCT FROM 0) THEN
    RAISE EXCEPTION 'pilot storage generation lacks atomic family attachment and conserved reservation line' USING ERRCODE='23514';
  END IF;
  SELECT coalesce(sum(g.quantity) FILTER(WHERE g.state='used'),0),coalesce(sum(g.quantity) FILTER(WHERE g.state='held'),0) INTO used_total,held_total
    FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation
    WHERE a.grant_id=NEW.grant_id AND a.workspace_id=NEW.workspace_id AND a.meter='storage.bytes';
  SELECT used_total+coalesce(sum(actual_bytes) FILTER(WHERE state='used'),0),
         held_total+coalesce(sum(requested_bytes) FILTER(WHERE state='held'),0)
    INTO used_total,held_total FROM billing_pilot_generated_output_allocations
   WHERE grant_id=NEW.grant_id AND workspace_id=NEW.workspace_id;
  IF NOT EXISTS(SELECT 1 FROM billing_pilot_usage WHERE grant_id=NEW.grant_id AND workspace_id=NEW.workspace_id AND meter='storage.bytes' AND totals_state='verified' AND used=used_total AND held=held_total) THEN
    RAISE EXCEPTION 'pilot storage usage must conserve current generations' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER billing_pilot_storage_generation_complete AFTER INSERT OR UPDATE ON billing_pilot_allocation_generations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_storage_generation_complete();

-- Job allocation tables must precede functions that declare their %ROWTYPE.
CREATE TABLE billing_pilot_generated_output_allocations (
  id uuid PRIMARY KEY,
  reservation_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  job_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  input_hash varchar(64) NOT NULL,
  operation varchar(24) NOT NULL,
  requested_bytes bigint NOT NULL,
  actual_bytes bigint,
  state varchar(16) NOT NULL,
  binding_hash varchar(64) NOT NULL,
  current_effect_id uuid,
  version bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_pilot_generated_output_allocations_actor_fk FOREIGN KEY(actor_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_generated_output_allocations_reservation_uq UNIQUE(reservation_id),
  CONSTRAINT billing_pilot_generated_output_allocations_job_fk
    FOREIGN KEY(workspace_id,job_id) REFERENCES creative_jobs(workspace_id,id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_generated_output_allocations_grant_fk
    FOREIGN KEY(grant_id,workspace_id) REFERENCES billing_pilot_grants(id,workspace_id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_generated_output_allocations_reservation_fk
    FOREIGN KEY(reservation_id,workspace_id,grant_id) REFERENCES billing_pilot_reservations(id,workspace_id,grant_id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_generated_output_allocations_hold_only_check CHECK (state='held' AND actual_bytes IS NULL),
  CONSTRAINT billing_pilot_generated_output_allocations_bounds_check CHECK (
    input_hash ~ '^[0-9a-f]{64}$' AND binding_hash ~ '^[0-9a-f]{64}$' AND
    ((operation IN ('image','persona_base') AND requested_bytes=10485760) OR
     (operation='video' AND requested_bytes=52428800)) AND
    (actual_bytes IS NULL OR actual_bytes BETWEEN 1 AND requested_bytes) AND
    state IN ('held','used','released') AND version BETWEEN 0 AND 9000000000000000
  ),
  CONSTRAINT billing_pilot_generated_output_allocations_job_uq UNIQUE(workspace_id,grant_id,job_id),
  CONSTRAINT billing_pilot_generated_output_allocations_scope_uq UNIQUE(id,reservation_id,workspace_id,grant_id,job_id)
);

CREATE TABLE billing_pilot_generated_output_effects (
  id uuid PRIMARY KEY,
  allocation_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  job_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  input_hash varchar(64) NOT NULL,
  operation varchar(24) NOT NULL,
  kind varchar(16) NOT NULL,
  before_state varchar(16),
  after_state varchar(16) NOT NULL,
  requested_bytes bigint NOT NULL,
  actual_bytes bigint,
  binding_hash varchar(64) NOT NULL,
  object_key text,
  object_version text,
  checksum_sha256 varchar(64),
  output_effect_id uuid,
  no_output_effect_id uuid,
  deletion_effect_id uuid,
  provider_request_id text,
  evidence_revision varchar(128) NOT NULL,
  job_fence bigint NOT NULL,
  previous_effect_id uuid,
  previous_version bigint NOT NULL,
  audit_id uuid NOT NULL,
  result_hash varchar(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_pilot_generated_output_effects_allocation_fk
    FOREIGN KEY(allocation_id,reservation_id,workspace_id,grant_id,job_id)
    REFERENCES billing_pilot_generated_output_allocations(id,reservation_id,workspace_id,grant_id,job_id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_generated_output_effects_kind_uq UNIQUE(allocation_id,kind),
  CONSTRAINT billing_pilot_generated_output_effects_allocation_id_uq UNIQUE(allocation_id,id),
  CONSTRAINT billing_pilot_generated_output_effects_audit_uq UNIQUE(audit_id),
  CONSTRAINT billing_pilot_generated_output_effects_actor_fk FOREIGN KEY(actor_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_generated_output_effects_audit_fk FOREIGN KEY(audit_id) REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_generated_output_effects_predecessor_fk FOREIGN KEY(previous_effect_id) REFERENCES billing_pilot_generated_output_effects(id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_generated_output_effects_hold_only_check CHECK (kind='hold'),
  CONSTRAINT billing_pilot_generated_output_effects_transition_check CHECK (
    kind='hold' AND before_state IS NULL AND after_state='held' AND actual_bytes IS NULL AND
    object_key IS NULL AND object_version IS NULL AND checksum_sha256 IS NULL AND output_effect_id IS NULL AND
    no_output_effect_id IS NULL AND deletion_effect_id IS NULL AND provider_request_id IS NULL AND
    previous_effect_id IS NULL AND previous_version=0
  ),
  CONSTRAINT billing_pilot_generated_output_effects_job_fence_check CHECK (
    kind='hold' AND job_fence=0 AND previous_version BETWEEN 0 AND 9000000000000000
  ),
  CONSTRAINT billing_pilot_generated_output_effects_binding_check CHECK (
    input_hash ~ '^[0-9a-f]{64}$' AND binding_hash ~ '^[0-9a-f]{64}$' AND result_hash ~ '^[0-9a-f]{64}$' AND
    ((operation IN ('image','persona_base') AND requested_bytes=10485760) OR (operation='video' AND requested_bytes=52428800)) AND
    ((operation IN ('image','persona_base') AND (object_key IS NULL OR object_key<>'') AND (checksum_sha256 IS NULL OR checksum_sha256 ~ '^[0-9a-f]{64}$')) OR operation='video')
  )
);

ALTER TABLE billing_pilot_generated_output_allocations
  ADD CONSTRAINT billing_pilot_generated_output_current_effect_fk
  FOREIGN KEY(id,current_effect_id)
  REFERENCES billing_pilot_generated_output_effects(allocation_id,id)
  ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;


CREATE FUNCTION public.billing_pilot_storage_line_complete()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  generation_row billing_pilot_allocation_generations%ROWTYPE;
  generated_row billing_pilot_generated_output_allocations%ROWTYPE;
  generated_effect billing_pilot_generated_output_effects%ROWTYPE;
  effect_row billing_pilot_storage_effects%ROWTYPE;
  line_row billing_pilot_reservation_lines%ROWTYPE;
  line_effect billing_pilot_storage_effects%ROWTYPE;
BEGIN
  IF NEW.meter<>'storage.bytes' THEN RETURN NULL; END IF;
  SELECT * INTO line_row FROM billing_pilot_reservation_lines WHERE reservation_id=NEW.reservation_id AND meter='storage.bytes';
  SELECT * INTO generated_row FROM billing_pilot_generated_output_allocations WHERE reservation_id=NEW.reservation_id AND workspace_id=NEW.workspace_id;
  IF generated_row.id IS NOT NULL THEN
    SELECT * INTO generated_effect FROM billing_pilot_generated_output_effects WHERE id=generated_row.current_effect_id;
    IF generated_effect.id IS NULL OR generated_effect.after_state<>generated_row.state OR generated_effect.requested_bytes<>generated_row.requested_bytes OR
       ((generated_row.state='held' AND line_row.resource_id IS NOT NULL) OR (generated_row.state<>'held' AND line_row.resource_id IS DISTINCT FROM generated_row.job_id::text)) OR line_row.approved_growth<>0 OR
       (generated_row.state='held' AND (line_row.held<>generated_row.requested_bytes OR line_row.committed<>0 OR line_row.released<>0)) OR
       (generated_row.state='used' AND (line_row.held<>0 OR line_row.committed<>generated_row.actual_bytes OR line_row.released<>generated_row.requested_bytes-generated_row.actual_bytes)) OR
       (generated_row.state='released' AND (line_row.held<>0 OR line_row.committed<>0 OR line_row.released<>generated_row.requested_bytes)) THEN
      RAISE EXCEPTION 'generated-output storage line lacks its exact persisted job effect' USING ERRCODE='23514';
    END IF;
    RETURN NULL;
  END IF;
  SELECT * INTO generation_row FROM billing_pilot_allocation_generations WHERE reservation_id=NEW.reservation_id AND workspace_id=NEW.workspace_id AND meter='storage.bytes';
  SELECT * INTO effect_row FROM billing_pilot_storage_effects WHERE id=generation_row.current_storage_effect_id;
  IF effect_row.kind='release_used' THEN
    SELECT * INTO line_effect FROM billing_pilot_storage_effects WHERE id=effect_row.predecessor_id;
  ELSE line_effect:=effect_row; END IF;
  IF generation_row.state<>'held' AND (line_row.producer_version<>1 OR line_row.evidence_revision IS DISTINCT FROM line_effect.id::text OR line_row.evidence_id IS DISTINCT FROM line_effect.id::text OR line_row.result_hash IS DISTINCT FROM line_effect.binding_hash OR line_row.resource_id IS DISTINCT FROM effect_row.media_id::text) THEN
    RAISE EXCEPTION 'pilot storage settled line requires its exact immutable byte effect' USING ERRCODE='23514';
  END IF;
  IF generation_row.allocation_id IS NULL OR effect_row.id IS NULL OR line_row.requested IS DISTINCT FROM generation_row.quantity OR line_row.approved_growth<>0 OR
    (generation_row.state='held' AND (line_row.held<>line_row.requested OR line_row.committed<>0 OR line_row.released<>0)) OR
    (generation_row.state='used' AND (line_row.held<>0 OR line_row.committed<>line_row.requested OR line_row.released<>0)) OR
    (effect_row.kind='release_held' AND (line_row.held<>0 OR line_row.committed<>0 OR line_row.released<>line_row.requested)) OR
    (effect_row.kind='release_used' AND (line_row.held<>0 OR line_row.committed<>line_row.requested OR line_row.released<>0)) THEN
    RAISE EXCEPTION 'pilot storage line does not conserve its exact byte effect history' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER billing_pilot_storage_line_complete AFTER INSERT OR UPDATE ON billing_pilot_reservation_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_storage_line_complete();
CREATE FUNCTION public.billing_pilot_storage_line_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.meter<>'storage.bytes' THEN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END IF;
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'pilot storage reservation lines are permanent' USING ERRCODE='55000'; END IF;
  IF (to_jsonb(NEW)-ARRAY['held','committed','released','version','producer_version','evidence_revision','result_hash','resource_id','evidence_id']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['held','committed','released','version','producer_version','evidence_revision','result_hash','resource_id','evidence_id']) OR NEW.version<>OLD.version+1 THEN
    RAISE EXCEPTION 'pilot storage reservation line binding is immutable' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER billing_pilot_storage_line_guard BEFORE UPDATE OR DELETE ON billing_pilot_reservation_lines FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_storage_line_guard();
-- Draft extension to the fixed Pilot storage.bytes ledger.
-- Root must integrate this with a reviewed canonical migration before use.

CREATE FUNCTION public.billing_pilot_generated_output_reject_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Pilot generated-output effects are append-only' USING ERRCODE='55000';
END;
$$;
CREATE TRIGGER billing_pilot_generated_output_effects_immutable
  BEFORE UPDATE OR DELETE ON billing_pilot_generated_output_effects
  FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_generated_output_reject_mutation();
CREATE TRIGGER billing_pilot_generated_output_effects_no_truncate
  BEFORE TRUNCATE ON billing_pilot_generated_output_effects
  FOR EACH STATEMENT EXECUTE FUNCTION public.billing_pilot_reject_truncate();

CREATE FUNCTION public.billing_pilot_generated_output_validate_transition()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  allocation_row billing_pilot_generated_output_allocations%ROWTYPE;
  audit_row identity_audit_events%ROWTYPE;
BEGIN
  SELECT * INTO allocation_row FROM billing_pilot_generated_output_allocations
   WHERE id=NEW.allocation_id FOR UPDATE;
  SELECT * INTO audit_row FROM identity_audit_events WHERE id=NEW.audit_id;
  IF allocation_row.id IS NULL OR allocation_row.reservation_id<>NEW.reservation_id OR
     allocation_row.workspace_id<>NEW.workspace_id OR allocation_row.grant_id<>NEW.grant_id OR
     allocation_row.job_id<>NEW.job_id OR allocation_row.actor_id<>NEW.actor_id OR
     allocation_row.input_hash<>NEW.input_hash OR allocation_row.operation<>NEW.operation OR
     allocation_row.requested_bytes<>NEW.requested_bytes OR allocation_row.binding_hash<>NEW.binding_hash OR
     audit_row.workspace_id<>NEW.workspace_id OR audit_row.target_type<>'job' OR audit_row.target_id<>NEW.job_id::text OR
     audit_row.id IS NULL OR audit_row.action IS DISTINCT FROM 'billing.pilot.generated_output_transition' OR audit_row.metadata->>'transition' IS DISTINCT FROM NEW.kind OR
     (NEW.kind='hold' AND (audit_row.actor_user_id IS DISTINCT FROM NEW.actor_id OR audit_row.actor_kind IS DISTINCT FROM 'user')) OR
     (NEW.kind<>'hold' AND (audit_row.actor_user_id IS NOT NULL OR audit_row.actor_kind IS DISTINCT FROM 'system')) THEN
    RAISE EXCEPTION 'generated-output effect is not bound to persisted Pilot job evidence' USING ERRCODE='23514';
  END IF;
  IF NEW.kind='hold' THEN
    IF allocation_row.state<>'held' OR allocation_row.current_effect_id IS NOT NULL OR NEW.previous_version<>0 THEN
      RAISE EXCEPTION 'generated-output hold effect has invalid predecessor' USING ERRCODE='23514';
    END IF;
  ELSIF allocation_row.current_effect_id IS DISTINCT FROM NEW.previous_effect_id OR allocation_row.version<>NEW.previous_version OR allocation_row.state<>NEW.before_state THEN
    RAISE EXCEPTION 'generated-output effect does not extend current allocation state' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER billing_pilot_generated_output_effects_insert_guard
  BEFORE INSERT ON billing_pilot_generated_output_effects
  FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_generated_output_validate_transition();

CREATE FUNCTION public.billing_pilot_generated_output_guard_allocation()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE effect_row billing_pilot_generated_output_effects%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' OR
     (to_jsonb(NEW)-ARRAY['state','actual_bytes','current_effect_id','version']) IS DISTINCT FROM
     (to_jsonb(OLD)-ARRAY['state','actual_bytes','current_effect_id','version']) OR
     NEW.version<>OLD.version+1 OR NEW.current_effect_id IS NULL THEN
    RAISE EXCEPTION 'generated-output allocation identity is immutable' USING ERRCODE='55000';
  END IF;
  SELECT * INTO effect_row FROM billing_pilot_generated_output_effects
   WHERE id=NEW.current_effect_id AND allocation_id=NEW.id;
  IF NOT FOUND OR effect_row.previous_version<>OLD.version OR
     effect_row.previous_effect_id IS DISTINCT FROM OLD.current_effect_id OR
     (OLD.current_effect_id IS NULL AND (effect_row.kind<>'hold' OR effect_row.before_state IS NOT NULL OR OLD.version<>0 OR NEW.state<>'held')) OR
     (OLD.current_effect_id IS NOT NULL AND effect_row.before_state IS DISTINCT FROM OLD.state) OR effect_row.after_state<>NEW.state OR
     (NEW.state='used' AND effect_row.actual_bytes IS DISTINCT FROM NEW.actual_bytes) OR
     (OLD.state='used' AND NEW.state='released' AND effect_row.actual_bytes IS DISTINCT FROM OLD.actual_bytes) OR
     (OLD.state='held' AND NEW.state='released' AND effect_row.actual_bytes>NEW.requested_bytes) THEN
    RAISE EXCEPTION 'generated-output allocation transition lacks its exact effect' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER billing_pilot_generated_output_allocations_guard
  BEFORE UPDATE OR DELETE ON billing_pilot_generated_output_allocations
  FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_generated_output_guard_allocation();
CREATE TRIGGER billing_pilot_generated_output_allocations_no_truncate
  BEFORE TRUNCATE ON billing_pilot_generated_output_allocations
  FOR EACH STATEMENT EXECUTE FUNCTION public.billing_pilot_reject_truncate();

CREATE FUNCTION public.billing_pilot_generated_output_projection_complete()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allocation_row billing_pilot_generated_output_allocations%ROWTYPE;
  line_row billing_pilot_reservation_lines%ROWTYPE;
  reservation_row billing_pilot_reservations%ROWTYPE;
  job_row creative_jobs%ROWTYPE;
  effect_row billing_pilot_generated_output_effects%ROWTYPE;
  used_total bigint; held_total bigint; committed_bytes bigint; released_bytes bigint;
BEGIN
  SELECT * INTO allocation_row FROM billing_pilot_generated_output_allocations WHERE id=NEW.id;
  SELECT * INTO reservation_row FROM billing_pilot_reservations WHERE id=allocation_row.reservation_id AND workspace_id=allocation_row.workspace_id AND grant_id=allocation_row.grant_id;
  SELECT * INTO job_row FROM creative_jobs WHERE workspace_id=allocation_row.workspace_id AND id=allocation_row.job_id;
  SELECT * INTO line_row FROM billing_pilot_reservation_lines
   WHERE reservation_id=allocation_row.reservation_id AND workspace_id=allocation_row.workspace_id AND meter='storage.bytes';
  SELECT * INTO effect_row FROM billing_pilot_generated_output_effects WHERE id=allocation_row.current_effect_id AND allocation_id=allocation_row.id;
  IF reservation_row.id IS NULL OR reservation_row.producer IS DISTINCT FROM 'creative' OR reservation_row.job_or_resource_id IS DISTINCT FROM allocation_row.job_id::text OR reservation_row.idempotency_key IS DISTINCT FROM 'creative:pilot-output:'||allocation_row.job_id::text OR
     reservation_row.intent_hash IS DISTINCT FROM allocation_row.binding_hash OR reservation_row.intent_json->>'actorId' IS DISTINCT FROM allocation_row.actor_id::text OR reservation_row.intent_json->>'inputHash' IS DISTINCT FROM allocation_row.input_hash OR reservation_row.intent_json->>'operation' IS DISTINCT FROM allocation_row.operation OR reservation_row.intent_json->>'outputCount' IS DISTINCT FROM '1' OR reservation_row.intent_json->>'requestedBytes' IS DISTINCT FROM allocation_row.requested_bytes::text OR
     job_row.id IS NULL OR job_row.actor_id<>allocation_row.actor_id OR job_row.input_hash<>allocation_row.input_hash OR job_row.operation<>allocation_row.operation OR job_row.output_quota_reservation_id IS DISTINCT FROM allocation_row.reservation_id::text OR job_row.output_quota_key IS DISTINCT FROM 'creative:pilot-output:'||allocation_row.job_id::text OR job_row.output_quota_bytes IS DISTINCT FROM allocation_row.requested_bytes OR job_row.output_quota_state IS DISTINCT FROM 'reserved' OR
     effect_row.id IS NULL OR effect_row.after_state<>allocation_row.state OR effect_row.requested_bytes<>allocation_row.requested_bytes OR effect_row.binding_hash<>allocation_row.binding_hash OR
     line_row.reservation_id IS NULL OR line_row.requested<>allocation_row.requested_bytes OR
     line_row.approved_growth<>0 OR ((allocation_row.state='held' AND line_row.resource_id IS NOT NULL) OR (allocation_row.state<>'held' AND line_row.resource_id IS DISTINCT FROM allocation_row.job_id::text)) OR
     (allocation_row.state='held' AND (line_row.held<>allocation_row.requested_bytes OR line_row.committed<>0 OR line_row.released<>0)) OR
     (allocation_row.state='used' AND (line_row.held<>0 OR line_row.committed<>allocation_row.actual_bytes OR line_row.released<>allocation_row.requested_bytes-allocation_row.actual_bytes)) OR
     (allocation_row.state='released' AND (line_row.held<>0 OR line_row.committed<>0 OR line_row.released<>allocation_row.requested_bytes)) THEN
    RAISE EXCEPTION 'generated-output allocation does not conserve its reservation line' USING ERRCODE='23514';
  END IF;
  SELECT coalesce(sum(g.quantity) FILTER(WHERE g.state='used'),0),coalesce(sum(g.quantity) FILTER(WHERE g.state='held'),0)
    INTO used_total,held_total FROM billing_pilot_resource_allocations a
    JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation
   WHERE a.workspace_id=allocation_row.workspace_id AND a.grant_id=allocation_row.grant_id AND a.meter='storage.bytes';
  SELECT coalesce(sum(actual_bytes) FILTER(WHERE state='used'),0),coalesce(sum(requested_bytes) FILTER(WHERE state='held'),0)
    INTO committed_bytes,released_bytes FROM billing_pilot_generated_output_allocations
   WHERE workspace_id=allocation_row.workspace_id AND grant_id=allocation_row.grant_id;
  used_total:=used_total+committed_bytes; held_total:=held_total+released_bytes;
  IF NOT EXISTS(SELECT 1 FROM billing_pilot_usage WHERE workspace_id=allocation_row.workspace_id AND grant_id=allocation_row.grant_id AND meter='storage.bytes' AND totals_state='verified' AND used=used_total AND held=held_total) THEN
    RAISE EXCEPTION 'generated-output capacity differs from shared Pilot storage.bytes usage' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER billing_pilot_generated_output_projection_complete
  AFTER INSERT OR UPDATE ON billing_pilot_generated_output_allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public.billing_pilot_generated_output_projection_complete();

CREATE FUNCTION public.billing_pilot_generated_output_job_projection_complete()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE job_row creative_jobs%ROWTYPE;
  allocation_row billing_pilot_generated_output_allocations%ROWTYPE;
BEGIN
  SELECT * INTO job_row FROM creative_jobs WHERE workspace_id=NEW.workspace_id AND id=NEW.id;
  SELECT * INTO allocation_row FROM billing_pilot_generated_output_allocations
   WHERE workspace_id=NEW.workspace_id AND job_id=NEW.id;
  IF allocation_row.id IS NULL THEN
    IF job_row.output_quota_state IS DISTINCT FROM 'none' OR
       job_row.output_quota_reservation_id IS NOT NULL OR
       job_row.output_quota_key IS NOT NULL OR job_row.output_quota_bytes IS NOT NULL THEN
      RAISE EXCEPTION 'Creative job has generated-output quota binding without Pilot allocation' USING ERRCODE='23514';
    END IF;
  ELSIF allocation_row.state IS DISTINCT FROM 'held' OR
        job_row.output_quota_state IS DISTINCT FROM 'reserved' OR
        job_row.output_quota_reservation_id IS DISTINCT FROM allocation_row.reservation_id::text OR
        job_row.output_quota_key IS DISTINCT FROM 'creative:pilot-output:'||job_row.id::text OR
        job_row.output_quota_bytes IS DISTINCT FROM allocation_row.requested_bytes THEN
    RAISE EXCEPTION 'Creative job projection does not match its held generated-output allocation' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER billing_pilot_generated_output_job_projection_complete
  AFTER INSERT OR UPDATE ON creative_jobs
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public.billing_pilot_generated_output_job_projection_complete();
-- Additive terminal settlement for the generated-output extension.
-- This fixture is not the canonical migration. Root integrates the reviewed SQL
-- into the newly allocated migration after the immutable 0019 hold migration.

ALTER TABLE billing_pilot_generated_output_effects
  ADD COLUMN terminal_receipt_id uuid,
  ADD COLUMN terminal_receipt_hash varchar(64),
  ADD COLUMN job_claim_token uuid;

ALTER TABLE billing_pilot_generated_output_effects
  DROP CONSTRAINT billing_pilot_generated_output_effects_hold_only_check,
  DROP CONSTRAINT billing_pilot_generated_output_effects_transition_check,
  DROP CONSTRAINT billing_pilot_generated_output_effects_job_fence_check,
  DROP CONSTRAINT billing_pilot_generated_output_effects_binding_check;

ALTER TABLE billing_pilot_generated_output_effects
  ADD CONSTRAINT billing_pilot_generated_output_effects_transition_check CHECK (
    (kind='hold' AND before_state IS NULL AND after_state='held' AND actual_bytes IS NULL AND
      object_key IS NULL AND object_version IS NULL AND checksum_sha256 IS NULL AND
      output_effect_id IS NULL AND no_output_effect_id IS NULL AND deletion_effect_id IS NULL AND
      provider_request_id IS NULL AND previous_effect_id IS NULL AND previous_version=0 AND
      terminal_receipt_id IS NULL AND terminal_receipt_hash IS NULL AND job_claim_token IS NULL) OR
    (kind='capture' AND before_state='held' AND after_state='used' AND actual_bytes BETWEEN 1 AND requested_bytes AND
      object_key IS NOT NULL AND object_key<>'' AND object_version IS NOT NULL AND object_version<>'' AND
      checksum_sha256 ~ '^[0-9a-f]{64}$' AND output_effect_id IS NOT NULL AND
      no_output_effect_id IS NULL AND provider_request_id IS NOT NULL AND previous_version>=1 AND
      terminal_receipt_id IS NOT NULL AND terminal_receipt_hash ~ '^[0-9a-f]{64}$' AND job_claim_token IS NOT NULL) OR
    (kind='release_held' AND before_state='held' AND after_state='released' AND actual_bytes IS NULL AND
      no_output_effect_id IS NOT NULL AND output_effect_id IS NULL AND previous_version>=1 AND
      terminal_receipt_id IS NOT NULL AND terminal_receipt_hash ~ '^[0-9a-f]{64}$' AND job_claim_token IS NOT NULL) OR
    (kind='release_used' AND before_state='used' AND after_state='released' AND actual_bytes BETWEEN 1 AND requested_bytes AND
      object_key IS NOT NULL AND object_key<>'' AND object_version IS NOT NULL AND object_version<>'' AND
      checksum_sha256 ~ '^[0-9a-f]{64}$' AND deletion_effect_id IS NOT NULL AND
      output_effect_id IS NOT NULL AND no_output_effect_id IS NULL AND previous_version>=2 AND
      terminal_receipt_id IS NOT NULL AND terminal_receipt_hash ~ '^[0-9a-f]{64}$' AND job_claim_token IS NOT NULL)
  ),
  ADD CONSTRAINT billing_pilot_generated_output_effects_job_fence_check CHECK (
    (kind='hold' AND job_fence=0 AND previous_version=0) OR
    (kind<>'hold' AND job_fence BETWEEN 1 AND 9000000000000000 AND previous_version>=1)
  ),
  ADD CONSTRAINT billing_pilot_generated_output_effects_binding_check CHECK (
    input_hash ~ '^[0-9a-f]{64}$' AND binding_hash ~ '^[0-9a-f]{64}$' AND result_hash ~ '^[0-9a-f]{64}$' AND
    ((operation IN ('image','persona_base') AND requested_bytes=10485760) OR
     (operation='video' AND requested_bytes=52428800)) AND
    (checksum_sha256 IS NULL OR checksum_sha256 ~ '^[0-9a-f]{64}$') AND
    kind IN ('hold','capture','release_held','release_used')
  );

ALTER TABLE billing_pilot_generated_output_effects
  DROP CONSTRAINT billing_pilot_generated_output_effects_kind_uq;
ALTER TABLE billing_pilot_generated_output_effects
  ADD CONSTRAINT billing_pilot_generated_output_effects_kind_uq
  UNIQUE(allocation_id,kind);

ALTER TABLE billing_pilot_generated_output_effects
  ADD CONSTRAINT billing_pilot_generated_output_terminal_receipt_fk
  FOREIGN KEY(workspace_id,job_id,terminal_receipt_id)
  REFERENCES creative_generation_receipts(workspace_id,job_id,id) ON DELETE RESTRICT;
ALTER TABLE billing_pilot_generated_output_effects
  ADD CONSTRAINT billing_pilot_generated_output_source_receipt_fk
  FOREIGN KEY(workspace_id,job_id,output_effect_id)
  REFERENCES creative_generation_receipts(workspace_id,job_id,id) ON DELETE RESTRICT,
  ADD CONSTRAINT billing_pilot_generated_output_no_output_receipt_fk
  FOREIGN KEY(workspace_id,job_id,no_output_effect_id)
  REFERENCES creative_generation_receipts(workspace_id,job_id,id) ON DELETE RESTRICT,
  ADD CONSTRAINT billing_pilot_generated_output_delete_receipt_fk
  FOREIGN KEY(workspace_id,job_id,deletion_effect_id)
  REFERENCES creative_generation_receipts(workspace_id,job_id,id) ON DELETE RESTRICT;

CREATE FUNCTION public.billing_pilot_generated_output_terminal_receipt_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE receipt_row creative_generation_receipts%ROWTYPE;
  job_row creative_jobs%ROWTYPE;
  source_row creative_generation_receipts%ROWTYPE;
  dispatch_row creative_generation_receipts%ROWTYPE;
  provider_row creative_generation_receipts%ROWTYPE;
  rejection_row creative_generation_receipts%ROWTYPE;
  output_row creative_generation_receipts%ROWTYPE;
  put_intent_row creative_generation_receipts%ROWTYPE;
  delete_row creative_generation_receipts%ROWTYPE;
  source_item record;
  source_count integer;
  unique_source_count integer;
  previous_source_sequence bigint := 0;
  confirmed_count integer;
  deleted_count integer;
  expected_bytes bigint;
  expected_kind text;
  expected_outcome text;
BEGIN
  IF NEW.kind='hold' THEN
    IF NEW.terminal_receipt_id IS NOT NULL OR NEW.terminal_receipt_hash IS NOT NULL THEN
      RAISE EXCEPTION 'generated-output hold cannot reference terminal evidence' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO receipt_row FROM creative_generation_receipts
   WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id AND id=NEW.terminal_receipt_id;
  SELECT * INTO job_row FROM creative_jobs WHERE workspace_id=NEW.workspace_id AND id=NEW.job_id FOR UPDATE;
  expected_kind := CASE NEW.kind
    WHEN 'capture' THEN 'captured_output'
    WHEN 'release_used' THEN 'deleted_output'
    ELSE NULL
  END;
  expected_outcome := CASE NEW.kind
    WHEN 'capture' THEN 'captured' WHEN 'release_used' THEN 'storage_deleted' ELSE 'released' END;
  IF receipt_row.id IS NULL OR receipt_row.receipt_type IS DISTINCT FROM 'terminal_proof' OR
     receipt_row.receipt_hash IS DISTINCT FROM NEW.terminal_receipt_hash OR
     receipt_row.claim_fence<1 OR receipt_row.claim_fence>NEW.job_fence OR
     job_row.id IS NULL OR job_row.claim_fence IS DISTINCT FROM NEW.job_fence OR
     job_row.lease_token IS NULL OR NEW.job_claim_token IS DISTINCT FROM job_row.lease_token OR job_row.lease_until IS NULL OR
     (job_row.lease_until>clock_timestamp()) IS NOT TRUE OR
     receipt_row.payload->>'billingOperationId' IS DISTINCT FROM job_row.reservation_id OR
     receipt_row.payload->>'workspaceId' IS DISTINCT FROM NEW.workspace_id::text OR
     receipt_row.payload->>'jobId' IS DISTINCT FROM NEW.job_id::text OR
     receipt_row.payload->>'actorId' IS DISTINCT FROM NEW.actor_id::text OR
     receipt_row.payload->>'inputHash' IS DISTINCT FROM NEW.input_hash OR
     receipt_row.payload->>'operation' IS DISTINCT FROM NEW.operation OR
     receipt_row.payload->>'outputReservationId' IS DISTINCT FROM NEW.reservation_id::text OR
     receipt_row.payload->>'outcome' IS DISTINCT FROM expected_outcome OR
     (expected_kind IS NOT NULL AND receipt_row.payload->>'kind' IS DISTINCT FROM expected_kind) OR
     (NEW.kind='release_held' AND (receipt_row.payload->>'kind' IS NULL OR
       receipt_row.payload->>'kind' NOT IN ('never_dispatched','terminal_no_output'))) OR
     jsonb_typeof(receipt_row.payload->'sourceReceiptIds') IS DISTINCT FROM 'array' OR
     jsonb_typeof(receipt_row.payload->'sourceReceiptHashes') IS DISTINCT FROM 'array' OR
     jsonb_typeof(receipt_row.payload->'deletionReceiptIds') IS DISTINCT FROM 'array' OR
     jsonb_array_length(receipt_row.payload->'sourceReceiptIds') IS DISTINCT FROM jsonb_array_length(receipt_row.payload->'sourceReceiptHashes') THEN
    RAISE EXCEPTION 'generated-output terminal effect lacks its verified aggregate receipt' USING ERRCODE='23514';
  END IF;
  SELECT count(*) INTO source_count FROM creative_generation_receipts
   WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id AND receipt_type<>'terminal_proof';
  SELECT count(DISTINCT value) INTO unique_source_count
    FROM jsonb_array_elements_text(receipt_row.payload->'sourceReceiptIds');
  IF source_count<>jsonb_array_length(receipt_row.payload->'sourceReceiptIds') OR
     unique_source_count<>source_count THEN
    RAISE EXCEPTION 'generated-output terminal aggregate omits or duplicates source receipts' USING ERRCODE='23514';
  END IF;
  FOR source_item IN
    SELECT value,ordinality FROM jsonb_array_elements_text(receipt_row.payload->'sourceReceiptIds') WITH ORDINALITY
  LOOP
    SELECT * INTO source_row FROM creative_generation_receipts
     WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id AND id=(source_item.value)::uuid;
    IF source_row.id IS NULL OR source_row.receipt_type='terminal_proof' OR
       source_row.receipt_sequence<=previous_source_sequence OR
       source_row.claim_fence>receipt_row.claim_fence OR
       source_row.receipt_hash IS DISTINCT FROM receipt_row.payload->'sourceReceiptHashes'->>((source_item.ordinality-1)::integer) THEN
      RAISE EXCEPTION 'generated-output terminal aggregate source hash or scope changed' USING ERRCODE='23514';
    END IF;
    previous_source_sequence:=source_row.receipt_sequence;
  END LOOP;

  IF receipt_row.payload->>'kind'='never_dispatched' THEN
    SELECT * INTO source_row FROM creative_generation_receipts
     WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id
       AND id=(receipt_row.payload->>'dispatchExclusionReceiptId')::uuid;
    IF source_row.id IS NULL OR source_row.receipt_type<>'never_dispatched' OR
       NEW.provider_request_id IS NOT NULL OR
       receipt_row.payload->'dispatchReceiptId' IS DISTINCT FROM 'null'::jsonb OR
       receipt_row.payload->'providerReceiptId' IS DISTINCT FROM 'null'::jsonb OR
       receipt_row.payload->'outputReceiptId' IS DISTINCT FROM 'null'::jsonb OR
       NEW.no_output_effect_id IS DISTINCT FROM source_row.id OR EXISTS(
         SELECT 1 FROM creative_generation_receipts r
         WHERE r.workspace_id=NEW.workspace_id AND r.job_id=NEW.job_id
           AND r.receipt_type IN ('dispatch_intent','provider_observation','output_rejected','output_put_intent',
             'output_put_confirmed','output_put_failed','output_put_unknown')
       ) THEN
      RAISE EXCEPTION 'never-dispatched aggregate has provider/output identity' USING ERRCODE='23514';
    END IF;
  ELSE
    SELECT * INTO dispatch_row FROM creative_generation_receipts
     WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id
       AND id=(receipt_row.payload->>'dispatchReceiptId')::uuid;
    IF dispatch_row.id IS NULL OR dispatch_row.receipt_type<>'dispatch_intent' OR
       dispatch_row.payload->>'actorId' IS DISTINCT FROM NEW.actor_id::text OR
       dispatch_row.payload->>'inputHash' IS DISTINCT FROM NEW.input_hash OR
       dispatch_row.payload->>'operation' IS DISTINCT FROM NEW.operation OR
       dispatch_row.provider_client_ref IS DISTINCT FROM job_row.provider_client_ref THEN
      RAISE EXCEPTION 'generated-output aggregate is missing its bound dispatch intent' USING ERRCODE='23514';
    END IF;
    SELECT * INTO provider_row FROM creative_generation_receipts
     WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id
       AND id=(receipt_row.payload->>'providerReceiptId')::uuid;
    IF provider_row.id IS NULL OR provider_row.receipt_type<>'provider_observation' OR
       provider_row.provider_key IS DISTINCT FROM dispatch_row.provider_key OR
       provider_row.provider_client_ref IS DISTINCT FROM dispatch_row.provider_client_ref OR
       provider_row.provider_external_id IS NULL OR
       provider_row.provider_external_id IS DISTINCT FROM job_row.provider_external_id OR
       provider_row.payload->>'authenticated' IS DISTINCT FROM 'true' OR
       provider_row.payload->>'actorId' IS DISTINCT FROM NEW.actor_id::text OR
       provider_row.payload->>'inputHash' IS DISTINCT FROM NEW.input_hash OR
       provider_row.payload->>'operation' IS DISTINCT FROM NEW.operation OR
       provider_row.provider_external_id IS DISTINCT FROM NEW.provider_request_id THEN
      RAISE EXCEPTION 'generated-output aggregate is missing its bound provider observation' USING ERRCODE='23514';
    END IF;
    IF receipt_row.payload->>'kind'='terminal_no_output' AND
       (NEW.no_output_effect_id IS DISTINCT FROM NEW.terminal_receipt_id OR
        NEW.provider_request_id IS NULL) THEN
      RAISE EXCEPTION 'terminal no-output effect does not reference its aggregate/provider proof' USING ERRCODE='23514';
    END IF;
    IF receipt_row.payload->>'outputRejectedReceiptId' IS NOT NULL THEN
      SELECT * INTO rejection_row FROM creative_generation_receipts
       WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id
         AND id=(receipt_row.payload->>'outputRejectedReceiptId')::uuid;
      IF rejection_row.id IS NULL OR rejection_row.receipt_type<>'output_rejected' OR
         rejection_row.provider_key IS DISTINCT FROM provider_row.provider_key OR
         rejection_row.provider_client_ref IS DISTINCT FROM provider_row.provider_client_ref OR
         rejection_row.provider_external_id IS DISTINCT FROM provider_row.provider_external_id OR
         rejection_row.payload->>'providerObservationReceiptId' IS DISTINCT FROM provider_row.id::text OR
         rejection_row.payload->>'modelVersion' IS DISTINCT FROM provider_row.payload->>'modelVersion' OR
         rejection_row.payload->>'outputCount' IS DISTINCT FROM provider_row.payload->>'outputCount' OR
         rejection_row.payload->>'reasonCode' NOT IN ('OUTPUT_COUNT_INVALID','OUTPUT_URL_INVALID','OUTPUT_TOO_LARGE',
           'OUTPUT_MIME_UNSUPPORTED','OUTPUT_VERIFICATION_FAILED','OUTPUT_DIMENSIONS_INVALID',
           'OUTPUT_DURATION_INVALID','OUTPUT_STORAGE_REJECTED') OR NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements_text(receipt_row.payload->'sourceReceiptIds') s(id)
            WHERE s.id=rejection_row.id::text) THEN
        RAISE EXCEPTION 'generated-output rejected receipt is not causally bound to provider success' USING ERRCODE='23514';
      END IF;
    END IF;
  END IF;

  SELECT count(*) INTO confirmed_count FROM creative_generation_receipts
   WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id AND receipt_type='output_put_confirmed';
  IF EXISTS(
    SELECT 1 FROM creative_generation_receipts i
    WHERE i.workspace_id=NEW.workspace_id AND i.job_id=NEW.job_id AND i.receipt_type='output_put_intent'
      AND NOT EXISTS(
        SELECT 1 FROM creative_generation_receipts r
        WHERE r.workspace_id=i.workspace_id AND r.job_id=i.job_id AND r.attempt_key=i.attempt_key
          AND r.receipt_type IN ('output_put_confirmed','output_put_failed')
          AND r.payload->>'intentReceiptId'=i.id::text
      )
  ) THEN
    RAISE EXCEPTION 'generated-output aggregate has an unresolved immutable PUT attempt' USING ERRCODE='23514';
  END IF;
  IF EXISTS(
    SELECT 1 FROM creative_generation_receipts u
    WHERE u.workspace_id=NEW.workspace_id AND u.job_id=NEW.job_id AND u.receipt_type='output_put_unknown'
      AND NOT EXISTS(
        SELECT 1 FROM creative_generation_receipts r
        WHERE r.workspace_id=u.workspace_id AND r.job_id=u.job_id AND r.attempt_key=u.attempt_key
          AND r.receipt_type IN ('output_put_confirmed','output_put_failed')
          AND r.payload->'resolvesReceiptIds' ? u.id::text
      )
  ) THEN
    RAISE EXCEPTION 'generated-output aggregate has an unresolved unknown PUT receipt' USING ERRCODE='23514';
  END IF;
  IF EXISTS(
    SELECT 1 FROM creative_generation_receipts i
    WHERE i.workspace_id=NEW.workspace_id AND i.job_id=NEW.job_id AND i.receipt_type='output_delete_intent'
      AND NOT EXISTS(
        SELECT 1 FROM creative_generation_receipts r
        WHERE r.workspace_id=i.workspace_id AND r.job_id=i.job_id AND r.attempt_key=i.attempt_key
          AND r.receipt_type='output_delete_confirmed'
          AND r.payload->>'deleteIntentReceiptId'=i.id::text
          AND r.object_key=i.object_key AND r.object_version=i.object_version
      )
  ) THEN
    RAISE EXCEPTION 'generated-output aggregate has an unresolved exact-version delete' USING ERRCODE='23514';
  END IF;
  SELECT count(*) INTO deleted_count FROM jsonb_array_elements_text(receipt_row.payload->'deletionReceiptIds');
  IF NEW.kind='capture' THEN
    IF confirmed_count<>1 OR deleted_count<>0 OR
       receipt_row.payload->>'outputReceiptId' IS DISTINCT FROM NEW.output_effect_id::text OR
       provider_row.payload->>'status' IS DISTINCT FROM 'succeeded' THEN
      RAISE EXCEPTION 'capture requires exactly one live successful generated object' USING ERRCODE='23514';
    END IF;
    SELECT * INTO output_row FROM creative_generation_receipts
     WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id AND id=NEW.output_effect_id;
    IF output_row.id IS NULL OR output_row.receipt_type<>'output_put_confirmed' OR
       output_row.object_key IS DISTINCT FROM NEW.object_key OR
       output_row.object_version IS DISTINCT FROM NEW.object_version OR
       output_row.payload->>'checksumSha256' IS DISTINCT FROM NEW.checksum_sha256 OR
       output_row.payload->>'assetId' IS DISTINCT FROM receipt_row.payload->'object'->>'assetId' OR
       output_row.payload->>'byteSize' IS DISTINCT FROM NEW.actual_bytes::text OR
       output_row.payload->>'writeAttemptKey' IS DISTINCT FROM output_row.attempt_key THEN
      RAISE EXCEPTION 'capture object differs from its immutable confirmed PUT receipt' USING ERRCODE='23514';
    END IF;
    SELECT * INTO put_intent_row FROM creative_generation_receipts
     WHERE workspace_id=output_row.workspace_id AND job_id=output_row.job_id
       AND id=(output_row.payload->>'intentReceiptId')::uuid;
    IF put_intent_row.id IS NULL OR put_intent_row.receipt_type<>'output_put_intent' OR
       put_intent_row.attempt_key IS DISTINCT FROM output_row.attempt_key OR
       put_intent_row.object_key IS DISTINCT FROM output_row.object_key OR
       put_intent_row.payload->>'actorId' IS DISTINCT FROM NEW.actor_id::text OR
       put_intent_row.payload->>'inputHash' IS DISTINCT FROM NEW.input_hash OR
       put_intent_row.payload->>'operation' IS DISTINCT FROM NEW.operation OR
       NEW.object_key IS DISTINCT FROM receipt_row.payload->'object'->>'objectKey' OR
       NEW.object_version IS DISTINCT FROM receipt_row.payload->'object'->>'objectVersion' OR
       NEW.checksum_sha256 IS DISTINCT FROM receipt_row.payload->'object'->>'checksumSha256' OR
       NEW.actual_bytes IS DISTINCT FROM (receipt_row.payload->'object'->>'byteSize')::bigint THEN
      RAISE EXCEPTION 'capture output PUT intent does not bind to the original job/object' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.kind='release_used' THEN
    IF confirmed_count<>1 OR deleted_count<>1 OR
       receipt_row.payload->>'outputReceiptId' IS DISTINCT FROM NEW.output_effect_id::text OR
       provider_row.payload->>'status' IS DISTINCT FROM 'succeeded' THEN
      RAISE EXCEPTION 'used-byte release requires the original captured output and exact delete' USING ERRCODE='23514';
    END IF;
    SELECT * INTO output_row FROM creative_generation_receipts
     WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id AND id=NEW.output_effect_id;
    SELECT * INTO delete_row FROM creative_generation_receipts
     WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id
       AND id=(receipt_row.payload->'deletionReceiptIds'->>0)::uuid;
    IF job_row.settlement_state IS DISTINCT FROM 'captured' OR
       output_row.id IS NULL OR output_row.receipt_type<>'output_put_confirmed' OR
       delete_row.id IS NULL OR delete_row.receipt_type<>'output_delete_confirmed' OR
       delete_row.attempt_key IS DISTINCT FROM output_row.attempt_key OR
       delete_row.object_key IS DISTINCT FROM output_row.object_key OR
       delete_row.object_version IS DISTINCT FROM output_row.object_version OR
       delete_row.provider_request_id IS NULL OR
       output_row.object_key IS DISTINCT FROM NEW.object_key OR
       output_row.object_version IS DISTINCT FROM NEW.object_version OR
       output_row.payload->>'checksumSha256' IS DISTINCT FROM NEW.checksum_sha256 OR
       output_row.payload->>'byteSize' IS DISTINCT FROM NEW.actual_bytes::text OR
       delete_row.id IS DISTINCT FROM NEW.deletion_effect_id THEN
      RAISE EXCEPTION 'used-byte release does not prove exact immutable-version deletion' USING ERRCODE='23514';
    END IF;
  ELSE
    IF confirmed_count<>deleted_count THEN
      RAISE EXCEPTION 'held-byte release requires deletion of every successful generated object' USING ERRCODE='23514';
    END IF;
    IF deleted_count>0 AND NEW.deletion_effect_id IS NULL THEN
      RAISE EXCEPTION 'held-byte release lacks its output deletion receipt projection' USING ERRCODE='23514';
    END IF;
    IF EXISTS (
      SELECT 1 FROM creative_generation_receipts o
      WHERE o.workspace_id=NEW.workspace_id AND o.job_id=NEW.job_id
        AND o.receipt_type='output_put_confirmed'
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(receipt_row.payload->'deletionReceiptIds') d(id)
          JOIN creative_generation_receipts r ON r.workspace_id=NEW.workspace_id
            AND r.job_id=NEW.job_id AND r.id=d.id::uuid
          WHERE r.receipt_type='output_delete_confirmed'
            AND r.attempt_key=o.attempt_key AND r.object_key=o.object_key
            AND r.object_version=o.object_version
        )
    ) THEN
      RAISE EXCEPTION 'held-byte release omits a successful immutable output version' USING ERRCODE='23514';
    END IF;
    FOR source_item IN
      SELECT value,ordinality FROM jsonb_array_elements_text(receipt_row.payload->'deletionReceiptIds') WITH ORDINALITY
    LOOP
      SELECT * INTO delete_row FROM creative_generation_receipts
       WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id AND id=(source_item.value)::uuid;
      IF delete_row.id IS NULL OR delete_row.receipt_type<>'output_delete_confirmed' OR
         delete_row.provider_request_id IS NULL OR NOT EXISTS (
           SELECT 1 FROM creative_generation_receipts o
           WHERE o.workspace_id=delete_row.workspace_id AND o.job_id=delete_row.job_id
             AND o.receipt_type='output_put_confirmed' AND o.attempt_key=delete_row.attempt_key
             AND o.object_key=delete_row.object_key AND o.object_version=delete_row.object_version
         ) THEN
        RAISE EXCEPTION 'held-byte release deletion receipt has no exact successful PUT lineage' USING ERRCODE='23514';
      END IF;
    END LOOP;
    IF receipt_row.payload->>'kind'='terminal_no_output' AND (
      provider_row.payload->>'status' IN ('failed','canceled') OR
      (provider_row.payload->>'status'='succeeded' AND (
        (COALESCE((provider_row.payload->>'outputCount')::integer,0)=0 AND confirmed_count=0) OR
        rejection_row.id IS NOT NULL OR
        (confirmed_count>0 AND confirmed_count=deleted_count)))
    ) IS NOT TRUE THEN
      RAISE EXCEPTION 'terminal no-output release lacks authenticated terminal provider outcome' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER billing_pilot_generated_output_terminal_receipt_guard
  BEFORE INSERT ON billing_pilot_generated_output_effects
  FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_generated_output_terminal_receipt_guard();

ALTER TABLE billing_pilot_generated_output_allocations
  DROP CONSTRAINT billing_pilot_generated_output_allocations_hold_only_check,
  ADD CONSTRAINT billing_pilot_generated_output_allocations_terminal_state_check CHECK (
    (state='held' AND actual_bytes IS NULL) OR
    (state='used' AND actual_bytes BETWEEN 1 AND requested_bytes) OR
    (state='released' AND (actual_bytes IS NULL OR actual_bytes BETWEEN 1 AND requested_bytes))
  );

CREATE OR REPLACE FUNCTION public.billing_pilot_generated_output_guard_allocation()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE effect_row billing_pilot_generated_output_effects%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' OR
     (to_jsonb(NEW)-ARRAY['state','actual_bytes','current_effect_id','version']) IS DISTINCT FROM
     (to_jsonb(OLD)-ARRAY['state','actual_bytes','current_effect_id','version']) OR
     NEW.version<>OLD.version+1 OR NEW.current_effect_id IS NULL THEN
    RAISE EXCEPTION 'generated-output allocation identity is immutable' USING ERRCODE='55000';
  END IF;
  SELECT * INTO effect_row FROM billing_pilot_generated_output_effects
   WHERE id=NEW.current_effect_id AND allocation_id=NEW.id;
  IF NOT FOUND OR effect_row.previous_version<>OLD.version OR
     effect_row.previous_effect_id IS DISTINCT FROM OLD.current_effect_id OR
     (OLD.current_effect_id IS NULL AND
       (effect_row.kind<>'hold' OR effect_row.before_state IS NOT NULL OR OLD.version<>0 OR
        OLD.state<>'held' OR NEW.state<>'held')) OR
     (OLD.current_effect_id IS NOT NULL AND
       (effect_row.before_state IS DISTINCT FROM OLD.state OR effect_row.after_state IS DISTINCT FROM NEW.state)) OR
     (OLD.state='held' AND NEW.state='used' AND
       (effect_row.kind<>'capture' OR effect_row.actual_bytes IS DISTINCT FROM NEW.actual_bytes)) OR
     (OLD.state='held' AND NEW.state='released' AND
       (effect_row.kind<>'release_held' OR NEW.actual_bytes IS NOT NULL)) OR
     (OLD.state='used' AND NEW.state='released' AND
       (effect_row.kind<>'release_used' OR effect_row.actual_bytes IS DISTINCT FROM OLD.actual_bytes OR NEW.actual_bytes IS DISTINCT FROM OLD.actual_bytes)) OR
     (OLD.state<>'held' AND NOT (OLD.state='used' AND NEW.state='released')) THEN
    RAISE EXCEPTION 'generated-output allocation transition lacks its exact terminal effect' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.billing_pilot_generated_output_job_projection_complete()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE job_row creative_jobs%ROWTYPE;
  allocation_row billing_pilot_generated_output_allocations%ROWTYPE;
  expected_quota_state text;
BEGIN
  SELECT * INTO job_row FROM creative_jobs WHERE workspace_id=NEW.workspace_id AND id=NEW.id;
  SELECT * INTO allocation_row FROM billing_pilot_generated_output_allocations
   WHERE workspace_id=NEW.workspace_id AND job_id=NEW.id;
  IF allocation_row.id IS NULL THEN
    IF job_row.output_quota_state IS DISTINCT FROM 'none' OR
       job_row.output_quota_reservation_id IS NOT NULL OR
       job_row.output_quota_key IS NOT NULL OR job_row.output_quota_bytes IS NOT NULL THEN
      RAISE EXCEPTION 'Creative job has generated-output quota binding without Pilot allocation' USING ERRCODE='23514';
    END IF;
    RETURN NULL;
  END IF;
  expected_quota_state := CASE allocation_row.state
    WHEN 'held' THEN 'reserved'
    WHEN 'used' THEN 'committed'
    WHEN 'released' THEN 'released'
    ELSE NULL
  END;
  IF job_row.actor_id IS DISTINCT FROM allocation_row.actor_id OR
     job_row.input_hash IS DISTINCT FROM allocation_row.input_hash OR
     job_row.operation IS DISTINCT FROM allocation_row.operation OR
     job_row.output_quota_state IS DISTINCT FROM expected_quota_state OR
     job_row.output_quota_reservation_id IS DISTINCT FROM allocation_row.reservation_id::text OR
     job_row.output_quota_key IS DISTINCT FROM 'creative:pilot-output:'||job_row.id::text OR
     job_row.output_quota_bytes IS DISTINCT FROM allocation_row.requested_bytes THEN
    RAISE EXCEPTION 'Creative job projection does not match its held generated-output allocation' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.billing_pilot_generated_output_projection_complete()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allocation_row billing_pilot_generated_output_allocations%ROWTYPE;
  line_row billing_pilot_reservation_lines%ROWTYPE;
  reservation_row billing_pilot_reservations%ROWTYPE;
  job_row creative_jobs%ROWTYPE;
  effect_row billing_pilot_generated_output_effects%ROWTYPE;
  used_total bigint; held_total bigint; committed_bytes bigint; held_bytes bigint;
  expected_job_state text;
BEGIN
  SELECT * INTO allocation_row FROM billing_pilot_generated_output_allocations WHERE id=NEW.id;
  SELECT * INTO reservation_row FROM billing_pilot_reservations
   WHERE id=allocation_row.reservation_id AND workspace_id=allocation_row.workspace_id AND grant_id=allocation_row.grant_id;
  SELECT * INTO job_row FROM creative_jobs WHERE workspace_id=allocation_row.workspace_id AND id=allocation_row.job_id;
  SELECT * INTO line_row FROM billing_pilot_reservation_lines
   WHERE reservation_id=allocation_row.reservation_id AND workspace_id=allocation_row.workspace_id AND meter='storage.bytes';
  SELECT * INTO effect_row FROM billing_pilot_generated_output_effects
   WHERE id=allocation_row.current_effect_id AND allocation_id=allocation_row.id;
  expected_job_state := CASE allocation_row.state
    WHEN 'held' THEN 'reserved' WHEN 'used' THEN 'committed' WHEN 'released' THEN 'released' ELSE NULL END;
  IF reservation_row.id IS NULL OR reservation_row.producer IS DISTINCT FROM 'creative' OR
     reservation_row.job_or_resource_id IS DISTINCT FROM allocation_row.job_id::text OR
     reservation_row.idempotency_key IS DISTINCT FROM 'creative:pilot-output:'||allocation_row.job_id::text OR
     reservation_row.intent_hash IS DISTINCT FROM allocation_row.binding_hash OR
     reservation_row.intent_json->>'actorId' IS DISTINCT FROM allocation_row.actor_id::text OR
     reservation_row.intent_json->>'inputHash' IS DISTINCT FROM allocation_row.input_hash OR
     reservation_row.intent_json->>'operation' IS DISTINCT FROM allocation_row.operation OR
     reservation_row.intent_json->>'outputCount' IS DISTINCT FROM '1' OR
     reservation_row.intent_json->>'requestedBytes' IS DISTINCT FROM allocation_row.requested_bytes::text OR
     job_row.id IS NULL OR job_row.actor_id<>allocation_row.actor_id OR
     job_row.input_hash<>allocation_row.input_hash OR job_row.operation<>allocation_row.operation OR
     job_row.output_quota_reservation_id IS DISTINCT FROM allocation_row.reservation_id::text OR
     job_row.output_quota_key IS DISTINCT FROM 'creative:pilot-output:'||allocation_row.job_id::text OR
     job_row.output_quota_bytes IS DISTINCT FROM allocation_row.requested_bytes OR
     job_row.output_quota_state IS DISTINCT FROM expected_job_state OR
     effect_row.id IS NULL OR effect_row.after_state<>allocation_row.state OR
     effect_row.requested_bytes<>allocation_row.requested_bytes OR effect_row.binding_hash<>allocation_row.binding_hash OR
     line_row.reservation_id IS NULL OR line_row.requested<>allocation_row.requested_bytes OR
     line_row.approved_growth<>0 OR
     ((allocation_row.state='held' AND line_row.resource_id IS NOT NULL) OR
      (allocation_row.state<>'held' AND line_row.resource_id IS DISTINCT FROM allocation_row.job_id::text)) OR
     (allocation_row.state='held' AND (line_row.held<>allocation_row.requested_bytes OR line_row.committed<>0 OR line_row.released<>0)) OR
     (allocation_row.state='used' AND (line_row.held<>0 OR line_row.committed<>allocation_row.actual_bytes OR line_row.released<>allocation_row.requested_bytes-allocation_row.actual_bytes)) OR
     (allocation_row.state='released' AND (line_row.held<>0 OR line_row.committed<>0 OR line_row.released<>allocation_row.requested_bytes)) THEN
    RAISE EXCEPTION 'generated-output allocation does not conserve its reservation line' USING ERRCODE='23514';
  END IF;
  SELECT coalesce(sum(g.quantity) FILTER(WHERE g.state='used'),0),
         coalesce(sum(g.quantity) FILTER(WHERE g.state='held'),0)
    INTO used_total,held_total
    FROM billing_pilot_resource_allocations a
    JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation
   WHERE a.workspace_id=allocation_row.workspace_id AND a.grant_id=allocation_row.grant_id AND a.meter='storage.bytes';
  SELECT coalesce(sum(actual_bytes) FILTER(WHERE state='used'),0),
         coalesce(sum(requested_bytes) FILTER(WHERE state='held'),0)
    INTO committed_bytes,held_bytes FROM billing_pilot_generated_output_allocations
   WHERE workspace_id=allocation_row.workspace_id AND grant_id=allocation_row.grant_id;
  used_total:=used_total+committed_bytes; held_total:=held_total+held_bytes;
  IF NOT EXISTS(SELECT 1 FROM billing_pilot_usage
    WHERE workspace_id=allocation_row.workspace_id AND grant_id=allocation_row.grant_id
      AND meter='storage.bytes' AND totals_state='verified' AND used=used_total AND held=held_total) THEN
    RAISE EXCEPTION 'generated-output capacity differs from shared Pilot storage.bytes usage' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;

-- Current-observation competitor recovery, forward protocol.
ALTER TABLE identity_operations DROP CONSTRAINT IF EXISTS identity_operations_purpose_check;
--> statement-breakpoint
ALTER TABLE identity_operations ADD CONSTRAINT identity_operations_purpose_check CHECK (purpose IN ('workspace_create','pilot_owner_enrollment','pilot_competitor_recovery'));
--> statement-breakpoint
ALTER TABLE billing_pilot_opening_headers ADD COLUMN recovery_operation_id uuid;
--> statement-breakpoint
ALTER TABLE billing_pilot_opening_headers ADD CONSTRAINT billing_pilot_opening_headers_recovery_operation_fk FOREIGN KEY (issuer_actor_id,recovery_operation_id) REFERENCES identity_operations(actor_user_id,operation_id) ON DELETE RESTRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX billing_pilot_opening_headers_recovery_operation_unique ON billing_pilot_opening_headers(issuer_actor_id,recovery_operation_id) WHERE recovery_operation_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX billing_pilot_opening_headers_recovery_grant_unique ON billing_pilot_opening_headers(grant_id) WHERE recovery_operation_id IS NOT NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.identity_operations_guard_purpose() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN
  IF OLD.purpose='pilot_owner_enrollment' THEN RAISE EXCEPTION 'Pilot enrollment operations are permanent'; END IF;
  IF OLD.purpose='pilot_competitor_recovery' THEN RAISE EXCEPTION 'Pilot recovery operations are permanent'; END IF;
  RETURN OLD;
 END IF;
 IF NEW.purpose IS DISTINCT FROM OLD.purpose OR (OLD.purpose IN ('pilot_owner_enrollment','pilot_competitor_recovery') AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD)) THEN
  IF OLD.purpose='pilot_competitor_recovery' THEN RAISE EXCEPTION 'Identity operation recovery provenance is immutable'; END IF;
  RAISE EXCEPTION 'Identity operation enrollment provenance is immutable';
 END IF;
 RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.billing_pilot_competitor_recovery_source_fingerprint(target intelligence_competitors)
RETURNS text LANGUAGE sql STABLE STRICT AS $$
 SELECT encode(digest(convert_to(to_jsonb(target)::text,'UTF8'),'sha256'),'hex')
$$;
--> statement-breakpoint
CREATE FUNCTION public.billing_pilot_validate_competitor_recovery_header(h billing_pilot_opening_headers)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
 g billing_pilot_grants%ROWTYPE;
 original billing_pilot_opening_headers%ROWTYPE;
 u billing_pilot_usage%ROWTYPE;
 s billing_pilot_opening_meter_snapshots%ROWTYPE;
 expected_hash text;
BEGIN
 SELECT * INTO g FROM billing_pilot_grants WHERE id=h.grant_id AND workspace_id=h.workspace_id FOR UPDATE;
 SELECT * INTO original FROM billing_pilot_opening_headers WHERE grant_id=h.grant_id AND sequence=1;
 SELECT * INTO u FROM billing_pilot_usage WHERE grant_id=h.grant_id AND meter='intelligence.competitors' FOR UPDATE;
 SELECT * INTO s FROM billing_pilot_opening_meter_snapshots WHERE header_id=original.id AND meter='intelligence.competitors';
 IF g.id IS NULL OR g.state IS DISTINCT FROM 'active' OR original.id IS NULL OR original.source_kind IS DISTINCT FROM 'initial_enrollment' OR original.predecessor_id IS NOT NULL OR original.issuer_actor_id IS DISTINCT FROM g.issued_by OR original.cutover_at IS DISTINCT FROM g.created_at OR
    u.grant_id IS NULL OR u.opening_header_id IS DISTINCT FROM original.id OR u.opening_meter_sequence IS DISTINCT FROM 1::bigint OR u.totals_state IS DISTINCT FROM 'unavailable' OR u.unavailable_reason IS DISTINCT FROM 'missing_source_binding' OR u.used IS NOT NULL OR u.held IS NOT NULL OR u.known_used_lower_bound<>0 OR u.known_held_lower_bound<>0 OR
    s.header_id IS NULL OR s.totals_state IS DISTINCT FROM 'unavailable' OR s.reason IS DISTINCT FROM 'missing_source_binding' OR s.entry_count<>0 OR s.known_used_lower_bound<>0 OR s.known_held_lower_bound<>0 OR
    EXISTS(SELECT 1 FROM billing_pilot_opening_entries WHERE header_id=original.id AND meter='intelligence.competitors') OR
    NOT EXISTS(SELECT 1 FROM billing_pilot_usage WHERE grant_id=h.grant_id AND workspace_id=h.workspace_id AND meter='storage.bytes' AND totals_state='verified') OR
    NOT EXISTS(SELECT 1 FROM identity_operations o WHERE o.actor_user_id=g.issued_by AND o.operation_id=g.source_operation_id AND o.result_workspace_id=g.workspace_id AND o.purpose=CASE g.source WHEN 'workspace_create' THEN 'workspace_create' WHEN 'owner_enrollment' THEN 'pilot_owner_enrollment' ELSE '' END) THEN
  RAISE EXCEPTION 'competitor recovery is outside the original unavailable cohort' USING ERRCODE='23514';
 END IF;
 IF EXISTS(SELECT 1 FROM billing_pilot_resource_allocations WHERE grant_id=h.grant_id AND meter='intelligence.competitors') OR
    EXISTS(SELECT 1 FROM billing_pilot_allocation_generations WHERE grant_id=h.grant_id AND meter='intelligence.competitors') OR
    EXISTS(SELECT 1 FROM billing_pilot_capacity_effects WHERE grant_id=h.grant_id AND meter='intelligence.competitors') OR
    EXISTS(SELECT 1 FROM billing_pilot_capacity_request_bindings WHERE grant_id=h.grant_id AND domain_operation LIKE 'intelligence.competitor.%') OR
    EXISTS(SELECT 1 FROM billing_pilot_reservations r JOIN billing_pilot_reservation_lines l ON l.reservation_id=r.id AND l.workspace_id=r.workspace_id WHERE r.grant_id=h.grant_id AND l.meter='intelligence.competitors') THEN
  RAISE EXCEPTION 'competitor recovery cannot replace accounting lineage' USING ERRCODE='23514';
 END IF;
 IF h.recovery_operation_id IS NULL OR h.sequence<=1 OR h.source_kind IS DISTINCT FROM 'reconciliation' OR h.creation_transaction_id IS DISTINCT FROM txid_current() OR h.captured_at<h.cutover_at OR h.captured_at>clock_timestamp() OR
    jsonb_typeof(h.provenance) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(h.provenance))<>11 OR
    NOT(h.provenance ?& ARRAY['protocol','observation_mode','operation_id','original_header_id','predecessor_header_id','observed_at','collector_id','collector_source_hash','source_stage_manifest','active_competitors','archived_competitors']) OR
    h.provenance->>'observation_mode' IS DISTINCT FROM 'current_inventory' OR h.provenance->>'operation_id' IS DISTINCT FROM h.recovery_operation_id::text OR
    h.provenance->>'original_header_id' IS DISTINCT FROM original.id::text OR h.provenance->>'predecessor_header_id' IS DISTINCT FROM h.predecessor_id::text OR
    (h.provenance->>'observed_at')::timestamptz IS DISTINCT FROM h.captured_at OR
    h.collector_version IS DISTINCT FROM 'intelligence.competitors.current.v1' OR h.provenance->>'collector_id' IS DISTINCT FROM h.collector_version OR
    h.provenance->>'collector_source_hash' IS DISTINCT FROM h.collector_source_hash OR h.collector_source_hash !~ '^[0-9a-f]{64}$' OR
    coalesce(h.provenance->>'active_competitors','') !~ '^(0|[1-9][0-9]{0,4})$' OR coalesce(h.provenance->>'archived_competitors','') !~ '^(0|[1-9][0-9]{0,4})$' THEN
  RAISE EXCEPTION 'competitor recovery provenance is not the closed current observation protocol' USING ERRCODE='23514';
 END IF;
 expected_hash := encode(digest(convert_to(
  '{"purpose":"pilot_competitor_recovery","actorUserId":"'||h.issuer_actor_id::text||'","workspaceId":"'||h.workspace_id::text||'","grantId":"'||h.grant_id::text||'","policyVersion":"'||h.policy_version||'","policyHash":"'||h.policy_hash||'","disclosureVersion":"current-competitor-capacity-v1"}', 'UTF8'),'sha256'),'hex');
 IF h.policy_version IS DISTINCT FROM 'mvp-free-pilot-v1' OR NOT EXISTS(
  SELECT 1 FROM identity_operations o WHERE o.actor_user_id=h.issuer_actor_id AND o.operation_id=h.recovery_operation_id AND o.purpose='pilot_competitor_recovery' AND o.result_workspace_id=h.workspace_id AND o.payload_hash=expected_hash
 ) THEN RAISE EXCEPTION 'competitor recovery lacks exact permanent Identity intent' USING ERRCODE='23514'; END IF;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.billing_pilot_validate_opening_header()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  grant_row billing_pilot_grants%ROWTYPE;
  latest_row billing_pilot_opening_headers%ROWTYPE;
  workspace_owner uuid;
  audit_row identity_audit_events%ROWTYPE;
BEGIN
  IF NEW.provenance->>'protocol'='mvp-current-competitor-v1' THEN
    NULL; -- Closed recovery validation follows the common owner/grant/chain checks.
  ELSE
  IF NEW.recovery_operation_id IS NOT NULL THEN RAISE EXCEPTION 'legacy opening cannot claim recovery operation' USING ERRCODE='23514'; END IF;
  IF jsonb_typeof(NEW.provenance) IS DISTINCT FROM 'object' OR
     NEW.provenance->>'protocol' IS DISTINCT FROM 'mvp-opening-v1' OR
     jsonb_typeof(NEW.provenance->'collectors') IS DISTINCT FROM 'array' OR
     jsonb_typeof(NEW.provenance->'stage_manifests') IS DISTINCT FROM 'object' OR
     (SELECT count(*) FROM jsonb_object_keys(NEW.provenance->'stage_manifests'))<>5 OR
     NOT (NEW.provenance->'stage_manifests' ?& ARRAY['intelligence.competitors','planning.campaigns','advertising.campaigns','publishing.connections','storage.bytes']) THEN
    RAISE EXCEPTION 'opening header provenance is incomplete' USING ERRCODE='23514';
  END IF;
  END IF;
  SELECT owner_user_id INTO workspace_owner FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  SELECT * INTO grant_row FROM billing_pilot_grants
  WHERE id=NEW.grant_id AND workspace_id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND OR grant_row.policy_version<>NEW.policy_version OR grant_row.policy_hash<>NEW.policy_hash THEN
    RAISE EXCEPTION 'opening header grant policy mismatch' USING ERRCODE='23514';
  END IF;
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
  IF NOT FOUND OR audit_row.workspace_id IS DISTINCT FROM NEW.workspace_id OR audit_row.actor_user_id IS DISTINCT FROM NEW.issuer_actor_id OR audit_row.action IS DISTINCT FROM 'billing.pilot.opening_recorded' OR audit_row.target_type IS DISTINCT FROM 'pilot_grant' OR audit_row.target_id IS DISTINCT FROM NEW.grant_id::text OR audit_row.metadata->>'opening_id' IS DISTINCT FROM NEW.id::text OR audit_row.metadata->>'sequence' IS DISTINCT FROM NEW.sequence::text THEN
    RAISE EXCEPTION 'opening header audit proof mismatch' USING ERRCODE='23514';
  END IF;
  IF NEW.provenance->>'protocol'='mvp-current-competitor-v1' THEN
    PERFORM public.billing_pilot_validate_competitor_recovery_header(NEW);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.billing_pilot_guard_usage_projection()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  grant_row billing_pilot_grants%ROWTYPE;
  latest_header billing_pilot_opening_headers%ROWTYPE;
  snapshot_row billing_pilot_opening_meter_snapshots%ROWTYPE;
  workspace_owner uuid;
  actual_used bigint;
  actual_held bigint;
  opening_used bigint;
  opening_held bigint;
  is_initial_placeholder_transition boolean := false;
BEGIN
  IF NEW.grant_id IS DISTINCT FROM OLD.grant_id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.meter IS DISTINCT FROM OLD.meter OR NEW.meter_kind IS DISTINCT FROM OLD.meter_kind OR NEW.meter_limit IS DISTINCT FROM OLD.meter_limit OR NEW.creation_transaction_id IS DISTINCT FROM OLD.creation_transaction_id OR NEW.version<>OLD.version+1 OR NEW.updated_at<OLD.updated_at THEN
    RAISE EXCEPTION 'pilot usage identity or compare-and-swap version changed' USING ERRCODE='40001';
  END IF;
  SELECT owner_user_id INTO workspace_owner FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot usage workspace disappeared' USING ERRCODE='23514'; END IF;
  SELECT * INTO grant_row FROM billing_pilot_grants WHERE id=NEW.grant_id AND workspace_id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot usage grant scope disappeared' USING ERRCODE='23514'; END IF;

  IF NEW.meter_kind='lifetime' THEN
    IF NEW.opening_header_id IS NOT NULL OR NEW.opening_meter_sequence IS NOT NULL OR NEW.totals_state<>'verified' OR NEW.used IS NULL OR NEW.held IS NULL OR NEW.known_used_lower_bound<>NEW.used OR NEW.known_held_lower_bound<>NEW.held OR NEW.unavailable_reason IS NOT NULL THEN
      RAISE EXCEPTION 'lifetime pilot usage projection is invalid' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.meter_kind<>'capacity' OR NEW.opening_header_id IS NULL OR NEW.opening_meter_sequence IS NULL THEN
    RAISE EXCEPTION 'capacity pilot usage projection has no opening pointer' USING ERRCODE='23514';
  END IF;
  SELECT h.* INTO latest_header FROM billing_pilot_opening_headers h
  WHERE h.grant_id=NEW.grant_id AND EXISTS (SELECT 1 FROM billing_pilot_opening_meter_snapshots s WHERE s.header_id=h.id AND s.meter=NEW.meter)
  ORDER BY h.sequence DESC LIMIT 1;
  IF NOT FOUND OR latest_header.id IS DISTINCT FROM NEW.opening_header_id OR latest_header.sequence IS DISTINCT FROM NEW.opening_meter_sequence OR latest_header.workspace_id IS DISTINCT FROM NEW.workspace_id OR latest_header.policy_version IS DISTINCT FROM grant_row.policy_version OR latest_header.policy_hash IS DISTINCT FROM grant_row.policy_hash THEN
    RAISE EXCEPTION 'pilot usage pointer is not the latest accepted opening header' USING ERRCODE='40001';
  END IF;
  SELECT * INTO snapshot_row FROM billing_pilot_opening_meter_snapshots
  WHERE header_id=NEW.opening_header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter AND header_sequence=NEW.opening_meter_sequence;
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot usage pointer has no matching meter snapshot' USING ERRCODE='23514'; END IF;

  IF OLD.version=1 AND OLD.totals_state='unavailable' AND OLD.used IS NULL AND OLD.held IS NULL AND
     OLD.known_used_lower_bound=0 AND OLD.known_held_lower_bound=0 AND OLD.unavailable_reason='missing_source_binding' AND
     OLD.opening_header_id=NEW.opening_header_id AND OLD.opening_meter_sequence=1 AND
     NEW.opening_header_id=OLD.opening_header_id AND NEW.opening_meter_sequence=OLD.opening_meter_sequence AND
     NEW.version=2 AND grant_row.creation_transaction_id=txid_current() AND
     latest_header.creation_transaction_id=txid_current() AND OLD.creation_transaction_id=txid_current() THEN
    IF latest_header.sequence<>1 OR latest_header.predecessor_id IS NOT NULL OR latest_header.source_kind<>'initial_enrollment' OR
       NEW.totals_state IS DISTINCT FROM snapshot_row.totals_state OR NEW.used IS DISTINCT FROM snapshot_row.used OR
       NEW.held IS DISTINCT FROM snapshot_row.held OR
       NEW.known_used_lower_bound IS DISTINCT FROM snapshot_row.known_used_lower_bound OR
       NEW.known_held_lower_bound IS DISTINCT FROM snapshot_row.known_held_lower_bound OR
       NEW.unavailable_reason IS DISTINCT FROM snapshot_row.reason THEN
      RAISE EXCEPTION 'initial pilot placeholder must exactly match its same-transaction immutable snapshot' USING ERRCODE='23514';
    END IF;
    is_initial_placeholder_transition := true;
  END IF;

  IF NEW.opening_header_id IS DISTINCT FROM OLD.opening_header_id THEN
    IF OLD.opening_header_id IS DISTINCT FROM (
      SELECT s.header_id FROM billing_pilot_opening_meter_snapshots s
      WHERE s.grant_id=NEW.grant_id AND s.workspace_id=NEW.workspace_id AND s.meter=NEW.meter AND s.header_sequence<latest_header.sequence
      ORDER BY s.header_sequence DESC LIMIT 1) OR latest_header.cutover_at IS DISTINCT FROM grant_row.created_at THEN
      RAISE EXCEPTION 'pilot opening pointer does not extend the previous cutover' USING ERRCODE='40001';
    END IF;
    IF NEW.totals_state IS DISTINCT FROM snapshot_row.totals_state OR NEW.used IS DISTINCT FROM snapshot_row.used OR NEW.held IS DISTINCT FROM snapshot_row.held OR NEW.known_used_lower_bound IS DISTINCT FROM snapshot_row.known_used_lower_bound OR NEW.known_held_lower_bound IS DISTINCT FROM snapshot_row.known_held_lower_bound OR NEW.unavailable_reason IS DISTINCT FROM snapshot_row.reason THEN
      RAISE EXCEPTION 'pilot usage reconciliation differs from the immutable snapshot' USING ERRCODE='23514';
    END IF;
  END IF;

  IF NEW.totals_state='verified' AND NOT is_initial_placeholder_transition AND (
    OLD.totals_state IS DISTINCT FROM 'verified' OR
    snapshot_row.totals_state IS DISTINCT FROM 'verified'
  ) AND NEW.opening_header_id IS NOT DISTINCT FROM OLD.opening_header_id THEN
    RAISE EXCEPTION 'unavailable pilot totals require a verified successor snapshot' USING ERRCODE='23514';
  END IF;

  IF NEW.totals_state='verified' THEN
    PERFORM 1 FROM billing_pilot_resource_allocations a
    JOIN billing_pilot_allocation_generations g
      ON g.allocation_id=a.id AND g.generation=a.current_generation AND g.workspace_id=a.workspace_id AND g.grant_id=a.grant_id AND g.meter=a.meter
    WHERE a.grant_id=NEW.grant_id AND a.workspace_id=NEW.workspace_id AND a.meter=NEW.meter
    ORDER BY a.id FOR UPDATE OF a,g;
    SELECT
      coalesce(sum(g.quantity) FILTER (WHERE g.state='used'),0),
      coalesce(sum(g.quantity) FILTER (WHERE g.state='held'),0)
    INTO actual_used,actual_held
    FROM billing_pilot_resource_allocations a
    JOIN billing_pilot_allocation_generations g
      ON g.allocation_id=a.id AND g.generation=a.current_generation AND g.workspace_id=a.workspace_id AND g.grant_id=a.grant_id AND g.meter=a.meter
    WHERE a.grant_id=NEW.grant_id AND a.workspace_id=NEW.workspace_id AND a.meter=NEW.meter;
    IF NEW.meter='storage.bytes' THEN
      PERFORM 1 FROM billing_pilot_generated_output_allocations a
      WHERE a.grant_id=NEW.grant_id AND a.workspace_id=NEW.workspace_id
      ORDER BY a.id FOR UPDATE;
      SELECT actual_used+coalesce(sum(actual_bytes) FILTER (WHERE state='used'),0),
             actual_held+coalesce(sum(requested_bytes) FILTER (WHERE state='held'),0)
        INTO actual_used,actual_held
        FROM billing_pilot_generated_output_allocations
       WHERE grant_id=NEW.grant_id AND workspace_id=NEW.workspace_id;
    END IF;
    IF NEW.used IS DISTINCT FROM actual_used OR NEW.held IS DISTINCT FROM actual_held OR NEW.known_used_lower_bound IS DISTINCT FROM actual_used OR NEW.known_held_lower_bound IS DISTINCT FROM actual_held OR NEW.unavailable_reason IS NOT NULL THEN
      RAISE EXCEPTION 'verified pilot usage differs from current allocation generations' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.totals_state='unavailable' THEN
    IF NEW.used IS NOT NULL OR NEW.held IS NOT NULL OR NEW.unavailable_reason IS NULL THEN
      RAISE EXCEPTION 'unavailable pilot totals cannot be guessed or rewritten' USING ERRCODE='23514';
    END IF;
    IF NEW.opening_header_id IS NOT DISTINCT FROM OLD.opening_header_id THEN
      PERFORM 1 FROM billing_pilot_resource_allocations a
      JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation AND g.workspace_id=a.workspace_id AND g.grant_id=a.grant_id AND g.meter=a.meter
      WHERE a.grant_id=NEW.grant_id AND a.workspace_id=NEW.workspace_id AND a.meter=NEW.meter
      ORDER BY a.id FOR UPDATE OF a,g;
      SELECT coalesce(sum(e.quantity) FILTER (WHERE e.classification='used'),0),
             coalesce(sum(e.quantity) FILTER (WHERE e.classification='held'),0)
      INTO opening_used,opening_held
      FROM billing_pilot_opening_entries e
      JOIN billing_pilot_allocation_generations birth ON birth.opening_header_id=e.header_id AND birth.opening_entry_ordinal=e.entry_ordinal AND birth.workspace_id=e.workspace_id AND birth.grant_id=e.grant_id AND birth.meter=e.meter AND birth.generation=1 AND birth.backing='opening_capacity'
      WHERE e.header_id=NEW.opening_header_id AND e.workspace_id=NEW.workspace_id AND e.grant_id=NEW.grant_id AND e.meter=NEW.meter;
      SELECT coalesce(sum(g.quantity) FILTER (WHERE g.state='used'),0),
             coalesce(sum(g.quantity) FILTER (WHERE g.state='held'),0)
      INTO actual_used,actual_held
      FROM billing_pilot_resource_allocations a
      JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation AND g.workspace_id=a.workspace_id AND g.grant_id=a.grant_id AND g.meter=a.meter
      WHERE a.grant_id=NEW.grant_id AND a.workspace_id=NEW.workspace_id AND a.meter=NEW.meter;
      IF NEW.meter='storage.bytes' THEN
        PERFORM 1 FROM billing_pilot_generated_output_allocations a
        WHERE a.grant_id=NEW.grant_id AND a.workspace_id=NEW.workspace_id
        ORDER BY a.id FOR UPDATE;
        SELECT actual_used+coalesce(sum(actual_bytes) FILTER (WHERE state='used'),0),
               actual_held+coalesce(sum(requested_bytes) FILTER (WHERE state='held'),0)
          INTO actual_used,actual_held
          FROM billing_pilot_generated_output_allocations
         WHERE grant_id=NEW.grant_id AND workspace_id=NEW.workspace_id;
      END IF;
      IF snapshot_row.known_used_lower_bound<opening_used OR snapshot_row.known_held_lower_bound<opening_held OR
         NEW.known_used_lower_bound IS DISTINCT FROM snapshot_row.known_used_lower_bound-opening_used+actual_used OR
         NEW.known_held_lower_bound IS DISTINCT FROM snapshot_row.known_held_lower_bound-opening_held+actual_held OR
         (NOT is_initial_placeholder_transition AND NEW.unavailable_reason IS DISTINCT FROM OLD.unavailable_reason) THEN
        RAISE EXCEPTION 'unavailable pilot projection does not match persisted opening entries and current allocation effects' USING ERRCODE='23514';
      END IF;
    END IF;
  ELSE
    RAISE EXCEPTION 'unknown pilot totals state' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.billing_pilot_validate_opening_entry()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  receipt_ref record;
  receipt_row intelligence_mutation_receipts%ROWTYPE;
  domain_row intelligence_competitors%ROWTYPE;
  header_row billing_pilot_opening_headers%ROWTYPE;
  recovery_snapshot billing_pilot_opening_meter_snapshots%ROWTYPE;
BEGIN
  SELECT * INTO header_row FROM billing_pilot_opening_headers WHERE id=NEW.header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
  IF header_row.provenance->>'protocol'='mvp-current-competitor-v1' THEN
    SELECT * INTO recovery_snapshot FROM billing_pilot_opening_meter_snapshots WHERE header_id=NEW.header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter;
    IF recovery_snapshot.header_id IS NULL OR NEW.entry_ordinal<0 OR NEW.entry_ordinal>=recovery_snapshot.entry_count THEN
      RAISE EXCEPTION 'recovery entry ordinal is outside its immutable snapshot' USING ERRCODE='23514';
    END IF;
  END IF;
  IF jsonb_typeof(NEW.backing_provenance) IS DISTINCT FROM 'object' OR
     (SELECT count(*) FROM jsonb_object_keys(NEW.backing_provenance))<>21 OR
     NOT (NEW.backing_provenance ?& ARRAY['protocol','kind','reason','allocation_id','generation','reservation_id','reservation_operation_id','reservation_line_version','opening_header_id','opening_entry_ordinal','opening_audit_id','current_effect_id','effect_operation_id','effect_audit_id','request_binding_id','domain_receipt_id','domain_operation_id','domain_audit_id','resource_version','backing_state','backing_quantity']) OR
     NEW.backing_provenance->>'protocol' IS DISTINCT FROM 'mvp-opening-backing-v1' OR
     coalesce(NEW.backing_provenance->>'kind','') NOT IN ('precutover_inventory','opening_allocation','pilot_allocation','unavailable','current_inventory') OR
     EXISTS (SELECT 1 FROM jsonb_each(NEW.backing_provenance) j WHERE jsonb_typeof(j.value) NOT IN ('string','null')) THEN
    RAISE EXCEPTION 'opening entry backing provenance is not a closed validated object' USING ERRCODE='23514';
  END IF;
  IF NEW.backing_provenance->>'kind'='unavailable' THEN
    IF NEW.backing_provenance->>'reason' IS NULL OR
       NEW.backing_provenance->>'reason' NOT IN ('missing_source_binding','ambiguous_backing','missing_measurement','unconfirmed_deletion','legacy_quota_mismatch','inventory_limit_exceeded','reconciliation_required','missing_baseline') OR
       EXISTS (SELECT 1 FROM jsonb_each(NEW.backing_provenance) j WHERE j.key NOT IN ('protocol','kind','reason','domain_receipt_id') AND j.value <> 'null'::jsonb) OR
       NEW.classification IS DISTINCT FROM 'unresolved' OR NEW.quantity IS NOT NULL OR
       ((NEW.known_used_lower_bound>0 OR NEW.known_held_lower_bound>0) AND (
         NEW.resource_kind IS NULL OR NEW.resource_id IS NULL OR
         NEW.backing_provenance->>'reason' IS DISTINCT FROM 'reconciliation_required' OR
         NOT (
           (NEW.meter='intelligence.competitors' AND NEW.source_kind='intelligence_competitor' AND NEW.resource_kind='competitor') OR
           (NEW.meter='planning.campaigns' AND NEW.source_kind='planning_campaign' AND NEW.resource_kind='planning_campaign') OR
           (NEW.meter='advertising.campaigns' AND NEW.source_kind='advertising_campaign' AND NEW.resource_kind='advertising_campaign') OR
           (NEW.meter='publishing.connections' AND NEW.source_kind IN ('publishing_account','publishing_oauth_flow') AND NEW.resource_kind='publishing_connection') OR
           (NEW.meter='storage.bytes' AND NEW.source_kind IN ('creative_media','creative_media_effect','creative_job') AND NEW.resource_kind='creative_media')
         )
       )) OR
       NEW.backing_provenance->>'backing_state' IS NOT NULL OR NEW.backing_provenance->>'backing_quantity' IS NOT NULL OR
       (NEW.backing_provenance->>'domain_receipt_id' IS NOT NULL) THEN
      RAISE EXCEPTION 'unavailable opening backing contains unsupported claims' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.backing_provenance->>'kind'='current_inventory' THEN
    SELECT * INTO header_row FROM billing_pilot_opening_headers WHERE id=NEW.header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
    SELECT * INTO domain_row FROM intelligence_competitors WHERE workspace_id=NEW.workspace_id AND id=NEW.source_id;
    IF header_row.id IS NULL OR header_row.provenance->>'protocol' IS DISTINCT FROM 'mvp-current-competitor-v1' OR header_row.creation_transaction_id IS DISTINCT FROM txid_current() OR
       NEW.meter IS DISTINCT FROM 'intelligence.competitors' OR NEW.source_kind IS DISTINCT FROM 'intelligence_competitor' OR NEW.resource_kind IS DISTINCT FROM 'competitor' OR NEW.resource_id IS DISTINCT FROM NEW.source_id OR
       domain_row.id IS NULL OR NEW.source_version IS DISTINCT FROM domain_row.version::text OR NEW.source_fingerprint IS DISTINCT FROM public.billing_pilot_competitor_recovery_source_fingerprint(domain_row) OR
       NEW.classification IS DISTINCT FROM (CASE WHEN domain_row.archived_at IS NULL THEN 'used' ELSE 'released' END) OR
       NEW.quantity IS DISTINCT FROM 1::bigint OR NEW.known_held_lower_bound<>0 OR NEW.known_used_lower_bound IS DISTINCT FROM (CASE WHEN domain_row.archived_at IS NULL THEN 1::bigint ELSE 0::bigint END) OR NEW.known_lower_bound IS DISTINCT FROM NEW.known_used_lower_bound OR
       NEW.backing_provenance->>'backing_state' IS DISTINCT FROM NEW.classification OR NEW.backing_provenance->>'backing_quantity' IS DISTINCT FROM '1' OR
       EXISTS(SELECT 1 FROM jsonb_each(NEW.backing_provenance) j WHERE j.key NOT IN ('protocol','kind','backing_state','backing_quantity') AND j.value <> 'null'::jsonb) THEN
      RAISE EXCEPTION 'current competitor entry does not match its exact observed source' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.backing_provenance->>'kind'='precutover_inventory' THEN
    IF NEW.backing_provenance->>'reason' IS NOT NULL OR
       NEW.resource_id IS NULL OR
       NEW.backing_provenance->>'backing_state' IS DISTINCT FROM (CASE
         WHEN NEW.classification='unresolved' AND NEW.known_used_lower_bound>0 THEN 'used'
         WHEN NEW.classification='unresolved' AND NEW.known_held_lower_bound>0 THEN 'held'
         WHEN NEW.classification='unresolved' THEN NULL
         ELSE NEW.classification
       END) OR
       NEW.backing_provenance->>'backing_quantity' IS DISTINCT FROM (CASE
         WHEN NEW.classification='unresolved' AND NEW.known_used_lower_bound>0 THEN NEW.known_used_lower_bound::text
         WHEN NEW.classification='unresolved' AND NEW.known_held_lower_bound>0 THEN NEW.known_held_lower_bound::text
         WHEN NEW.classification='unresolved' THEN NULL
         ELSE NEW.quantity::text
       END) OR
       NEW.classification NOT IN ('used','held','released') OR
       EXISTS (SELECT 1 FROM jsonb_each(NEW.backing_provenance) j WHERE j.key NOT IN ('protocol','kind','reason','domain_receipt_id','resource_version','backing_state','backing_quantity') AND j.value <> 'null'::jsonb) OR
       (NEW.backing_provenance->>'domain_receipt_id' IS NOT NULL AND (NEW.meter<>'intelligence.competitors' OR NEW.source_kind<>'intelligence_competitor')) THEN
      RAISE EXCEPTION 'precutover inventory backing does not match its observed source row' USING ERRCODE='23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'pilot opening backing kind is not registered for source collection' USING ERRCODE='23514';
  END IF;
  IF NEW.backing_provenance->>'domain_receipt_id' IS NULL AND
     (NEW.backing_provenance->>'resource_version' IS NOT NULL OR NEW.backing_provenance->>'domain_operation_id' IS NOT NULL OR NEW.backing_provenance->>'domain_audit_id' IS NOT NULL) THEN
    RAISE EXCEPTION 'opening entry has source receipt fields without a strict locator' USING ERRCODE='23514';
  END IF;
  IF NEW.backing_provenance->>'domain_receipt_id' IS NOT NULL AND
     (NEW.backing_provenance->>'resource_version' IS NULL OR NEW.backing_provenance->>'domain_operation_id' IS NOT NULL OR NEW.backing_provenance->>'domain_audit_id' IS NOT NULL) THEN
    RAISE EXCEPTION 'opening entry receipt proof fields are incomplete or unsupported' USING ERRCODE='23514';
  END IF;
  IF NEW.classification='unresolved' AND (NEW.known_used_lower_bound>0 OR NEW.known_held_lower_bound>0) AND (
    NEW.resource_kind IS NULL OR NEW.resource_id IS NULL OR
    NEW.backing_provenance->>'kind' IS DISTINCT FROM 'unavailable' OR
    NEW.backing_provenance->>'reason' IS DISTINCT FROM 'reconciliation_required'
  ) THEN
    RAISE EXCEPTION 'unresolved lower bounds require unavailable backing and a scoped source resource' USING ERRCODE='23514';
  END IF;
  IF NEW.backing_provenance->>'domain_receipt_id' IS NOT NULL THEN
    SELECT * INTO receipt_ref
    FROM public.billing_pilot_decode_intelligence_receipt_locator(NEW.backing_provenance->>'domain_receipt_id');
    SELECT * INTO header_row FROM billing_pilot_opening_headers
    WHERE id=NEW.header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
    IF receipt_ref.workspace_id IS NULL OR receipt_ref.workspace_id IS DISTINCT FROM NEW.workspace_id OR
       receipt_ref.actor_id IS DISTINCT FROM header_row.issuer_actor_id OR
       receipt_ref.operation NOT IN ('competitor.create','competitor.archive') OR
       NEW.meter<>'intelligence.competitors' OR NEW.source_kind<>'intelligence_competitor' OR
       NEW.resource_kind<>'competitor' OR NEW.resource_id IS NULL OR NEW.source_id IS DISTINCT FROM NEW.resource_id OR
       NEW.backing_provenance->>'resource_version' IS NULL OR
       NEW.backing_provenance->>'resource_version' IS DISTINCT FROM NEW.source_version OR
       NEW.backing_provenance->>'resource_version' !~ '^[1-9][0-9]{0,15}$' THEN
      RAISE EXCEPTION 'opening Intelligence receipt locator is outside the exact source scope' USING ERRCODE='23514';
    END IF;
    SELECT * INTO receipt_row FROM intelligence_mutation_receipts
    WHERE workspace_id=receipt_ref.workspace_id AND actor_id=receipt_ref.actor_id AND
      operation=receipt_ref.operation AND key=receipt_ref.key;
    SELECT * INTO domain_row FROM intelligence_competitors
    WHERE workspace_id=NEW.workspace_id AND id=NEW.resource_id;
    IF receipt_row.workspace_id IS NULL OR receipt_row.state IS DISTINCT FROM 'committed' OR
       receipt_row.input_digest IS NULL OR receipt_row.expires_at<=now() OR domain_row.id IS NULL OR
       domain_row.version::text IS DISTINCT FROM NEW.source_version OR
       receipt_row.result->>'id' IS DISTINCT FROM NEW.resource_id::text OR
       receipt_row.result->>'version' IS DISTINCT FROM NEW.source_version OR
       (receipt_ref.operation='competitor.create' AND (NEW.classification<>'used' OR domain_row.archived_at IS NOT NULL OR receipt_row.result->>'outcome' IS DISTINCT FROM 'created')) OR
       (receipt_ref.operation='competitor.archive' AND (NEW.classification<>'released' OR domain_row.archived_at IS NULL OR receipt_row.result->>'outcome' IS DISTINCT FROM 'archived')) THEN
      RAISE EXCEPTION 'opening Intelligence receipt locator does not resolve to its exact current resource and operation' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.resource_kind IS NOT NULL AND NEW.resource_id IS NOT NULL AND
     (NEW.known_used_lower_bound>0 OR NEW.known_held_lower_bound>0) AND
     EXISTS (SELECT 1 FROM billing_pilot_opening_entries e
       WHERE e.header_id=NEW.header_id AND e.workspace_id=NEW.workspace_id AND e.grant_id=NEW.grant_id AND e.meter=NEW.meter
         AND e.resource_kind=NEW.resource_kind AND e.resource_id=NEW.resource_id
         AND (e.known_used_lower_bound>0 OR e.known_held_lower_bound>0)) THEN
    RAISE EXCEPTION 'opening manifest duplicates confirmed logical occupancy' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM billing_pilot_opening_meter_snapshots
    WHERE header_id=NEW.header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter) THEN
    RAISE EXCEPTION 'opening entry has no matching tenant snapshot' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.billing_pilot_check_opening_snapshot_completeness()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  target_header uuid;
  recovery_header billing_pilot_opening_headers%ROWTYPE;
  snapshot_row billing_pilot_opening_meter_snapshots%ROWTYPE;
  actual_count integer;
  actual_used bigint;
  actual_held bigint;
  stage_manifest jsonb;
  expected_stages jsonb;
  stage_item jsonb;
  stage_name text;
  stage_count integer;
  all_stages_exhausted boolean;
BEGIN
  IF TG_TABLE_NAME='billing_pilot_opening_headers' THEN
    target_header := NEW.id;
  ELSE
    target_header := NEW.header_id;
  END IF;
  SELECT * INTO recovery_header FROM billing_pilot_opening_headers WHERE id=target_header;
  IF recovery_header.provenance->>'protocol'='mvp-current-competitor-v1' AND TG_TABLE_NAME='billing_pilot_opening_entries' AND TG_OP='INSERT' THEN
    SELECT * INTO snapshot_row FROM billing_pilot_opening_meter_snapshots WHERE header_id=target_header AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter;
    IF snapshot_row.header_id IS NULL OR NEW.entry_ordinal<0 OR NEW.entry_ordinal>=snapshot_row.entry_count THEN
      RAISE EXCEPTION 'recovery entry ordinal is outside its immutable snapshot' USING ERRCODE='23514';
    END IF;
    -- Header, snapshot, and final entry events each validate the complete immutable set.
    IF NEW.entry_ordinal<snapshot_row.entry_count-1 THEN RETURN NULL; END IF;
  END IF;
  IF (SELECT count(*) FROM billing_pilot_opening_meter_snapshots WHERE header_id=target_header)<>(CASE WHEN recovery_header.provenance->>'protocol'='mvp-current-competitor-v1' THEN 1 ELSE 5 END) THEN
    RAISE EXCEPTION 'opening header must contain all five capacity meter snapshots' USING ERRCODE='23514';
  END IF;
  FOR snapshot_row IN SELECT * FROM billing_pilot_opening_meter_snapshots WHERE header_id=target_header LOOP
    IF recovery_header.provenance->>'protocol'='mvp-current-competitor-v1' THEN
      stage_item := recovery_header.provenance->'source_stage_manifest';
      stage_manifest := jsonb_build_array(jsonb_build_object('sourceKind',stage_item->'source_kind','entryCount',stage_item->'entry_count','firstSourceId',stage_item->'first_source_id','lastSourceId',stage_item->'last_source_id','exhausted',stage_item->'exhausted'));
    ELSE
      stage_manifest := recovery_header.provenance->'stage_manifests'->snapshot_row.meter;
    END IF;
    expected_stages := CASE snapshot_row.meter
      WHEN 'intelligence.competitors' THEN '["intelligence_competitor"]'::jsonb
      WHEN 'planning.campaigns' THEN '["planning_campaign"]'::jsonb
      WHEN 'advertising.campaigns' THEN '["advertising_campaign"]'::jsonb
      WHEN 'publishing.connections' THEN '["publishing_account","publishing_oauth_flow"]'::jsonb
      WHEN 'storage.bytes' THEN '["creative_media","creative_media_effect","creative_job"]'::jsonb
      ELSE '[]'::jsonb END;
    IF jsonb_typeof(stage_manifest) IS DISTINCT FROM 'array' OR jsonb_array_length(stage_manifest)<>jsonb_array_length(expected_stages) THEN
      RAISE EXCEPTION 'opening stage manifest has an invalid fixed stage set' USING ERRCODE='23514';
    END IF;
    stage_count := 0;
    all_stages_exhausted := true;
    FOR stage_item IN SELECT value FROM jsonb_array_elements(stage_manifest) LOOP
      stage_name := expected_stages->>stage_count;
      IF jsonb_typeof(stage_item) IS DISTINCT FROM 'object' OR
         (SELECT count(*) FROM jsonb_object_keys(stage_item))<>5 OR
         NOT (stage_item ?& ARRAY['sourceKind','entryCount','firstSourceId','lastSourceId','exhausted']) OR
         stage_item->>'sourceKind' IS DISTINCT FROM stage_name OR
         jsonb_typeof(stage_item->'entryCount') IS DISTINCT FROM 'number' OR
         jsonb_typeof(stage_item->'exhausted') IS DISTINCT FROM 'boolean' OR
         jsonb_typeof(stage_item->'firstSourceId') NOT IN ('string','null') OR
         jsonb_typeof(stage_item->'lastSourceId') NOT IN ('string','null') OR
         (stage_item->>'entryCount')::integer IS DISTINCT FROM (SELECT count(*)::integer FROM billing_pilot_opening_entries WHERE header_id=target_header AND meter=snapshot_row.meter AND source_kind=stage_name) OR
         (stage_item->>'firstSourceId') IS DISTINCT FROM (SELECT source_id::text FROM billing_pilot_opening_entries WHERE header_id=target_header AND meter=snapshot_row.meter AND source_kind=stage_name ORDER BY source_id LIMIT 1) OR
         (stage_item->>'lastSourceId') IS DISTINCT FROM (SELECT source_id::text FROM billing_pilot_opening_entries WHERE header_id=target_header AND meter=snapshot_row.meter AND source_kind=stage_name ORDER BY source_id DESC LIMIT 1) THEN
        RAISE EXCEPTION 'opening stage manifest differs from persisted entries' USING ERRCODE='23514';
      END IF;
      IF stage_item->'exhausted' IS DISTINCT FROM 'true'::jsonb THEN
        all_stages_exhausted := false;
      END IF;
      stage_count := stage_count + 1;
    END LOOP;
    SELECT count(*)::integer,
      coalesce(sum(known_used_lower_bound),0),
      coalesce(sum(known_held_lower_bound),0)
    INTO actual_count,actual_used,actual_held
    FROM billing_pilot_opening_entries WHERE header_id=snapshot_row.header_id AND meter=snapshot_row.meter;
    IF actual_count>0 AND ((SELECT min(entry_ordinal) FROM billing_pilot_opening_entries WHERE header_id=snapshot_row.header_id AND meter=snapshot_row.meter)<>0 OR (SELECT max(entry_ordinal) FROM billing_pilot_opening_entries WHERE header_id=snapshot_row.header_id AND meter=snapshot_row.meter)<>actual_count-1) THEN
      RAISE EXCEPTION 'opening entry ordinals are not a continuous prefix' USING ERRCODE='23514';
    END IF;
    IF EXISTS (SELECT 1 FROM billing_pilot_opening_entries e WHERE e.header_id=snapshot_row.header_id AND e.meter=snapshot_row.meter AND e.backing_hash IS DISTINCT FROM public.billing_pilot_entry_backing_hash(e)) THEN
      RAISE EXCEPTION 'opening entry complete-field backing hash mismatch' USING ERRCODE='23514';
    END IF;
    IF actual_count<>snapshot_row.entry_count OR public.billing_pilot_entry_manifest_hash(snapshot_row.header_id,snapshot_row.meter)<>snapshot_row.entry_hash OR public.billing_pilot_source_summary_hash(snapshot_row.header_id,snapshot_row.meter)<>snapshot_row.source_summary_hash THEN
      RAISE EXCEPTION 'opening snapshot entry count or hash mismatch' USING ERRCODE='23514';
    END IF;
    IF snapshot_row.totals_state='verified' AND (NOT all_stages_exhausted OR EXISTS (SELECT 1 FROM billing_pilot_opening_entries e WHERE e.header_id=snapshot_row.header_id AND e.meter=snapshot_row.meter AND e.classification='unresolved') OR snapshot_row.used<>actual_used OR snapshot_row.held<>actual_held OR snapshot_row.known_used_lower_bound<>actual_used OR snapshot_row.known_held_lower_bound<>actual_held) THEN
      RAISE EXCEPTION 'verified opening snapshot totals do not match entries' USING ERRCODE='23514';
    END IF;
    IF snapshot_row.totals_state='unavailable' AND (snapshot_row.known_used_lower_bound<>actual_used OR snapshot_row.known_held_lower_bound<>actual_held) THEN
      RAISE EXCEPTION 'unavailable opening lower bounds differ from per-entry confirmed components' USING ERRCODE='23514';
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM billing_pilot_opening_entries e
      WHERE e.header_id=target_header AND e.classification IN ('used','held')
      AND EXISTS (SELECT 1 FROM billing_pilot_opening_entries e2 WHERE e2.header_id=e.header_id AND e2.meter=e.meter AND e2.entry_ordinal<>e.entry_ordinal AND e2.classification IN ('used','held') AND e2.resource_kind=e.resource_kind AND e2.resource_id=e.resource_id))>0 THEN
    RAISE EXCEPTION 'opening manifest contains duplicate counted logical resources' USING ERRCODE='23514';
  END IF;
  IF EXISTS (SELECT 1 FROM billing_pilot_opening_entries e JOIN billing_pilot_opening_entries e2
      ON e2.header_id=e.header_id AND e2.meter=e.meter AND e2.entry_ordinal>e.entry_ordinal
      AND e2.resource_kind=e.resource_kind AND e2.resource_id=e.resource_id
      WHERE e.header_id=target_header AND e.resource_id IS NOT NULL
      AND (e.known_used_lower_bound>0 OR e.known_held_lower_bound>0)
      AND (e2.known_used_lower_bound>0 OR e2.known_held_lower_bound>0)) THEN
    RAISE EXCEPTION 'opening manifest duplicates confirmed logical occupancy' USING ERRCODE='23514';
  END IF;
  IF recovery_header.provenance->>'protocol'='mvp-current-competitor-v1' THEN
    SELECT * INTO snapshot_row FROM billing_pilot_opening_meter_snapshots WHERE header_id=target_header AND meter='intelligence.competitors';
    stage_item := recovery_header.provenance->'source_stage_manifest';
    IF snapshot_row.header_id IS NULL OR snapshot_row.totals_state IS DISTINCT FROM 'verified' OR snapshot_row.reason IS NOT NULL OR snapshot_row.held IS DISTINCT FROM 0::bigint OR snapshot_row.collector_version IS DISTINCT FROM recovery_header.collector_version OR
       jsonb_typeof(stage_item) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(stage_item))<>5 OR NOT(stage_item ?& ARRAY['source_kind','entry_count','first_source_id','last_source_id','exhausted']) OR
       (recovery_header.provenance->>'active_competitors')::bigint IS DISTINCT FROM snapshot_row.used OR
       (recovery_header.provenance->>'archived_competitors')::bigint IS DISTINCT FROM snapshot_row.entry_count-snapshot_row.used OR
       snapshot_row.entry_count>10000 OR snapshot_row.entry_count IS DISTINCT FROM (SELECT count(*) FROM intelligence_competitors WHERE workspace_id=recovery_header.workspace_id) OR
       EXISTS(SELECT 1 FROM intelligence_competitors c WHERE c.workspace_id=recovery_header.workspace_id AND NOT EXISTS(
         SELECT 1 FROM billing_pilot_opening_entries e WHERE e.header_id=target_header AND e.meter='intelligence.competitors' AND e.source_id=c.id AND e.resource_id=c.id AND e.source_kind='intelligence_competitor' AND e.resource_kind='competitor' AND e.source_version=c.version::text AND e.source_fingerprint=public.billing_pilot_competitor_recovery_source_fingerprint(c) AND e.classification=CASE WHEN c.archived_at IS NULL THEN 'used' ELSE 'released' END AND e.backing_provenance->>'kind'='current_inventory'
       )) OR
       EXISTS(SELECT 1 FROM billing_pilot_opening_entries e WHERE e.header_id=target_header AND (e.meter<>'intelligence.competitors' OR e.backing_provenance->>'kind' IS DISTINCT FROM 'current_inventory')) THEN
      RAISE EXCEPTION 'competitor recovery manifest is not the complete current inventory' USING ERRCODE='23514';
    END IF;
    IF (SELECT count(*) FROM billing_pilot_resource_allocations a WHERE a.grant_id=recovery_header.grant_id AND a.meter='intelligence.competitors') IS DISTINCT FROM snapshot_row.used OR
       EXISTS(SELECT 1 FROM billing_pilot_opening_entries e WHERE e.header_id=target_header AND e.classification='used' AND NOT EXISTS(
         SELECT 1 FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation
         WHERE a.grant_id=e.grant_id AND a.workspace_id=e.workspace_id AND a.meter=e.meter AND a.resource_kind='competitor' AND a.resource_id=e.resource_id AND a.producer='intelligence' AND a.current_generation=1 AND a.row_version=1 AND
          g.workspace_id=e.workspace_id AND g.grant_id=e.grant_id AND g.meter=e.meter AND g.backing='opening_capacity' AND g.opening_header_id=e.header_id AND g.opening_entry_ordinal=e.entry_ordinal AND g.reservation_id IS NULL AND g.birth_operation_id=e.header_id AND g.state='used' AND g.quantity=1 AND g.row_version=1 AND g.current_effect_id IS NULL
       )) OR EXISTS(SELECT 1 FROM billing_pilot_opening_entries e JOIN billing_pilot_allocation_generations g ON g.opening_header_id=e.header_id AND g.opening_entry_ordinal=e.entry_ordinal AND g.meter=e.meter WHERE e.header_id=target_header AND e.classification='released') OR
       NOT EXISTS(SELECT 1 FROM billing_pilot_usage u WHERE u.grant_id=recovery_header.grant_id AND u.workspace_id=recovery_header.workspace_id AND u.meter='intelligence.competitors' AND u.opening_header_id=target_header AND u.opening_meter_sequence=recovery_header.sequence AND u.totals_state='verified' AND u.used=snapshot_row.used AND u.held=0 AND u.known_used_lower_bound=snapshot_row.used AND u.known_held_lower_bound=0 AND u.unavailable_reason IS NULL) THEN
      RAISE EXCEPTION 'competitor recovery allocations and projection are incomplete' USING ERRCODE='23514';
    END IF;
  END IF;
  IF public.billing_pilot_inventory_manifest_hash(target_header)<>(SELECT inventory_hash FROM billing_pilot_opening_headers WHERE id=target_header) THEN
    RAISE EXCEPTION 'opening inventory hash mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.billing_pilot_validate_generation_birth()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  allocation_row billing_pilot_resource_allocations%ROWTYPE;
  entry_row billing_pilot_opening_entries%ROWTYPE;
  header_row billing_pilot_opening_headers%ROWTYPE;
  reservation_row billing_pilot_reservations%ROWTYPE;
  line_row billing_pilot_reservation_lines%ROWTYPE;
  prior_generation_state varchar(16);
BEGIN
  PERFORM id FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot allocation workspace is missing' USING ERRCODE='23514'; END IF;
  PERFORM id FROM billing_pilot_grants WHERE id=NEW.grant_id AND workspace_id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot allocation grant is missing' USING ERRCODE='23514'; END IF;
  SELECT * INTO allocation_row FROM billing_pilot_resource_allocations
  WHERE id=NEW.allocation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot allocation generation has no allocation' USING ERRCODE='23514'; END IF;
  IF NEW.generation=1 AND NEW.row_version=1 AND NEW.current_effect_id IS NULL THEN
    IF allocation_row.current_generation<>1 OR allocation_row.row_version<>1 THEN
      RAISE EXCEPTION 'initial allocation generation is not current' USING ERRCODE='23514';
    END IF;
    IF NEW.backing='opening_capacity' THEN
      SELECT * INTO entry_row FROM billing_pilot_opening_entries WHERE header_id=NEW.opening_header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter AND entry_ordinal=NEW.opening_entry_ordinal;
      SELECT * INTO header_row FROM billing_pilot_opening_headers WHERE id=NEW.opening_header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
      IF header_row.provenance->>'protocol'='mvp-current-competitor-v1' AND (NEW.meter<>'intelligence.competitors' OR entry_row.classification IS DISTINCT FROM 'used' OR NEW.generation<>1 OR NEW.reservation_id IS NOT NULL) THEN
        RAISE EXCEPTION 'recovery birth must be an active competitor opening allocation' USING ERRCODE='23514';
      END IF;
      IF NOT FOUND OR entry_row.classification NOT IN ('used','held','released') OR entry_row.resource_id<>allocation_row.resource_id OR entry_row.resource_kind<>allocation_row.resource_kind OR NEW.quantity<>entry_row.quantity OR NEW.state<>entry_row.classification OR NEW.birth_operation_id<>header_row.id THEN
        RAISE EXCEPTION 'opening allocation generation does not match counted opening entry' USING ERRCODE='23514';
      END IF;
    ELSE
      SELECT * INTO reservation_row FROM billing_pilot_reservations WHERE id=NEW.reservation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
      SELECT * INTO line_row FROM billing_pilot_reservation_lines WHERE reservation_id=NEW.reservation_id AND workspace_id=NEW.workspace_id AND meter=NEW.meter;
      IF NOT FOUND OR reservation_row.producer<>allocation_row.producer OR reservation_row.operation_id<>NEW.birth_operation_id OR line_row.requested<>NEW.quantity OR line_row.held<>NEW.quantity OR NEW.state<>'held' OR reservation_row.job_or_resource_id<>allocation_row.resource_id::text THEN
        RAISE EXCEPTION 'pilot reservation allocation birth proof mismatch' USING ERRCODE='23514';
      END IF;
    END IF;
  ELSE
    SELECT state INTO prior_generation_state FROM billing_pilot_allocation_generations
    WHERE allocation_id=NEW.allocation_id AND generation=NEW.generation-1
      AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter;
    IF NEW.generation<2 OR NEW.row_version<>1 OR NEW.current_effect_id IS NOT NULL OR allocation_row.current_generation<>NEW.generation OR allocation_row.row_version<>NEW.generation OR prior_generation_state IS DISTINCT FROM 'released' OR NEW.backing<>'pilot_reservation' THEN
      RAISE EXCEPTION 'successor allocation generation lacks its released predecessor and reservation backing' USING ERRCODE='23514';
    END IF;
    SELECT * INTO reservation_row FROM billing_pilot_reservations WHERE id=NEW.reservation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
    SELECT * INTO line_row FROM billing_pilot_reservation_lines WHERE reservation_id=NEW.reservation_id AND workspace_id=NEW.workspace_id AND meter=NEW.meter;
    IF NOT FOUND OR reservation_row.producer<>allocation_row.producer OR reservation_row.operation_id<>NEW.birth_operation_id OR line_row.requested<>NEW.quantity OR line_row.held<>NEW.quantity OR NEW.state<>'held' OR reservation_row.job_or_resource_id<>allocation_row.resource_id::text THEN
      RAISE EXCEPTION 'successor allocation generation has no exact held reservation line' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.billing_pilot_validate_capacity_effect()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  allocation_row billing_pilot_resource_allocations%ROWTYPE;
  generation_row billing_pilot_allocation_generations%ROWTYPE;
  prior_effect billing_pilot_capacity_effects%ROWTYPE;
  prior_binding billing_pilot_capacity_request_bindings%ROWTYPE;
  prior_audit identity_audit_events%ROWTYPE;
  audit_row identity_audit_events%ROWTYPE;
  domain_row intelligence_competitors%ROWTYPE;
  receipt_row intelligence_mutation_receipts%ROWTYPE;
  workspace_owner uuid;
  expected_action text;
  expected_target text;
  proof jsonb;
  proof_hash text;
BEGIN
  SELECT owner_user_id INTO workspace_owner FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND OR workspace_owner IS DISTINCT FROM NEW.actor_id THEN
    RAISE EXCEPTION 'pilot capacity effect actor is not the locked workspace owner' USING ERRCODE='23514';
  END IF;
  PERFORM id FROM billing_pilot_grants WHERE id=NEW.grant_id AND workspace_id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot capacity effect grant is missing' USING ERRCODE='23514'; END IF;
  SELECT * INTO allocation_row FROM billing_pilot_resource_allocations WHERE id=NEW.allocation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter FOR UPDATE;
  SELECT * INTO generation_row FROM billing_pilot_allocation_generations WHERE allocation_id=NEW.allocation_id AND generation=NEW.generation AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter FOR UPDATE;
  IF allocation_row.id IS NULL OR generation_row.allocation_id IS NULL OR allocation_row.producer IS DISTINCT FROM NEW.producer OR generation_row.state IS DISTINCT FROM NEW.before_state THEN
    RAISE EXCEPTION 'pilot effect does not match current allocation generation' USING ERRCODE='23514';
  END IF;
  IF right(NEW.domain_operation, length('.'||NEW.effect)) IS DISTINCT FROM '.'||NEW.effect THEN
    RAISE EXCEPTION 'pilot effect does not match domain operation' USING ERRCODE='23514';
  END IF;
  IF NEW.effect IN ('create','restore') THEN
    IF generation_row.current_effect_id IS NOT NULL OR generation_row.state IS DISTINCT FROM 'held' OR NEW.before_state IS DISTINCT FROM 'held' OR NEW.after_state IS DISTINCT FROM 'used' THEN
      RAISE EXCEPTION 'pilot create or restore lacks a new held generation' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.effect='archive' THEN
    IF generation_row.current_effect_id IS NULL THEN
      IF generation_row.backing IS DISTINCT FROM 'opening_capacity' OR generation_row.state IS DISTINCT FROM 'used' OR NEW.previous_resource_version IS NULL OR NEW.current_resource_version<>NEW.previous_resource_version+1 THEN
        RAISE EXCEPTION 'pilot archive effect lacks a bound predecessor version' USING ERRCODE='23514';
      END IF;
      IF EXISTS(SELECT 1 FROM billing_pilot_opening_headers h WHERE h.id=generation_row.opening_header_id AND h.provenance->>'protocol'='mvp-current-competitor-v1') AND NOT EXISTS(
        SELECT 1 FROM billing_pilot_opening_entries e WHERE e.header_id=generation_row.opening_header_id AND e.entry_ordinal=generation_row.opening_entry_ordinal AND e.workspace_id=NEW.workspace_id AND e.grant_id=NEW.grant_id AND e.meter=NEW.meter AND e.resource_id=allocation_row.resource_id AND e.classification='used' AND e.backing_provenance->>'kind'='current_inventory' AND e.source_version::bigint<=NEW.previous_resource_version
      ) THEN
        RAISE EXCEPTION 'competitor archive predates its recovery observation' USING ERRCODE='23514';
      END IF;
    ELSE
      SELECT * INTO prior_effect FROM billing_pilot_capacity_effects
      WHERE id=generation_row.current_effect_id AND allocation_id=NEW.allocation_id AND generation=NEW.generation AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter;
      IF NEW.producer='intelligence' AND NEW.meter='intelligence.competitors' AND NEW.domain_operation='intelligence.competitor.archive' THEN
        IF prior_effect.id IS NULL OR prior_effect.effect IS DISTINCT FROM 'create' OR prior_effect.domain_operation IS DISTINCT FROM 'intelligence.competitor.create' OR prior_effect.after_state IS DISTINCT FROM 'used' OR prior_effect.before_state IS DISTINCT FROM 'held' OR prior_effect.previous_resource_version IS NOT NULL OR prior_effect.current_resource_version<>1 OR prior_effect.units<>1 OR NEW.previous_resource_version IS NULL OR prior_effect.current_resource_version>NEW.previous_resource_version THEN
          RAISE EXCEPTION 'pilot competitor archive does not extend its immutable used create lineage' USING ERRCODE='23514';
        END IF;
        SELECT * INTO prior_binding FROM billing_pilot_capacity_request_bindings
        WHERE effect_id=prior_effect.id AND allocation_id=NEW.allocation_id AND generation=NEW.generation
          AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND actor_id=prior_effect.actor_id
          AND domain_operation='intelligence.competitor.create' AND request_key=prior_effect.request_key
          AND request_digest=prior_effect.request_digest AND resource_id=allocation_row.resource_id
          AND operation_id=prior_effect.operation_id AND audit_id=prior_effect.audit_id AND state='committed';
        SELECT * INTO prior_audit FROM identity_audit_events WHERE id=prior_effect.audit_id;
        IF prior_binding.id IS NULL OR prior_audit.id IS NULL OR prior_audit.workspace_id IS DISTINCT FROM NEW.workspace_id OR prior_audit.actor_user_id IS DISTINCT FROM prior_effect.actor_id OR prior_audit.actor_kind IS DISTINCT FROM 'user' OR prior_audit.action IS DISTINCT FROM 'intelligence.competitor.created' OR prior_audit.target_type IS DISTINCT FROM 'competitor' OR prior_audit.target_id IS DISTINCT FROM allocation_row.resource_id::text OR prior_audit.metadata IS DISTINCT FROM jsonb_build_object('outcome','created') THEN
          RAISE EXCEPTION 'pilot competitor archive create predecessor lacks its permanent request and audit lineage' USING ERRCODE='23514';
        END IF;
      ELSIF prior_effect.id IS NULL OR prior_effect.after_state IS DISTINCT FROM 'used' OR prior_effect.current_resource_version IS DISTINCT FROM NEW.previous_resource_version THEN
        RAISE EXCEPTION 'pilot archive effect does not extend the current used effect' USING ERRCODE='23514';
      END IF;
    END IF;
    IF NEW.before_state IS DISTINCT FROM 'used' OR NEW.after_state IS DISTINCT FROM 'released' THEN
      RAISE EXCEPTION 'pilot archive effect does not extend the current used effect' USING ERRCODE='23514';
    END IF;
  END IF;
  expected_target := CASE allocation_row.resource_kind WHEN 'competitor' THEN 'competitor' WHEN 'planning_campaign' THEN 'campaign' WHEN 'advertising_campaign' THEN 'advertising_campaign' ELSE 'resource' END;
  SELECT * INTO audit_row FROM identity_audit_events WHERE id=NEW.audit_id;
  expected_action := CASE NEW.domain_operation
    WHEN 'intelligence.competitor.create' THEN 'intelligence.competitor.created'
    WHEN 'intelligence.competitor.archive' THEN 'intelligence.competitor.archived'
    WHEN 'intelligence.competitor.restore' THEN 'intelligence.competitor.restored'
    WHEN 'planning.campaign.create' THEN 'campaign.created'
    WHEN 'planning.campaign.archive' THEN 'campaign.archived'
    WHEN 'planning.campaign.restore' THEN 'campaign.restored'
    WHEN 'advertising.campaign.create' THEN 'advertising_campaign.created'
    WHEN 'advertising.campaign.archive' THEN 'advertising_campaign.archived'
    WHEN 'advertising.campaign.restore' THEN 'advertising_campaign.restored'
    ELSE NULL END;
  IF audit_row.id IS NULL OR audit_row.workspace_id IS DISTINCT FROM NEW.workspace_id OR audit_row.actor_user_id IS DISTINCT FROM NEW.actor_id OR audit_row.action IS DISTINCT FROM expected_action OR audit_row.target_type IS DISTINCT FROM expected_target OR audit_row.target_id IS DISTINCT FROM allocation_row.resource_id::text THEN
    RAISE EXCEPTION 'pilot capacity effect audit does not identify its exact domain transition' USING ERRCODE='23514';
  END IF;
  IF NEW.producer IS DISTINCT FROM 'intelligence' OR NEW.meter IS DISTINCT FROM 'intelligence.competitors' OR NEW.domain_operation='intelligence.competitor.restore' THEN
    RAISE EXCEPTION 'pilot owner effect has no registered current-owner verifier' USING ERRCODE='23514';
  END IF;
  SELECT * INTO domain_row FROM intelligence_competitors WHERE workspace_id=NEW.workspace_id AND id=allocation_row.resource_id FOR UPDATE;
  SELECT * INTO receipt_row FROM intelligence_mutation_receipts
  WHERE workspace_id=NEW.workspace_id AND actor_id=NEW.actor_id
    AND operation=replace(NEW.domain_operation,'intelligence.','') AND key=NEW.request_key
  FOR UPDATE;
  IF domain_row.id IS NULL OR domain_row.version IS DISTINCT FROM NEW.current_resource_version OR receipt_row.state IS DISTINCT FROM 'committed' OR receipt_row.input_digest IS DISTINCT FROM NEW.request_digest OR receipt_row.result->>'id' IS DISTINCT FROM domain_row.id::text OR (receipt_row.result->>'version')::integer IS DISTINCT FROM NEW.current_resource_version OR receipt_row.expires_at<=now() THEN
    RAISE EXCEPTION 'pilot owner effect lacks current Intelligence resource and receipt proof' USING ERRCODE='23514';
  END IF;
  IF NEW.effect='create' AND (NEW.previous_resource_version IS NOT NULL OR NEW.current_resource_version<>1 OR domain_row.archived_at IS NOT NULL OR receipt_row.result->>'outcome' IS DISTINCT FROM 'created') THEN
    RAISE EXCEPTION 'pilot competitor create proof does not match its new active resource' USING ERRCODE='23514';
  ELSIF NEW.effect='archive' AND (NEW.previous_resource_version IS NULL OR NEW.current_resource_version<>NEW.previous_resource_version+1 OR domain_row.archived_at IS NULL OR receipt_row.result->>'outcome' IS DISTINCT FROM 'archived') THEN
    RAISE EXCEPTION 'pilot competitor archive proof does not match its archived resource' USING ERRCODE='23514';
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
