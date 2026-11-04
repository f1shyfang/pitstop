-- Generated-output capacity admission on the existing storage.bytes meter.
-- Hold-only: terminal effects and production generation remain unavailable.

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
--> statement-breakpoint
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
--> statement-breakpoint
ALTER TABLE billing_pilot_generated_output_allocations
  ADD CONSTRAINT billing_pilot_generated_output_current_effect_fk
  FOREIGN KEY(id,current_effect_id)
  REFERENCES billing_pilot_generated_output_effects(allocation_id,id)
  ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
CREATE FUNCTION public.billing_pilot_generated_output_reject_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Pilot generated-output effects are append-only' USING ERRCODE='55000';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER billing_pilot_generated_output_effects_immutable
  BEFORE UPDATE OR DELETE ON billing_pilot_generated_output_effects
  FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_generated_output_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER billing_pilot_generated_output_effects_no_truncate
  BEFORE TRUNCATE ON billing_pilot_generated_output_effects
  FOR EACH STATEMENT EXECUTE FUNCTION public.billing_pilot_reject_truncate();
--> statement-breakpoint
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
--> statement-breakpoint
CREATE TRIGGER billing_pilot_generated_output_effects_insert_guard
  BEFORE INSERT ON billing_pilot_generated_output_effects
  FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_generated_output_validate_transition();
--> statement-breakpoint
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
--> statement-breakpoint
CREATE TRIGGER billing_pilot_generated_output_allocations_guard
  BEFORE UPDATE OR DELETE ON billing_pilot_generated_output_allocations
  FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_generated_output_guard_allocation();
--> statement-breakpoint
CREATE TRIGGER billing_pilot_generated_output_allocations_no_truncate
  BEFORE TRUNCATE ON billing_pilot_generated_output_allocations
  FOR EACH STATEMENT EXECUTE FUNCTION public.billing_pilot_reject_truncate();
--> statement-breakpoint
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
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER billing_pilot_generated_output_projection_complete
  AFTER INSERT OR UPDATE ON billing_pilot_generated_output_allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public.billing_pilot_generated_output_projection_complete();
--> statement-breakpoint
-- Conservation guards are replaced after the additive tables exist.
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
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.billing_pilot_storage_generation_complete()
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
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.billing_pilot_storage_line_complete()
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
--> statement-breakpoint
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
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER billing_pilot_generated_output_job_projection_complete
  AFTER INSERT OR UPDATE ON creative_jobs
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public.billing_pilot_generated_output_job_projection_complete();
