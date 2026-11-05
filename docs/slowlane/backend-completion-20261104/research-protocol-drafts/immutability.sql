-- Unallocated integration draft. Full deferred family checks are separate.
CREATE FUNCTION public.intelligence_research_reject_proof_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Research proof is append-only' USING ERRCODE='55000';
END;
$$;

CREATE FUNCTION public.intelligence_research_guard_operation_transition()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'Research acceptance cannot be removed' USING ERRCODE='55000';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['producer_version','reconciliation_epoch','reconciliation_token','reconciliation_lease_until','cancel_requested_at','final_revision_id'])
    IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['producer_version','reconciliation_epoch','reconciliation_token','reconciliation_lease_until','cancel_requested_at','final_revision_id']) THEN
    RAISE EXCEPTION 'Research acceptance identity is immutable' USING ERRCODE='55000';
  END IF;
  IF NEW.producer_version < OLD.producer_version OR NEW.reconciliation_epoch < OLD.reconciliation_epoch
    OR (OLD.final_revision_id IS NOT NULL AND NEW.final_revision_id IS DISTINCT FROM OLD.final_revision_id)
    OR (OLD.cancel_requested_at IS NOT NULL AND NEW.cancel_requested_at IS DISTINCT FROM OLD.cancel_requested_at) THEN
    RAISE EXCEPTION 'Research authority cannot move backwards' USING ERRCODE='23514';
  END IF;
  IF OLD.final_revision_id IS NOT NULL AND
    (NEW.producer_version IS DISTINCT FROM OLD.producer_version OR NEW.reconciliation_epoch IS DISTINCT FROM OLD.reconciliation_epoch
     OR NEW.reconciliation_token IS DISTINCT FROM OLD.reconciliation_token OR NEW.reconciliation_lease_until IS DISTINCT FROM OLD.reconciliation_lease_until) THEN
    RAISE EXCEPTION 'Final research authority is sealed' USING ERRCODE='23514';
  END IF;
  -- A new authority gets a new epoch. Clearing a lease cannot recycle its epoch.
  IF NEW.reconciliation_token IS DISTINCT FROM OLD.reconciliation_token
     AND NEW.reconciliation_token IS NOT NULL AND NEW.reconciliation_epoch<=OLD.reconciliation_epoch THEN
    RAISE EXCEPTION 'Research reconciliation acquisition requires a fresh epoch' USING ERRCODE='23514';
  END IF;
  IF NEW.reconciliation_epoch>OLD.reconciliation_epoch AND
     (NEW.reconciliation_token IS NULL OR NEW.reconciliation_token IS NOT DISTINCT FROM OLD.reconciliation_token) THEN
    RAISE EXCEPTION 'Research epoch advancement requires new authority' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.intelligence_research_guard_request_binding()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'Research request binding cannot be removed' USING ERRCODE='55000';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['state','command_digest']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['state','command_digest']) THEN
    RAISE EXCEPTION 'Research request identity is immutable' USING ERRCODE='55000';
  END IF;
  IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
  IF OLD.state <> 'bound' OR NEW.state <> 'scrubbed' OR NEW.command_digest IS NOT NULL THEN
    RAISE EXCEPTION 'Research request binding only permits content scrubbing' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.intelligence_research_guard_job_identity()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.accounting_protocol='pilot_research_v1' THEN
      RAISE EXCEPTION 'Research acceptance job cannot be removed' USING ERRCODE='55000';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.accounting_protocol IS DISTINCT FROM OLD.accounting_protocol THEN
    RAISE EXCEPTION 'Research accounting protocol is immutable' USING ERRCODE='55000';
  END IF;
  IF OLD.accounting_protocol='pilot_research_v1' AND ROW(
    NEW.workspace_id,NEW.id,NEW.requested_by,NEW.type,NEW.scope_hash,NEW.provider,NEW.config_revision,NEW.generation,NEW.billing_reference,NEW.queued_at
  ) IS DISTINCT FROM ROW(
    OLD.workspace_id,OLD.id,OLD.requested_by,OLD.type,OLD.scope_hash,OLD.provider,OLD.config_revision,OLD.generation,OLD.billing_reference,OLD.queued_at
  ) THEN
    RAISE EXCEPTION 'Research job acceptance is immutable' USING ERRCODE='55000';
  END IF;
  -- The pilot privacy path clears the entire content-bearing array. Opaque
  -- accepted target/query commitments remain in immutable child records.
  IF OLD.accounting_protocol='pilot_research_v1' AND NEW.input_refs IS DISTINCT FROM OLD.input_refs
     AND NEW.input_refs IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'Research accepted input only permits irreversible clearing' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['intelligence_research_children','intelligence_research_authorizations','intelligence_research_finalities','intelligence_research_deliveries','intelligence_research_aggregates'] LOOP
    EXECUTE format('CREATE TRIGGER research_proof_immutable BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_reject_proof_mutation()',name);
  END LOOP;
  FOREACH name IN ARRAY ARRAY['intelligence_pilot_research_operations','intelligence_research_children','intelligence_research_authorizations','intelligence_research_finalities','intelligence_research_deliveries','intelligence_research_aggregates','intelligence_research_request_bindings'] LOOP
    EXECUTE format('CREATE TRIGGER research_proof_no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.intelligence_research_reject_proof_mutation()',name);
  END LOOP;
END;
$$;
CREATE TRIGGER research_operation_transition BEFORE UPDATE OR DELETE ON public.intelligence_pilot_research_operations
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_operation_transition();
CREATE TRIGGER research_request_transition BEFORE UPDATE OR DELETE ON public.intelligence_research_request_bindings
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_request_binding();
CREATE TRIGGER research_job_identity BEFORE UPDATE OR DELETE ON public.intelligence_research_jobs
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_job_identity();
