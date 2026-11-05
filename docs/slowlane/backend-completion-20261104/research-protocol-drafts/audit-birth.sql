CREATE FUNCTION public.intelligence_research_assert_audits(target_workspace uuid,target_job uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE o public.intelligence_pilot_research_operations%ROWTYPE; j public.intelligence_research_jobs%ROWTYPE;
BEGIN
  SELECT * INTO STRICT o FROM public.intelligence_pilot_research_operations WHERE workspace_id=target_workspace AND job_id=target_job;
  SELECT * INTO STRICT j FROM public.intelligence_research_jobs WHERE workspace_id=target_workspace AND id=target_job;
  IF (SELECT count(*) FROM public.identity_audit_events WHERE workspace_id=target_workspace AND action='billing.pilot.reservation_held' AND target_type='pilot_reservation' AND target_id=o.reservation_id::text)<>1
    OR NOT EXISTS(SELECT 1 FROM public.identity_audit_events WHERE workspace_id=target_workspace AND action='billing.pilot.reservation_held' AND target_type='pilot_reservation' AND target_id=o.reservation_id::text AND actor_kind='user' AND actor_user_id=j.requested_by AND metadata='{"producer":"intelligence","lines":1}'::jsonb)
    OR (SELECT count(*) FROM public.identity_audit_events WHERE workspace_id=target_workspace AND action='intelligence.research.queued' AND target_type='research_job' AND target_id=target_job::text)<>1
    OR NOT EXISTS(SELECT 1 FROM public.identity_audit_events WHERE workspace_id=target_workspace AND action='intelligence.research.queued' AND target_type='research_job' AND target_id=target_job::text AND actor_kind='user' AND actor_user_id=j.requested_by AND metadata='{"outcome":"queued"}'::jsonb)
  THEN RAISE EXCEPTION 'Research acceptance lacks exact audit evidence' USING ERRCODE='23514'; END IF;
  IF (SELECT count(*) FROM public.identity_audit_events WHERE workspace_id=target_workspace AND action='billing.pilot.settled' AND target_type='pilot_reservation' AND target_id=o.reservation_id::text)
    <> (CASE WHEN o.final_revision_id IS NULL THEN 0 ELSE 1 END)
    OR (o.final_revision_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.identity_audit_events WHERE workspace_id=target_workspace AND action='billing.pilot.settled' AND target_type='pilot_reservation' AND target_id=o.reservation_id::text AND actor_kind='system' AND actor_user_id IS NULL AND metadata='{"producer":"intelligence","lines":1}'::jsonb))
  THEN RAISE EXCEPTION 'Research settlement lacks exact audit evidence' USING ERRCODE='23514'; END IF;
END;
$$;

CREATE FUNCTION public.intelligence_research_assert_acceptance_birth(target_workspace uuid,target_job uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE o public.intelligence_pilot_research_operations%ROWTYPE;
BEGIN
  PERFORM 1 FROM public.identity_workspaces WHERE id=target_workspace FOR UPDATE;
  SELECT * INTO STRICT o FROM public.intelligence_pilot_research_operations WHERE workspace_id=target_workspace AND job_id=target_job;
  PERFORM 1 FROM public.billing_pilot_grants WHERE id=o.grant_id FOR UPDATE;
  PERFORM 1 FROM public.identity_memberships m JOIN public.intelligence_research_jobs j ON j.workspace_id=m.workspace_id AND j.requested_by=m.user_id WHERE j.workspace_id=target_workspace AND j.id=target_job FOR KEY SHARE OF m;
  PERFORM 1 FROM public.intelligence_mutation_receipts r JOIN public.intelligence_research_jobs j ON j.workspace_id=r.workspace_id AND j.requested_by=r.actor_id WHERE j.workspace_id=target_workspace AND j.id=target_job AND r.operation='research.create' AND r.result->>'id'=j.id::text FOR SHARE OF r;

  IF NOT EXISTS(
    SELECT 1 FROM public.intelligence_research_jobs j
    JOIN public.identity_workspaces w ON w.id=j.workspace_id AND w.owner_user_id=j.requested_by
    JOIN public.identity_memberships m ON m.workspace_id=w.id AND m.user_id=j.requested_by
    JOIN public.billing_pilot_grants g ON g.id=o.grant_id AND g.workspace_id=w.id AND g.state='active'
    WHERE j.workspace_id=target_workspace AND j.id=target_job
      AND EXISTS(SELECT 1 FROM public.intelligence_mutation_receipts r WHERE r.workspace_id=j.workspace_id AND r.actor_id=j.requested_by AND r.operation='research.create' AND r.state='committed' AND r.result->>'id'=j.id::text)
  ) THEN RAISE EXCEPTION 'Research admission lacks current owner, grant or receipt' USING ERRCODE='23514'; END IF;
END;
$$;
CREATE FUNCTION public.intelligence_research_check_acceptance_birth()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.intelligence_research_assert_acceptance_birth(NEW.workspace_id,NEW.job_id);
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER research_acceptance_birth AFTER INSERT ON public.intelligence_pilot_research_operations
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_check_acceptance_birth();

CREATE FUNCTION public.intelligence_research_guard_audit_identity()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM public.intelligence_pilot_research_operations o WHERE o.workspace_id=OLD.workspace_id
    AND ((OLD.target_type='pilot_reservation' AND OLD.target_id=o.reservation_id::text AND OLD.action IN ('billing.pilot.reservation_held','billing.pilot.settled'))
      OR (OLD.target_type='research_job' AND OLD.target_id=o.job_id::text AND OLD.action='intelligence.research.queued')))
  THEN RAISE EXCEPTION 'Research accounting audit is immutable' USING ERRCODE='55000'; END IF;
  RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END;
$$;
CREATE TRIGGER research_audit_identity BEFORE UPDATE OR DELETE ON public.identity_audit_events
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_audit_identity();

CREATE FUNCTION public.intelligence_research_check_audit_family()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o public.intelligence_pilot_research_operations%ROWTYPE;
BEGIN
  FOR o IN SELECT * FROM public.intelligence_pilot_research_operations WHERE workspace_id=NEW.workspace_id
    AND ((NEW.target_type='pilot_reservation' AND NEW.target_id=reservation_id::text) OR (NEW.target_type='research_job' AND NEW.target_id=job_id::text))
  LOOP
    PERFORM public.intelligence_research_assert_family(o.workspace_id,o.job_id);
    PERFORM public.intelligence_research_assert_audits(o.workspace_id,o.job_id);
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER research_audit_commit AFTER INSERT OR UPDATE ON public.identity_audit_events
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_check_audit_family();
CREATE TRIGGER research_audits_no_truncate BEFORE TRUNCATE ON public.identity_audit_events
FOR EACH STATEMENT EXECUTE FUNCTION public.intelligence_research_guard_billing_truncate();
