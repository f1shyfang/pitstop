ALTER TABLE identity_operations DROP CONSTRAINT identity_operations_purpose_check;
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
