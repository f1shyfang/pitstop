-- Planning uses the existing capacity ledger with its current-member authorization.
CREATE FUNCTION planning_pilot_fingerprint(c planning_campaigns) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(digest(jsonb_build_array(
    'planning-campaign-opening-v1', c.workspace_id, c.id, c.version, c.state,
    extract(epoch FROM c.archived_at), c.created_by
  )::text,'sha256'),'hex')
$$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_check_opening_entry() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE c planning_campaigns%ROWTYPE;
  classification text;
BEGIN
  SELECT * INTO c FROM planning_campaigns WHERE workspace_id=NEW.workspace_id AND id=NEW.source_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Planning opening campaign is missing' USING ERRCODE='23514';
  END IF;
  classification := CASE
    WHEN (c.state='archived')<>(c.archived_at IS NOT NULL) THEN 'unresolved'
    WHEN c.state='archived' THEN 'released' ELSE 'used' END;
  IF NEW.meter<>'planning.campaigns' OR NEW.source_kind<>'planning_campaign'
    OR NEW.resource_kind IS DISTINCT FROM 'planning_campaign' OR NEW.resource_id IS DISTINCT FROM c.id
    OR NEW.source_version IS DISTINCT FROM c.version::text OR NEW.source_fingerprint IS DISTINCT FROM planning_pilot_fingerprint(c)
    OR NEW.classification IS DISTINCT FROM classification
    OR NEW.quantity IS DISTINCT FROM (CASE WHEN classification='unresolved' THEN NULL::bigint ELSE 1::bigint END)
    OR NEW.known_used_lower_bound IS DISTINCT FROM (CASE WHEN c.state='archived' THEN 0 ELSE 1 END)::bigint
    OR NEW.known_held_lower_bound<>0 OR NEW.backing_provenance->>'domain_receipt_id' IS NOT NULL THEN
    RAISE EXCEPTION 'Planning opening entry differs from its campaign' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER planning_pilot_opening_entry_guard BEFORE INSERT ON billing_pilot_opening_entries
FOR EACH ROW WHEN (NEW.meter='planning.campaigns' OR NEW.source_kind='planning_campaign')
EXECUTE FUNCTION planning_pilot_check_opening_entry();
--> statement-breakpoint
CREATE FUNCTION planning_pilot_request_key(actor uuid, source text, campaign uuid, transition text, request uuid)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT 'planning1:' || encode(digest(jsonb_build_array(actor, source, transition,
    CASE WHEN transition='archive' THEN campaign END, request)::text,'sha256'),'hex')
$$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_effect_hash(e billing_pilot_capacity_effects, a billing_pilot_resource_allocations,
  g billing_pilot_allocation_generations) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(digest(jsonb_build_array(
    'planning-campaign-capacity-v1', e.id, e.workspace_id, e.grant_id, e.allocation_id, e.generation,
    e.operation_id, e.actor_id, e.request_key, e.request_digest, e.intent_hash, e.effect,
    e.previous_resource_version, e.current_resource_version, e.before_state, e.after_state, e.units,
    e.audit_id, e.evidence_revision, a.resource_id, g.reservation_id, g.opening_header_id, g.opening_entry_ordinal
  )::text,'sha256'),'hex')
$$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_check_effect() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c planning_campaigns%ROWTYPE;
  a billing_pilot_resource_allocations%ROWTYPE;
  g billing_pilot_allocation_generations%ROWTYPE;
  p billing_pilot_grants%ROWTYPE;
  u billing_pilot_usage%ROWTYPE;
  audit identity_audit_events%ROWTYPE;
  source text;
  request uuid;
  creating boolean := NEW.effect='create';
BEGIN
  PERFORM id FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  IF NOT EXISTS (SELECT FROM identity_memberships WHERE workspace_id=NEW.workspace_id AND user_id=NEW.actor_id) THEN
    RAISE EXCEPTION 'Planning capacity requires a current workspace member' USING ERRCODE='23514';
  END IF;
  SELECT * INTO p FROM billing_pilot_grants WHERE id=NEW.grant_id AND workspace_id=NEW.workspace_id FOR UPDATE;
  SELECT * INTO u FROM billing_pilot_usage WHERE grant_id=p.id AND workspace_id=NEW.workspace_id AND meter=NEW.meter FOR UPDATE;
  SELECT * INTO a FROM billing_pilot_resource_allocations
  WHERE id=NEW.allocation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter FOR UPDATE;
  SELECT * INTO g FROM billing_pilot_allocation_generations WHERE allocation_id=a.id AND generation=NEW.generation FOR UPDATE;
  SELECT * INTO c FROM planning_campaigns WHERE workspace_id=NEW.workspace_id AND id=a.resource_id
    AND xmin=pg_current_xact_id()::xid FOR UPDATE;
  SELECT * INTO audit FROM identity_audit_events WHERE id=NEW.audit_id AND xmin=pg_current_xact_id()::xid;
  source := split_part(NEW.evidence_revision,':',2);
  IF NEW.evidence_revision !~ '^planning-campaign-v1:(http|performance):[0-9a-f-]{36}$' THEN
    RAISE EXCEPTION 'Planning capacity evidence locator is invalid' USING ERRCODE='23514';
  END IF;
  request := split_part(NEW.evidence_revision,':',3)::uuid;
  IF NEW.meter<>'planning.campaigns' OR NEW.producer<>'planning' OR NEW.effect NOT IN ('create','archive')
    OR NEW.domain_operation <> 'planning.campaign.'||NEW.effect OR NEW.units<>1 OR (source='performance' AND NOT creating)
    OR p.id IS NULL OR u.grant_id IS NULL OR u.totals_state<>'verified'
    OR (creating AND (p.state<>'active' OR u.used+u.held>=u.meter_limit))
    OR a.id IS NULL OR a.producer<>'planning' OR a.resource_kind<>'planning_campaign' OR a.current_generation<>NEW.generation
    OR g.allocation_id IS NULL OR g.quantity<>1 OR g.state<>NEW.before_state
    OR c.id IS NULL OR c.version<>NEW.current_resource_version
    OR audit.id IS NULL OR audit.workspace_id<>c.workspace_id OR audit.actor_user_id IS DISTINCT FROM NEW.actor_id
    OR audit.actor_kind<>'user' OR audit.target_type<>'campaign' OR audit.target_id<>c.id::text
    OR audit.action<>(CASE WHEN creating THEN 'planning.campaign.created' ELSE 'planning.campaign.archived' END)
    OR NEW.request_key IS DISTINCT FROM planning_pilot_request_key(NEW.actor_id,source,c.id,NEW.effect,request)
    OR NEW.result_hash IS DISTINCT FROM planning_pilot_effect_hash(NEW,a,g) THEN
    RAISE EXCEPTION 'Planning capacity effect differs from the current campaign, audit or allocation' USING ERRCODE='23514';
  END IF;
  IF creating THEN
    IF c.created_by<>NEW.actor_id OR c.state<>'draft' OR c.archived_at IS NOT NULL OR c.version<>1
      OR g.backing<>'pilot_reservation' OR g.current_effect_id IS NOT NULL OR g.birth_operation_id<>NEW.operation_id
      OR NOT EXISTS (
        SELECT FROM billing_pilot_reservations r JOIN billing_pilot_reservation_lines l
          ON l.reservation_id=r.id AND l.workspace_id=r.workspace_id AND l.meter=NEW.meter
        WHERE r.id=g.reservation_id AND r.grant_id=p.id AND r.state='held' AND r.intent_hash=NEW.intent_hash
          AND r.idempotency_key=NEW.request_key AND l.held=1
      ) THEN
      RAISE EXCEPTION 'Planning create requires its own current held allocation' USING ERRCODE='23514';
    END IF;
  ELSIF c.state<>'archived' OR c.archived_at IS NULL OR c.version<>NEW.previous_resource_version+1 OR NOT (
    (g.backing='opening_capacity' AND g.current_effect_id IS NULL AND EXISTS (
      SELECT FROM billing_pilot_opening_entries o WHERE o.header_id=g.opening_header_id AND o.meter=g.meter
        AND o.entry_ordinal=g.opening_entry_ordinal AND o.resource_id=c.id AND o.classification='used'
        AND o.source_version::bigint<=NEW.previous_resource_version
    )) OR
    (g.backing='pilot_reservation' AND EXISTS (
      SELECT FROM billing_pilot_capacity_effects e JOIN billing_pilot_capacity_request_bindings b ON b.effect_id=e.id
      WHERE e.id=g.current_effect_id AND e.allocation_id=a.id AND e.generation=g.generation AND e.effect='create'
        AND e.current_resource_version<=NEW.previous_resource_version AND b.state='committed'
    ))
  ) THEN
    RAISE EXCEPTION 'Planning archive requires its original counted allocation' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER billing_pilot_capacity_effects_insert_guard ON billing_pilot_capacity_effects;
CREATE TRIGGER billing_pilot_capacity_effects_insert_guard BEFORE INSERT ON billing_pilot_capacity_effects
FOR EACH ROW WHEN (NEW.meter<>'planning.campaigns' AND NEW.producer<>'planning' AND NEW.domain_operation NOT LIKE 'planning.%')
EXECUTE FUNCTION public.billing_pilot_validate_capacity_effect();
CREATE TRIGGER planning_pilot_capacity_effect_guard BEFORE INSERT ON billing_pilot_capacity_effects
FOR EACH ROW WHEN (NEW.meter='planning.campaigns' OR NEW.producer='planning' OR NEW.domain_operation LIKE 'planning.%')
EXECUTE FUNCTION planning_pilot_check_effect();
--> statement-breakpoint
CREATE FUNCTION planning_pilot_check_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state<>'committed' OR NOT EXISTS (
    SELECT FROM billing_pilot_capacity_effects e JOIN billing_pilot_resource_allocations a ON a.id=e.allocation_id
    WHERE e.id=NEW.effect_id AND e.xmin=pg_current_xact_id()::xid AND e.meter='planning.campaigns'
      AND e.workspace_id=NEW.workspace_id AND e.grant_id=NEW.grant_id AND e.allocation_id=NEW.allocation_id
      AND e.generation=NEW.generation AND e.operation_id=NEW.operation_id AND e.actor_id=NEW.actor_id
      AND e.domain_operation=NEW.domain_operation AND e.request_key=NEW.request_key AND e.request_digest=NEW.request_digest
      AND e.audit_id=NEW.audit_id AND a.resource_id=NEW.resource_id
  ) THEN
    RAISE EXCEPTION 'Planning capacity binding differs from its same-transaction effect' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER billing_pilot_capacity_request_bindings_guard ON billing_pilot_capacity_request_bindings;
CREATE TRIGGER billing_pilot_capacity_request_bindings_guard BEFORE INSERT ON billing_pilot_capacity_request_bindings
FOR EACH ROW WHEN (NEW.domain_operation NOT LIKE 'planning.%') EXECUTE FUNCTION public.billing_pilot_validate_request_binding();
CREATE TRIGGER billing_pilot_capacity_request_bindings_change_guard BEFORE UPDATE OR DELETE ON billing_pilot_capacity_request_bindings
FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_validate_request_binding();
CREATE TRIGGER planning_pilot_capacity_binding_guard BEFORE INSERT ON billing_pilot_capacity_request_bindings
FOR EACH ROW WHEN (NEW.domain_operation LIKE 'planning.%') EXECUTE FUNCTION planning_pilot_check_binding();
--> statement-breakpoint
CREATE FUNCTION planning_pilot_check_complete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  source text := split_part(NEW.evidence_revision,':',2);
  request uuid := split_part(NEW.evidence_revision,':',3)::uuid;
  campaign uuid;
  receipt_operation text;
BEGIN
  SELECT a.resource_id INTO campaign
    FROM billing_pilot_resource_allocations a
    JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation
    JOIN billing_pilot_usage u ON u.workspace_id=a.workspace_id AND u.grant_id=a.grant_id AND u.meter=a.meter
    WHERE a.id=NEW.allocation_id AND g.current_effect_id=NEW.id AND g.state=NEW.after_state
      AND u.totals_state='verified' AND u.xmin=pg_current_xact_id()::xid
      AND (g.reservation_id IS NULL OR EXISTS (
        SELECT FROM billing_pilot_reservations r JOIN billing_pilot_reservation_lines l ON l.reservation_id=r.id
        WHERE r.id=g.reservation_id AND l.meter=NEW.meter AND r.state=CASE WHEN NEW.effect='create' THEN 'captured' ELSE 'released' END
          AND l.committed=CASE WHEN NEW.effect='create' THEN 1 ELSE 0 END AND l.held=0
          AND l.released=CASE WHEN NEW.effect='archive' THEN 1 ELSE 0 END
      ));
  IF campaign IS NULL THEN
    RAISE EXCEPTION 'Planning campaign effect did not settle its original allocation' USING ERRCODE='23514';
  END IF;
  receipt_operation := CASE WHEN NEW.effect='create' THEN 'campaign.create' ELSE 'campaign.'||campaign||'.archive' END;
  IF source='http' AND EXISTS (
    SELECT FROM planning_idempotency i WHERE i.workspace_id=NEW.workspace_id AND i.actor_id=NEW.actor_id
      AND lower(i.operation)=receipt_operation AND i.key=request AND i.input_hash=NEW.request_digest
      AND i.expires_at='infinity' AND i.xmin=pg_current_xact_id()::xid AND i.result->>'id'=campaign::text
      AND i.result->>'version'=NEW.current_resource_version::text
  ) THEN RETURN NULL;
  ELSIF source='performance' AND EXISTS (
    SELECT FROM planning_recommendation_receipts r WHERE r.workspace_id=NEW.workspace_id AND r.request_key=request
      AND r.campaign_id=campaign AND r.input_hash=NEW.request_digest AND r.xmin=pg_current_xact_id()::xid
  ) THEN RETURN NULL;
  END IF;
  RAISE EXCEPTION 'Planning campaign effect lacks its original request receipt' USING ERRCODE='23514';
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER planning_pilot_capacity_complete AFTER INSERT ON billing_pilot_capacity_effects
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.meter='planning.campaigns')
EXECUTE FUNCTION planning_pilot_check_complete();
--> statement-breakpoint
CREATE FUNCTION planning_pilot_require_campaign_effect() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  w uuid := COALESCE(NEW.workspace_id,OLD.workspace_id);
  cid uuid := COALESCE(NEW.id,OLD.id);
  p billing_pilot_usage%ROWTYPE;
  transition text;
  previous_version bigint;
BEGIN
  IF TG_OP='UPDATE' AND NEW.workspace_id=OLD.workspace_id AND NEW.id=OLD.id
    AND (NEW.state='archived')=(OLD.state='archived')
    AND NEW.archived_at IS NOT DISTINCT FROM OLD.archived_at THEN
    RETURN NULL;
  END IF;
  PERFORM id FROM identity_workspaces WHERE id IN (NEW.workspace_id,OLD.workspace_id) ORDER BY id FOR UPDATE;
  SELECT * INTO p FROM billing_pilot_usage WHERE workspace_id=w AND meter='planning.campaigns';
  IF NOT FOUND AND (TG_OP<>'UPDATE' OR OLD.workspace_id=w OR NOT EXISTS (
    SELECT FROM billing_pilot_usage WHERE workspace_id=OLD.workspace_id AND meter='planning.campaigns'
  )) THEN RETURN NULL; END IF;
  IF TG_OP='DELETE' OR (TG_OP='UPDATE' AND (NEW.workspace_id<>OLD.workspace_id OR NEW.id<>OLD.id
    OR (OLD.state='archived' AND NEW.state<>'archived')
    OR ((OLD.state='archived')=(NEW.state='archived') AND NEW.archived_at IS DISTINCT FROM OLD.archived_at))) THEN
    RAISE EXCEPTION 'Pilot Planning campaign identity and archive are permanent' USING ERRCODE='23514';
  END IF;
  IF TG_OP='INSERT' THEN
    transition := 'create';
  ELSIF OLD.state<>'archived' AND NEW.state='archived' THEN
    transition := 'archive';
    previous_version := OLD.version;
    IF p.totals_state='unavailable' AND NOT EXISTS (
      SELECT FROM billing_pilot_resource_allocations WHERE workspace_id=w AND grant_id=p.grant_id AND meter=p.meter AND resource_id=cid
    ) THEN RETURN NULL; END IF;
  ELSE RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT FROM billing_pilot_capacity_effects e JOIN billing_pilot_resource_allocations a ON a.id=e.allocation_id
    WHERE e.workspace_id=w AND e.grant_id=p.grant_id AND e.meter=p.meter AND a.resource_id=cid
      AND e.effect=transition AND e.current_resource_version=NEW.version
      AND e.previous_resource_version IS NOT DISTINCT FROM previous_version AND e.xmin=pg_current_xact_id()::xid
  ) THEN
    RAISE EXCEPTION 'Pilot Planning campaign transition lacks its original capacity effect' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER planning_pilot_campaign_effect_required AFTER INSERT OR UPDATE OR DELETE ON planning_campaigns
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION planning_pilot_require_campaign_effect();
--> statement-breakpoint
CREATE FUNCTION planning_pilot_settle_campaign(w uuid, actor uuid, cid uuid, transition text,
  source text, request uuid, request_digest text, audit uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  p billing_pilot_grants%ROWTYPE;
  u billing_pilot_usage%ROWTYPE;
  a billing_pilot_resource_allocations%ROWTYPE;
  g billing_pilot_allocation_generations%ROWTYPE;
  e billing_pilot_capacity_effects%ROWTYPE;
  c planning_campaigns%ROWTYPE;
  reservation uuid;
  op uuid := gen_random_uuid();
  creating boolean := transition='create';
  request_key text := planning_pilot_request_key(actor,source,cid,transition,request);
  intent jsonb := jsonb_build_object('protocol','planning-campaign-capacity-v1','source',source,
    'workspaceId',w,'actorId',actor,'campaignId',cid,'transition',transition,
    'requestKey',request_key,'requestDigest',request_digest);
  intent_hash text := encode(digest(intent::text,'sha256'),'hex');
  receipt_operation text;
BEGIN
  IF transition NOT IN ('create','archive') OR source NOT IN ('http','performance') OR request IS NULL
    OR request_digest !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid Planning capacity command' USING ERRCODE='23514';
  END IF;
  PERFORM id FROM identity_workspaces WHERE id=w FOR UPDATE;
  SELECT * INTO p FROM billing_pilot_grants WHERE workspace_id=w FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO u FROM billing_pilot_usage WHERE workspace_id=w AND grant_id=p.id AND meter='planning.campaigns' FOR UPDATE;
  IF NOT creating THEN
    SELECT * INTO a FROM billing_pilot_resource_allocations WHERE workspace_id=w AND grant_id=p.id
      AND meter='planning.campaigns' AND resource_id=cid FOR UPDATE;
    IF a.id IS NOT NULL THEN
      SELECT * INTO g FROM billing_pilot_allocation_generations
        WHERE allocation_id=a.id AND generation=a.current_generation FOR UPDATE;
    END IF;
    IF u.totals_state='unavailable' AND a.id IS NULL THEN RETURN; END IF;
  END IF;
  IF u.grant_id IS NULL OR u.totals_state<>'verified' OR u.meter_limit<>10
    OR (creating AND p.state<>'active') THEN
    RAISE EXCEPTION 'The workspace Planning campaign allowance is unavailable' USING ERRCODE='PL503';
  END IF;
  IF creating AND u.used+u.held>=u.meter_limit THEN
    RAISE EXCEPTION 'The workspace has reached its Planning campaign limit' USING ERRCODE='PL429';
  ELSIF NOT creating AND (g.state IS DISTINCT FROM 'used' OR u.used<1) THEN
    RAISE EXCEPTION 'The previous Planning campaign allocation is unavailable' USING ERRCODE='PL503';
  END IF;

  SELECT * INTO STRICT c FROM planning_campaigns WHERE id=cid AND workspace_id=w FOR UPDATE;
  IF creating THEN
    reservation := gen_random_uuid();
    INSERT INTO billing_pilot_reservations(id,grant_id,workspace_id,producer,operation_id,job_or_resource_id,
      idempotency_key,intent_json,intent_hash,policy_hash)
    VALUES(reservation,p.id,w,'planning',op,cid::text,request_key,intent,intent_hash,p.policy_hash);
    INSERT INTO billing_pilot_reservation_lines(reservation_id,workspace_id,meter,requested,held)
    VALUES(reservation,w,'planning.campaigns',1,1);
    INSERT INTO billing_pilot_resource_allocations(id,workspace_id,grant_id,meter,producer,resource_kind,resource_id,current_generation,row_version)
    VALUES(gen_random_uuid(),w,p.id,'planning.campaigns','planning','planning_campaign',cid,1,1) RETURNING * INTO a;
    INSERT INTO billing_pilot_allocation_generations(allocation_id,generation,workspace_id,grant_id,meter,
      backing,reservation_id,birth_operation_id,state,quantity,row_version)
    VALUES(a.id,1,w,p.id,'planning.campaigns','pilot_reservation',reservation,op,'held',1,1) RETURNING * INTO g;
  END IF;

  e.id := gen_random_uuid();
  e.workspace_id := w;
  e.grant_id := p.id;
  e.allocation_id := a.id;
  e.generation := g.generation;
  e.meter := 'planning.campaigns';
  e.producer := 'planning';
  e.operation_id := op;
  e.actor_id := actor;
  e.domain_operation := 'planning.campaign.'||transition;
  e.request_key := request_key;
  e.request_digest := request_digest;
  e.intent_hash := intent_hash;
  e.effect := transition;
  e.previous_resource_version := CASE WHEN NOT creating THEN c.version-1 END;
  e.current_resource_version := c.version;
  e.before_state := CASE WHEN creating THEN 'held' ELSE 'used' END;
  e.after_state := CASE WHEN creating THEN 'used' ELSE 'released' END;
  e.units := 1;
  e.audit_id := audit;
  e.evidence_revision := 'planning-campaign-v1:'||source||':'||request;
  e.result_hash := planning_pilot_effect_hash(e,a,g);
  e.created_at := clock_timestamp();
  INSERT INTO billing_pilot_capacity_effects SELECT (e).*;
  INSERT INTO billing_pilot_capacity_request_bindings(id,workspace_id,actor_id,domain_operation,request_key,
    request_digest,state,grant_id,allocation_id,generation,resource_id,operation_id,effect_id,audit_id)
  VALUES(gen_random_uuid(),w,actor,e.domain_operation,e.request_key,e.request_digest,'committed',p.id,a.id,g.generation,cid,op,e.id,audit);
  UPDATE billing_pilot_allocation_generations SET state=e.after_state,current_effect_id=e.id,row_version=row_version+1
    WHERE allocation_id=a.id AND generation=g.generation;
  IF g.reservation_id IS NOT NULL THEN
    IF creating THEN
      UPDATE billing_pilot_reservation_lines SET committed=1,held=0,version=version+1,producer_version=1,
        evidence_revision=e.evidence_revision,result_hash=e.result_hash,resource_id=cid::text,evidence_id=e.id::text
        WHERE reservation_id=g.reservation_id AND meter=e.meter;
    ELSE
      UPDATE billing_pilot_reservation_lines SET committed=0,released=1,version=version+1
        WHERE reservation_id=g.reservation_id AND meter=e.meter;
    END IF;
    UPDATE billing_pilot_reservations SET state=CASE WHEN creating THEN 'captured' ELSE 'released' END,
      version=version+1,updated_at=GREATEST(updated_at,clock_timestamp()) WHERE id=g.reservation_id;
  END IF;
  UPDATE billing_pilot_usage SET used=used+CASE WHEN creating THEN 1 ELSE -1 END,
    known_used_lower_bound=known_used_lower_bound+CASE WHEN creating THEN 1 ELSE -1 END,
    version=version+1,updated_at=GREATEST(updated_at,clock_timestamp())
    WHERE workspace_id=w AND grant_id=p.id AND meter=e.meter;
  IF source='http' THEN
    receipt_operation := CASE WHEN creating THEN 'campaign.create' ELSE 'campaign.'||cid||'.archive' END;
    UPDATE planning_idempotency SET expires_at='infinity'
      WHERE workspace_id=w AND actor_id=actor AND lower(operation)=receipt_operation
        AND key=request AND input_hash=request_digest AND xmin=pg_current_xact_id()::xid;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Planning capacity command has no current request claim' USING ERRCODE='23514';
    END IF;
  END IF;
END;
$$;
