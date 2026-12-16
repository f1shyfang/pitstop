-- Add one Planning-only successor to an existing grant with an unobserved inventory.
CREATE FUNCTION planning_pilot_is_recovery(hid uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT FROM billing_pilot_opening_headers
    WHERE id=hid AND provenance->>'protocol'='mvp-current-planning-campaigns-v1')
$$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_recovery_backing(classification text)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object(
    'protocol','mvp-opening-backing-v1','kind','current_inventory','reason',NULL,
    'allocation_id',NULL,'generation',NULL,'reservation_id',NULL,'reservation_operation_id',NULL,
    'reservation_line_version',NULL,'opening_header_id',NULL,'opening_entry_ordinal',NULL,'opening_audit_id',NULL,
    'current_effect_id',NULL,'effect_operation_id',NULL,'effect_audit_id',NULL,'request_binding_id',NULL,
    'domain_receipt_id',NULL,'domain_operation_id',NULL,'domain_audit_id',NULL,'resource_version',NULL,
    'backing_state',classification,'backing_quantity','1')
$$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_validate_recovery_header() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  g billing_pilot_grants%ROWTYPE;
  u billing_pilot_usage%ROWTYPE;
  initial billing_pilot_opening_meter_snapshots%ROWTYPE;
  prior billing_pilot_opening_headers%ROWTYPE;
  audit identity_audit_events%ROWTYPE;
BEGIN
  PERFORM id FROM identity_workspaces WHERE id=NEW.workspace_id AND owner_user_id=NEW.issuer_actor_id FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (
    SELECT FROM identity_memberships WHERE workspace_id=NEW.workspace_id AND user_id=NEW.issuer_actor_id
  ) THEN
    RAISE EXCEPTION 'Planning baseline recovery requires a current workspace owner' USING ERRCODE='23514';
  END IF;
  SELECT * INTO g FROM billing_pilot_grants WHERE id=NEW.grant_id AND workspace_id=NEW.workspace_id FOR UPDATE;
  SELECT * INTO u FROM billing_pilot_usage WHERE grant_id=g.id AND workspace_id=g.workspace_id AND meter='planning.campaigns' FOR UPDATE;
  SELECT * INTO initial FROM billing_pilot_opening_meter_snapshots
    WHERE header_id=u.opening_header_id AND grant_id=g.id AND workspace_id=g.workspace_id AND meter='planning.campaigns';
  SELECT * INTO prior FROM billing_pilot_opening_headers WHERE grant_id=g.id ORDER BY sequence DESC LIMIT 1;
  SELECT * INTO audit FROM identity_audit_events WHERE id=NEW.audit_id AND xmin=pg_current_xact_id()::xid;

  IF g.id IS NULL OR g.state<>'active' OR NEW.creation_transaction_id<>txid_current()
    OR u.grant_id IS NULL OR u.opening_meter_sequence<>1 OR u.totals_state<>'unavailable'
    OR u.unavailable_reason IS DISTINCT FROM 'missing_source_binding' OR u.known_used_lower_bound<>0 OR u.known_held_lower_bound<>0
    OR initial.header_id IS NULL OR initial.header_sequence<>1 OR initial.totals_state<>'unavailable'
    OR initial.reason IS DISTINCT FROM 'missing_source_binding' OR initial.entry_count<>0
    OR EXISTS (SELECT FROM billing_pilot_resource_allocations WHERE grant_id=g.id AND meter='planning.campaigns')
    OR EXISTS (SELECT FROM billing_pilot_reservations r JOIN billing_pilot_reservation_lines l ON l.reservation_id=r.id
      WHERE r.grant_id=g.id AND l.meter='planning.campaigns')
    OR prior.id IS NULL OR NEW.predecessor_id IS DISTINCT FROM prior.id OR NEW.sequence<>prior.sequence+1
    OR NEW.cutover_at<>g.created_at OR NEW.cutover_at<>prior.cutover_at
    OR NEW.captured_at<NEW.cutover_at OR NEW.captured_at>clock_timestamp()
    OR NEW.source_kind<>'reconciliation' OR NEW.recovery_operation_id IS NOT NULL
    OR NEW.policy_version<>g.policy_version OR NEW.policy_hash<>g.policy_hash
    OR NEW.collector_version<>'planning.campaigns.current.v1'
    OR NEW.collector_source_hash<>planning_pilot_recovery_source_hash()
    OR COALESCE(NEW.provenance->>'operation_id','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    OR NEW.provenance IS DISTINCT FROM jsonb_build_object(
      'protocol','mvp-current-planning-campaigns-v1','original_header_id',initial.header_id,
      'operation_id',NEW.provenance->>'operation_id')
    OR audit.id IS NULL OR audit.workspace_id IS DISTINCT FROM NEW.workspace_id
    OR audit.actor_user_id IS DISTINCT FROM NEW.issuer_actor_id OR audit.actor_kind<>'user'
    OR audit.action<>'billing.pilot.opening_recorded' OR audit.target_type<>'pilot_grant' OR audit.target_id<>g.id::text
    OR audit.metadata IS DISTINCT FROM jsonb_build_object('sequence',NEW.sequence,'opening_id',NEW.id) THEN
    RAISE EXCEPTION 'Planning recovery header lacks the original unavailable baseline, owner or audit' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_validate_recovery_child() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h billing_pilot_opening_headers%ROWTYPE;
BEGIN
  SELECT * INTO h FROM billing_pilot_opening_headers WHERE id=NEW.header_id;
  IF h.creation_transaction_id IS DISTINCT FROM txid_current() OR NEW.meter<>'planning.campaigns'
    OR NEW.workspace_id<>h.workspace_id OR NEW.grant_id<>h.grant_id THEN
    RAISE EXCEPTION 'Planning recovery child is outside its original transaction and meter' USING ERRCODE='23514';
  END IF;
  IF TG_TABLE_NAME='billing_pilot_opening_entries' THEN
    IF NEW.backing_provenance IS DISTINCT FROM planning_pilot_recovery_backing(NEW.classification)
      OR NEW.classification NOT IN ('used','released')
      OR NEW.backing_hash IS DISTINCT FROM public.billing_pilot_entry_backing_hash(NEW::billing_pilot_opening_entries) THEN
      RAISE EXCEPTION 'Planning recovery entry is missing its current inventory proof' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_require_recovery_complete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s billing_pilot_opening_meter_snapshots%ROWTYPE;
  counted integer;
  active bigint;
BEGIN
  SELECT * INTO s FROM billing_pilot_opening_meter_snapshots WHERE header_id=NEW.id AND meter='planning.campaigns';
  SELECT count(*)::integer, count(*) FILTER (WHERE classification='used') INTO counted,active
    FROM billing_pilot_opening_entries WHERE header_id=NEW.id AND meter='planning.campaigns';
  IF s.header_id IS NULL OR s.collector_version<>NEW.collector_version OR s.totals_state<>'verified'
    OR s.used IS DISTINCT FROM active OR s.held IS DISTINCT FROM 0::bigint OR s.entry_count<>counted
    OR (counted>0 AND (SELECT max(entry_ordinal) FROM billing_pilot_opening_entries WHERE header_id=NEW.id)<>counted-1)
    OR s.entry_hash<>public.billing_pilot_entry_manifest_hash(NEW.id,s.meter)
    OR s.source_summary_hash<>public.billing_pilot_source_summary_hash(NEW.id,s.meter)
    OR NEW.inventory_hash<>public.billing_pilot_inventory_manifest_hash(NEW.id)
    OR counted IS DISTINCT FROM (SELECT count(*)::integer FROM planning_campaigns WHERE workspace_id=NEW.workspace_id)
    OR EXISTS (
      SELECT FROM planning_campaigns c WHERE c.workspace_id=NEW.workspace_id AND NOT EXISTS (
        SELECT FROM billing_pilot_opening_entries e WHERE e.header_id=NEW.id AND e.meter=s.meter
          AND e.source_kind='planning_campaign' AND e.source_id=c.id
          AND e.source_fingerprint=planning_pilot_fingerprint(c)
      )
    )
    OR (SELECT count(*) FROM billing_pilot_resource_allocations WHERE grant_id=NEW.grant_id AND meter=s.meter)<>active
    OR EXISTS (
      SELECT FROM billing_pilot_opening_entries e WHERE e.header_id=NEW.id AND e.classification='used' AND NOT EXISTS (
        SELECT FROM billing_pilot_resource_allocations a
        JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation
        WHERE a.workspace_id=e.workspace_id AND a.grant_id=e.grant_id AND a.meter=e.meter
          AND a.resource_id=e.resource_id AND a.current_generation=1
          AND g.backing='opening_capacity' AND g.state='used' AND g.quantity=1 AND g.current_effect_id IS NULL
          AND g.opening_header_id=e.header_id AND g.opening_entry_ordinal=e.entry_ordinal
      )
    )
    OR NOT EXISTS (
      SELECT FROM billing_pilot_usage WHERE grant_id=NEW.grant_id AND workspace_id=NEW.workspace_id AND meter=s.meter
        AND opening_header_id=NEW.id AND opening_meter_sequence=NEW.sequence AND totals_state='verified' AND used=active AND held=0
    ) THEN
    RAISE EXCEPTION 'Planning recovery is missing its complete inventory, allocation or projection' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
DROP TRIGGER billing_pilot_opening_headers_insert_guard ON billing_pilot_opening_headers;
CREATE TRIGGER billing_pilot_opening_headers_insert_guard BEFORE INSERT ON billing_pilot_opening_headers
FOR EACH ROW WHEN (
  NEW.provenance->>'protocol' IS DISTINCT FROM 'mvp-current-publishing-connections-v1'
  AND NEW.provenance->>'protocol' IS DISTINCT FROM 'mvp-current-planning-campaigns-v1'
) EXECUTE FUNCTION public.billing_pilot_validate_opening_header();
CREATE TRIGGER planning_pilot_recovery_header_guard BEFORE INSERT ON billing_pilot_opening_headers
FOR EACH ROW WHEN (NEW.provenance->>'protocol'='mvp-current-planning-campaigns-v1')
EXECUTE FUNCTION planning_pilot_validate_recovery_header();
--> statement-breakpoint
DROP TRIGGER billing_pilot_opening_entries_insert_guard ON billing_pilot_opening_entries;
CREATE TRIGGER billing_pilot_opening_entries_insert_guard BEFORE INSERT ON billing_pilot_opening_entries
FOR EACH ROW WHEN (NOT public.billing_pilot_is_publishing_opening(NEW.header_id) AND NOT planning_pilot_is_recovery(NEW.header_id))
EXECUTE FUNCTION public.billing_pilot_validate_opening_entry();
CREATE TRIGGER planning_pilot_recovery_entry_guard BEFORE INSERT ON billing_pilot_opening_entries
FOR EACH ROW WHEN (planning_pilot_is_recovery(NEW.header_id)) EXECUTE FUNCTION planning_pilot_validate_recovery_child();
CREATE TRIGGER planning_pilot_recovery_snapshot_guard BEFORE INSERT ON billing_pilot_opening_meter_snapshots
FOR EACH ROW WHEN (planning_pilot_is_recovery(NEW.header_id)) EXECUTE FUNCTION planning_pilot_validate_recovery_child();
--> statement-breakpoint
DROP TRIGGER billing_pilot_opening_snapshot_complete ON billing_pilot_opening_meter_snapshots;
DROP TRIGGER billing_pilot_opening_header_complete ON billing_pilot_opening_headers;
DROP TRIGGER billing_pilot_opening_entry_manifest_complete ON billing_pilot_opening_entries;
CREATE CONSTRAINT TRIGGER billing_pilot_opening_snapshot_complete AFTER INSERT ON billing_pilot_opening_meter_snapshots
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NOT public.billing_pilot_is_publishing_opening(NEW.header_id) AND NOT planning_pilot_is_recovery(NEW.header_id))
EXECUTE FUNCTION public.billing_pilot_check_opening_snapshot_completeness();
CREATE CONSTRAINT TRIGGER billing_pilot_opening_entry_manifest_complete AFTER INSERT ON billing_pilot_opening_entries
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NOT public.billing_pilot_is_publishing_opening(NEW.header_id) AND NOT planning_pilot_is_recovery(NEW.header_id))
EXECUTE FUNCTION public.billing_pilot_check_opening_snapshot_completeness();
CREATE CONSTRAINT TRIGGER billing_pilot_opening_header_complete AFTER INSERT ON billing_pilot_opening_headers
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (
  NEW.provenance->>'protocol' IS DISTINCT FROM 'mvp-current-publishing-connections-v1'
  AND NEW.provenance->>'protocol' IS DISTINCT FROM 'mvp-current-planning-campaigns-v1'
) EXECUTE FUNCTION public.billing_pilot_check_opening_snapshot_completeness();
CREATE CONSTRAINT TRIGGER planning_pilot_recovery_complete AFTER INSERT ON billing_pilot_opening_headers
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.provenance->>'protocol'='mvp-current-planning-campaigns-v1')
EXECUTE FUNCTION planning_pilot_require_recovery_complete();
--> statement-breakpoint
CREATE FUNCTION planning_pilot_recover_baseline(w uuid, actor uuid, operation uuid, header uuid, audit uuid)
RETURNS TABLE(occupied text, archived integer) LANGUAGE plpgsql AS $$
DECLARE
  grant_row billing_pilot_grants%ROWTYPE;
  previous billing_pilot_opening_headers%ROWTYPE;
  original uuid;
  source_rows billing_pilot_opening_entries[];
  total integer;
  active bigint;
  ambiguous boolean;
  entry_hash text;
  source_hash text;
  inventory_hash text;
BEGIN
  PERFORM id FROM identity_workspaces WHERE id=w AND owner_user_id=actor FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT FROM identity_memberships WHERE workspace_id=w AND user_id=actor) THEN
    RAISE EXCEPTION 'Planning baseline recovery requires a current workspace owner' USING ERRCODE='23514';
  END IF;
  SELECT * INTO STRICT grant_row FROM billing_pilot_grants WHERE workspace_id=w FOR UPDATE;
  SELECT * INTO STRICT previous FROM billing_pilot_opening_headers WHERE grant_id=grant_row.id ORDER BY sequence DESC LIMIT 1;
  SELECT opening_header_id INTO STRICT original FROM billing_pilot_usage
    WHERE grant_id=grant_row.id AND workspace_id=w AND meter='planning.campaigns' FOR UPDATE;

  WITH observed AS MATERIALIZED (
    SELECT c.id,c.version,c.state,c.archived_at,planning_pilot_fingerprint(c) AS fingerprint,
      CASE WHEN c.state='archived' THEN 'released' ELSE 'used' END AS classification
    FROM planning_campaigns c WHERE c.workspace_id=w ORDER BY c.id LIMIT 10001
  ), entries AS (
    SELECT jsonb_populate_record(NULL::billing_pilot_opening_entries,jsonb_build_object(
      'header_id',header,'workspace_id',w,'grant_id',grant_row.id,'meter','planning.campaigns',
      'entry_ordinal',row_number() OVER (ORDER BY id)-1,'source_kind','planning_campaign',
      'source_id',id,'source_fingerprint',fingerprint,'resource_kind','planning_campaign','resource_id',id,
      'classification',classification,'quantity',1,'known_lower_bound',(classification='used')::int,
      'known_used_lower_bound',(classification='used')::int,'known_held_lower_bound',0,
      'source_version',version::text,'backing_provenance',planning_pilot_recovery_backing(classification)
    )) AS entry, (state='archived')<>(archived_at IS NOT NULL) AS inconsistent
    FROM observed
  )
  SELECT array_agg(entry ORDER BY (entry).entry_ordinal),count(*)::integer,
    count(*) FILTER (WHERE (entry).classification='used'),coalesce(bool_or(inconsistent),false)
  INTO source_rows,total,active,ambiguous FROM entries;
  IF total>10000 OR ambiguous THEN
    RAISE EXCEPTION 'The complete Planning inventory could not be verified' USING ERRCODE='PL503';
  END IF;

  SELECT
    encode(digest(coalesce(string_agg(e.entry_ordinal||':'||public.billing_pilot_entry_backing_hash(e), E'\n' ORDER BY e.entry_ordinal),''),'sha256'),'hex'),
    encode(digest(coalesce(string_agg(
      octet_length(e.source_kind)||':'||e.source_kind||
      octet_length(e.source_id::text)||':'||e.source_id::text||
      octet_length(e.source_fingerprint)||':'||e.source_fingerprint||
      octet_length(e.source_version)||':'||e.source_version,
      E'\n' ORDER BY e.entry_ordinal),''),'sha256'),'hex')
  INTO entry_hash,source_hash FROM unnest(source_rows) e;
  inventory_hash := encode(digest(
    concat_ws(':','planning.campaigns','verified',active,0,active,0,'~',total,entry_hash,source_hash),'sha256'),'hex');

  INSERT INTO billing_pilot_opening_headers(id,grant_id,workspace_id,policy_version,policy_hash,sequence,
    predecessor_id,cutover_at,captured_at,issuer_actor_id,source_kind,collector_version,collector_source_hash,
    inventory_hash,provenance,audit_id)
  VALUES (header,grant_row.id,w,grant_row.policy_version,grant_row.policy_hash,previous.sequence+1,
    previous.id,grant_row.created_at,clock_timestamp(),actor,'reconciliation','planning.campaigns.current.v1',
    planning_pilot_recovery_source_hash(),inventory_hash,jsonb_build_object(
      'protocol','mvp-current-planning-campaigns-v1','original_header_id',original,'operation_id',operation),audit);
  INSERT INTO billing_pilot_opening_meter_snapshots(header_id,workspace_id,grant_id,header_sequence,meter,
    totals_state,used,held,known_used_lower_bound,known_held_lower_bound,entry_count,entry_hash,collector_version,source_summary_hash)
  VALUES(header,w,grant_row.id,previous.sequence+1,'planning.campaigns','verified',active,0,active,0,
    total,entry_hash,'planning.campaigns.current.v1',source_hash);

  INSERT INTO billing_pilot_opening_entries(header_id,workspace_id,grant_id,meter,entry_ordinal,source_kind,
    source_id,source_fingerprint,resource_kind,resource_id,classification,quantity,known_lower_bound,
    known_used_lower_bound,known_held_lower_bound,backing_provenance,source_version,backing_hash)
  SELECT e.header_id,e.workspace_id,e.grant_id,e.meter,e.entry_ordinal,e.source_kind,e.source_id,
    e.source_fingerprint,e.resource_kind,e.resource_id,e.classification,e.quantity,e.known_lower_bound,
    e.known_used_lower_bound,e.known_held_lower_bound,e.backing_provenance,e.source_version,public.billing_pilot_entry_backing_hash(e)
  FROM unnest(source_rows) e ORDER BY e.entry_ordinal;

  INSERT INTO billing_pilot_resource_allocations(id,workspace_id,grant_id,meter,producer,resource_kind,resource_id,current_generation,row_version)
  SELECT gen_random_uuid(),w,grant_row.id,'planning.campaigns','planning','planning_campaign',e.resource_id,1,1
  FROM unnest(source_rows) e WHERE e.classification='used';
  INSERT INTO billing_pilot_allocation_generations(allocation_id,generation,workspace_id,grant_id,meter,
    backing,opening_header_id,opening_entry_ordinal,birth_operation_id,state,quantity,row_version)
  SELECT a.id,1,w,grant_row.id,a.meter,'opening_capacity',header,e.entry_ordinal,header,'used',1,1
  FROM unnest(source_rows) e JOIN billing_pilot_resource_allocations a
    ON a.workspace_id=w AND a.grant_id=grant_row.id AND a.meter=e.meter AND a.resource_id=e.resource_id
  WHERE e.classification='used';
  UPDATE billing_pilot_usage
    SET totals_state='verified',used=active,held=0,known_used_lower_bound=active,known_held_lower_bound=0,
      unavailable_reason=NULL,opening_header_id=header,opening_meter_sequence=previous.sequence+1,
      version=version+1,updated_at=GREATEST(updated_at,clock_timestamp())
    WHERE workspace_id=w AND grant_id=grant_row.id AND meter='planning.campaigns';
  RETURN QUERY SELECT active::text,total-active::integer;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_recovery_source_hash()
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(digest(
    pg_get_functiondef('planning_pilot_recover_baseline(uuid,uuid,uuid,uuid,uuid)'::regprocedure) ||
    pg_get_functiondef('planning_pilot_fingerprint(planning_campaigns)'::regprocedure) ||
    pg_get_functiondef('planning_pilot_recovery_backing(text)'::regprocedure),'sha256'),'hex')
$$;
