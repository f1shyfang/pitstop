-- A dispatch authorization must commit before any provider call. Checking only
-- INSERT preserves the original commitment after later revocation/lease expiry.
CREATE FUNCTION public.intelligence_research_assert_authorization_birth(target_workspace uuid,target_job uuid,target_child smallint)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM public.identity_workspaces WHERE id=target_workspace FOR UPDATE;
  PERFORM 1 FROM public.billing_pilot_grants g JOIN public.intelligence_pilot_research_operations o ON o.grant_id=g.id WHERE o.workspace_id=target_workspace AND o.job_id=target_job FOR UPDATE OF g;
  PERFORM 1 FROM public.identity_memberships m JOIN public.intelligence_research_jobs j ON j.workspace_id=m.workspace_id AND j.requested_by=m.user_id WHERE j.workspace_id=target_workspace AND j.id=target_job FOR KEY SHARE OF m;
  PERFORM 1 FROM public.intelligence_research_jobs WHERE workspace_id=target_workspace AND id=target_job FOR UPDATE;
  PERFORM 1 FROM public.intelligence_competitors t JOIN public.intelligence_research_children c ON c.workspace_id=t.workspace_id AND c.competitor_id=t.id WHERE c.workspace_id=target_workspace AND c.job_id=target_job AND c.child_ordinal=target_child FOR UPDATE OF t;
  IF NOT EXISTS(
    SELECT 1 FROM public.intelligence_research_authorizations au
    JOIN public.intelligence_research_children c USING(workspace_id,job_id,child_ordinal)
    JOIN public.intelligence_pilot_research_operations o USING(workspace_id,job_id)
    JOIN public.intelligence_research_jobs j ON j.workspace_id=au.workspace_id AND j.id=au.job_id
    JOIN public.identity_workspaces w ON w.id=au.workspace_id
    JOIN public.identity_memberships m ON m.workspace_id=w.id AND m.user_id=j.requested_by
    JOIN public.billing_pilot_grants g ON g.id=o.grant_id AND g.workspace_id=o.workspace_id
    JOIN public.billing_pilot_reservations r ON r.id=o.reservation_id AND r.workspace_id=o.workspace_id
    JOIN public.billing_pilot_reservation_lines l ON l.reservation_id=r.id AND l.workspace_id=r.workspace_id AND l.meter='intelligence.research'
    WHERE au.workspace_id=target_workspace AND au.job_id=target_job AND au.child_ordinal=target_child AND au.request_digest=c.request_digest
      AND o.final_revision_id IS NULL AND o.cancel_requested_at IS NULL AND au.producer_version=o.producer_version
      AND j.state='running' AND j.attempt=1 AND j.fencing_token=au.execution_fence
      AND j.lease_until=au.execution_lease_until AND au.execution_lease_until>clock_timestamp()
      AND au.authorized_at<=clock_timestamp() AND w.owner_user_id=j.requested_by
      AND g.state='active' AND r.state='held' AND l.held=1 AND l.committed=0 AND l.released=0
      AND NOT EXISTS(SELECT 1 FROM public.intelligence_research_finalities f WHERE f.workspace_id=au.workspace_id AND f.job_id=au.job_id AND f.child_ordinal=au.child_ordinal)
      AND (c.target_kind='source' OR EXISTS(SELECT 1 FROM public.intelligence_competitors t WHERE t.workspace_id=c.workspace_id AND t.id=c.competitor_id AND t.version=c.target_version AND t.archived_at IS NULL))
  ) THEN RAISE EXCEPTION 'Research dispatch lacks current committed authority' USING ERRCODE='23514'; END IF;
END;
$$;
CREATE FUNCTION public.intelligence_research_check_authorization_birth()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.intelligence_research_assert_authorization_birth(NEW.workspace_id,NEW.job_id,NEW.child_ordinal);
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER research_authorization_birth AFTER INSERT ON public.intelligence_research_authorizations
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_check_authorization_birth();
