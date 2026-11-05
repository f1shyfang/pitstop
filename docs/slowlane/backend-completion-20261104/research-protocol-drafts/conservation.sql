-- Lifetime research has no opening inventory: its usage is exactly the sum of
-- persisted research lines. Run at COMMIT from both projection and line sides.
CREATE FUNCTION public.intelligence_research_assert_usage(target_grant uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE u public.billing_pilot_usage%ROWTYPE; actual_used numeric; actual_held numeric;
BEGIN
  SELECT * INTO u FROM public.billing_pilot_usage WHERE grant_id=target_grant AND meter='intelligence.research';
  IF NOT FOUND THEN RAISE EXCEPTION 'Research lifetime projection is missing' USING ERRCODE='23514'; END IF;
  SELECT coalesce(sum(l.committed),0),coalesce(sum(l.held),0) INTO actual_used,actual_held
    FROM public.billing_pilot_reservation_lines l JOIN public.billing_pilot_reservations r ON r.id=l.reservation_id
    WHERE r.grant_id=target_grant AND l.meter='intelligence.research';
  IF u.used IS DISTINCT FROM actual_used OR u.held IS DISTINCT FROM actual_held
    OR u.known_used_lower_bound IS DISTINCT FROM actual_used OR u.known_held_lower_bound IS DISTINCT FROM actual_held
  THEN RAISE EXCEPTION 'Research quota differs from persisted commitments' USING ERRCODE='23514'; END IF;
END;
$$;

-- The queued event is a locator, never the proof. Read the final committed row
-- family so multiple writes in one transaction are checked against final state.
CREATE FUNCTION public.intelligence_research_check_producer_family()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE row_data jsonb; target_workspace uuid; target_job uuid;
BEGIN
  row_data:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  target_workspace:=(row_data->>'workspace_id')::uuid;
  IF TG_TABLE_NAME='intelligence_research_jobs' THEN
    IF row_data->>'accounting_protocol'<>'pilot_research_v1' THEN RETURN NULL; END IF;
    target_job:=(row_data->>'id')::uuid;
  ELSE target_job:=(row_data->>'job_id')::uuid;
  END IF;
  PERFORM public.intelligence_research_assert_family(target_workspace,target_job);
  RETURN NULL;
END;
$$;

CREATE FUNCTION public.intelligence_research_check_billing_family()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE row_data jsonb; target_reservation uuid; r public.billing_pilot_reservations%ROWTYPE; o public.intelligence_pilot_research_operations%ROWTYPE;
BEGIN
  row_data:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  IF TG_TABLE_NAME='billing_pilot_reservations' THEN target_reservation:=(row_data->>'id')::uuid;
  ELSE target_reservation:=(row_data->>'reservation_id')::uuid; END IF;
  SELECT * INTO r FROM public.billing_pilot_reservations WHERE id=target_reservation;
  SELECT * INTO o FROM public.intelligence_pilot_research_operations WHERE reservation_id=target_reservation;
  IF o.job_id IS NOT NULL THEN
    PERFORM public.intelligence_research_assert_family(o.workspace_id,o.job_id);
    PERFORM public.intelligence_research_assert_usage(o.grant_id);
  ELSIF r.intent_json->>'protocol'='pilot_research_v1' THEN
    RAISE EXCEPTION 'Pilot research reservation requires its accepted producer family' USING ERRCODE='23514';
  ELSIF TG_TABLE_NAME='billing_pilot_reservation_lines' AND row_data->>'meter'='intelligence.research' AND TG_OP='INSERT' THEN
    -- No new legacy-label escape. Already-existing legacy commitments are not
    -- converted into invented producer proof by this migration.
    RAISE EXCEPTION 'New research commitment requires its accepted producer family' USING ERRCODE='23514';
  END IF;
  IF r.id IS NOT NULL AND EXISTS(SELECT 1 FROM public.billing_pilot_reservation_lines WHERE reservation_id=r.id AND meter='intelligence.research') THEN
    PERFORM public.intelligence_research_assert_usage(r.grant_id);
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION public.intelligence_research_check_usage()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.meter='intelligence.research' THEN PERFORM public.intelligence_research_assert_usage(NEW.grant_id); END IF;
  RETURN NULL;
END;
$$;

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['intelligence_research_jobs','intelligence_pilot_research_operations','intelligence_research_children','intelligence_research_authorizations','intelligence_research_finalities','intelligence_research_deliveries','intelligence_research_aggregates','intelligence_research_request_bindings'] LOOP
    EXECUTE format('CREATE CONSTRAINT TRIGGER research_family_commit AFTER INSERT OR UPDATE OR DELETE ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_check_producer_family()',table_name);
  END LOOP;
  FOREACH table_name IN ARRAY ARRAY['billing_pilot_reservations','billing_pilot_reservation_lines','billing_pilot_settlement_evidence'] LOOP
    EXECUTE format('CREATE CONSTRAINT TRIGGER research_billing_commit AFTER INSERT OR UPDATE OR DELETE ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_check_billing_family()',table_name);
  END LOOP;
END;
$$;
CREATE CONSTRAINT TRIGGER research_usage_commit AFTER INSERT OR UPDATE ON public.billing_pilot_usage
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_check_usage();

CREATE FUNCTION public.intelligence_research_guard_billing_identity()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE is_research boolean;
BEGIN
  IF TG_TABLE_NAME='billing_pilot_reservation_lines' THEN
    is_research:=OLD.meter='intelligence.research' OR (TG_OP='UPDATE' AND NEW.meter='intelligence.research');
    IF NOT is_research THEN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END IF;
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Research commitment cannot be deleted' USING ERRCODE='55000'; END IF;
    IF ROW(NEW.reservation_id,NEW.workspace_id,NEW.meter,NEW.requested,NEW.approved_growth)
      IS DISTINCT FROM ROW(OLD.reservation_id,OLD.workspace_id,OLD.meter,OLD.requested,OLD.approved_growth)
    THEN RAISE EXCEPTION 'Research commitment identity is immutable' USING ERRCODE='55000'; END IF;
  ELSIF TG_TABLE_NAME='billing_pilot_reservations' THEN
    is_research:=EXISTS(SELECT 1 FROM public.billing_pilot_reservation_lines WHERE reservation_id=OLD.id AND meter='intelligence.research')
      OR EXISTS(SELECT 1 FROM public.intelligence_pilot_research_operations WHERE reservation_id=OLD.id);
    IF NOT is_research THEN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END IF;
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Research reservation cannot be deleted' USING ERRCODE='55000'; END IF;
    IF (to_jsonb(NEW)-ARRAY['state','version','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','version','updated_at'])
    THEN RAISE EXCEPTION 'Research reservation identity is immutable' USING ERRCODE='55000'; END IF;
  ELSIF TG_TABLE_NAME='billing_pilot_usage' AND OLD.meter='intelligence.research' AND TG_OP='DELETE' THEN
    RAISE EXCEPTION 'Research quota cannot be deleted' USING ERRCODE='55000';
  END IF;
  RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END;
$$;
CREATE TRIGGER research_line_identity BEFORE UPDATE OR DELETE ON public.billing_pilot_reservation_lines
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_billing_identity();
CREATE TRIGGER research_reservation_identity BEFORE UPDATE OR DELETE ON public.billing_pilot_reservations
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_billing_identity();
CREATE TRIGGER research_usage_identity BEFORE DELETE ON public.billing_pilot_usage
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_billing_identity();

CREATE FUNCTION public.intelligence_research_guard_billing_truncate()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM public.billing_pilot_usage WHERE meter='intelligence.research')
    OR EXISTS(SELECT 1 FROM public.intelligence_pilot_research_operations)
  THEN RAISE EXCEPTION 'Research accounting history cannot be truncated' USING ERRCODE='55000'; END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER research_lines_no_truncate BEFORE TRUNCATE ON public.billing_pilot_reservation_lines
FOR EACH STATEMENT EXECUTE FUNCTION public.intelligence_research_guard_billing_truncate();
CREATE TRIGGER research_reservations_no_truncate BEFORE TRUNCATE ON public.billing_pilot_reservations
FOR EACH STATEMENT EXECUTE FUNCTION public.intelligence_research_guard_billing_truncate();
CREATE TRIGGER research_usage_no_truncate BEFORE TRUNCATE ON public.billing_pilot_usage
FOR EACH STATEMENT EXECUTE FUNCTION public.intelligence_research_guard_billing_truncate();
