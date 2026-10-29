CREATE TABLE billing_pilot_policies (
  policy_version varchar(80) PRIMARY KEY,
  policy_hash varchar(64) NOT NULL,
  policy_document jsonb NOT NULL,
  installed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_pilot_policies_hash_check CHECK (policy_hash ~ '^[0-9a-f]{64}$')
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
  CONSTRAINT billing_pilot_grants_id_workspace_issuer_unique UNIQUE (id, workspace_id, issued_by),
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
  used bigint NOT NULL DEFAULT 0,
  held bigint NOT NULL DEFAULT 0,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_pilot_usage_pk PRIMARY KEY (grant_id, meter),
  CONSTRAINT billing_pilot_usage_tenant_fk FOREIGN KEY (grant_id, workspace_id)
    REFERENCES billing_pilot_grants(id, workspace_id) ON DELETE RESTRICT,
  CONSTRAINT billing_pilot_usage_meter_check CHECK (meter IN (
    'creative.static', 'creative.video', 'intelligence.research', 'intelligence.competitors',
    'planning.relay', 'storage.bytes', 'publishing.connections', 'publishing.posts',
    'planning.campaigns', 'advertising.campaigns'
  )),
  CONSTRAINT billing_pilot_usage_kind_check CHECK (meter_kind IN ('lifetime', 'capacity')),
  CONSTRAINT billing_pilot_usage_bounds_check CHECK (
    meter_limit >= 0 AND used >= 0 AND held >= 0 AND used + held <= meter_limit AND version >= 1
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
