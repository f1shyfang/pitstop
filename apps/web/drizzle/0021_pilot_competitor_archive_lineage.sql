-- Preserve the immutable competitor create lineage while allowing current-version archive after ordinary edits.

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
