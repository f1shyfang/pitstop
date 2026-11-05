-- Historical family integrity only. Birth authorization/usability and usage
-- projection guards are separate; mutable evidence content is never re-read here.
CREATE FUNCTION public.intelligence_research_assert_producer_facts(target_workspace uuid, target_job uuid)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  o public.intelligence_pilot_research_operations%ROWTYPE;
  a public.intelligence_research_aggregates%ROWTYPE;
  final_count integer;
  delivery_count integer;
  expected_decision text;
BEGIN
  -- Serialize even raw SQL finality writes before reading a complete family.
  -- The application takes this same prefix before any producer mutation.
  PERFORM 1 FROM public.identity_workspaces WHERE id=target_workspace FOR UPDATE;
  SELECT * INTO o FROM public.intelligence_pilot_research_operations WHERE workspace_id=target_workspace AND job_id=target_job;
  IF o.job_id IS NULL THEN RAISE EXCEPTION 'Research acceptance is missing' USING ERRCODE='23514'; END IF;
  PERFORM 1 FROM public.billing_pilot_grants WHERE id=o.grant_id AND workspace_id=target_workspace FOR UPDATE;
  PERFORM 1 FROM public.billing_pilot_usage WHERE grant_id=o.grant_id AND meter='intelligence.research' FOR UPDATE;
  PERFORM 1 FROM public.intelligence_pilot_research_operations WHERE workspace_id=target_workspace AND job_id=target_job FOR UPDATE;
  PERFORM public.intelligence_research_assert_plan(target_workspace,target_job);
  SELECT * INTO STRICT o FROM public.intelligence_pilot_research_operations WHERE workspace_id=target_workspace AND job_id=target_job;
  IF EXISTS (
    SELECT 1 FROM public.intelligence_research_authorizations au
    JOIN public.intelligence_research_children c USING(workspace_id,job_id,child_ordinal)
    WHERE au.workspace_id=target_workspace AND au.job_id=target_job
      AND (au.request_digest IS DISTINCT FROM c.request_digest OR au.producer_version>o.producer_version)
  ) THEN RAISE EXCEPTION 'Research dispatch differs from accepted child' USING ERRCODE='23514'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.intelligence_research_finalities f
    JOIN public.intelligence_research_children c USING(workspace_id,job_id,child_ordinal)
    LEFT JOIN public.intelligence_research_authorizations au USING(workspace_id,job_id,child_ordinal)
    WHERE f.workspace_id=target_workspace AND f.job_id=target_job AND (
      f.adapter_protocol IS DISTINCT FROM c.adapter_protocol
      OR f.producer_version>o.producer_version OR f.reconciliation_epoch>o.reconciliation_epoch
      OR (f.terminal_kind='not_submitted' AND au.dispatch_id IS NOT NULL)
      OR (f.terminal_kind<>'not_submitted' AND (au.dispatch_id IS DISTINCT FROM f.dispatch_id OR f.producer_version<au.producer_version))
      OR f.outcome_hash IS DISTINCT FROM public.intelligence_research_finality_hash(f)
    )
  ) THEN RAISE EXCEPTION 'Research child finality differs from persisted facts' USING ERRCODE='23514'; END IF;
  SELECT count(*)::integer INTO delivery_count FROM public.intelligence_research_deliveries WHERE workspace_id=target_workspace AND job_id=target_job;
  IF delivery_count>100 OR EXISTS (
    SELECT 1 FROM public.intelligence_research_deliveries d
    JOIN public.intelligence_research_children c USING(workspace_id,job_id,child_ordinal)
    LEFT JOIN public.intelligence_research_finalities f USING(workspace_id,job_id,child_ordinal)
    LEFT JOIN public.intelligence_research_batches b ON b.workspace_id=d.workspace_id AND b.id=d.batch_id
    WHERE d.workspace_id=target_workspace AND d.job_id=target_job AND (
      f.terminal_kind IS DISTINCT FROM 'result' OR d.producer_version IS DISTINCT FROM f.producer_version
      OR b.job_id IS DISTINCT FROM d.job_id OR d.target_type IS DISTINCT FROM c.target_kind
      OR (c.target_kind='competitor' AND ROW(d.target_id,d.target_version) IS DISTINCT FROM ROW(c.competitor_id,c.target_version))
      OR (c.target_kind='source' AND ROW(d.target_id,d.target_version) IS DISTINCT FROM ROW(target_job,1))
    )
  ) THEN RAISE EXCEPTION 'Research delivery lacks its final persisted observation' USING ERRCODE='23514'; END IF;
  SELECT count(*)::integer INTO final_count FROM public.intelligence_research_finalities WHERE workspace_id=target_workspace AND job_id=target_job;
  SELECT * INTO a FROM public.intelligence_research_aggregates WHERE workspace_id=target_workspace AND job_id=target_job;
  IF final_count<o.planned_count THEN
    IF a.revision_id IS NOT NULL OR o.final_revision_id IS NOT NULL THEN
      RAISE EXCEPTION 'Unknown research cannot have a final aggregate' USING ERRCODE='23514';
    END IF;
    RETURN 'held';
  END IF;
  expected_decision:=CASE WHEN delivery_count>0 THEN 'capture' ELSE 'release' END;
  IF final_count<>o.planned_count OR a.revision_id IS NULL OR o.final_revision_id IS DISTINCT FROM a.revision_id
    OR a.producer_version IS DISTINCT FROM o.producer_version OR a.reconciliation_epoch IS DISTINCT FROM o.reconciliation_epoch
    OR a.decision IS DISTINCT FROM expected_decision
    OR a.result_hash IS DISTINCT FROM public.intelligence_research_aggregate_hash(a)
    OR EXISTS(SELECT 1 FROM public.intelligence_research_finalities f WHERE f.workspace_id=target_workspace AND f.job_id=target_job AND (f.producer_version>a.producer_version OR f.reconciliation_epoch>a.reconciliation_epoch))
  THEN RAISE EXCEPTION 'Known research requires its exact final aggregate' USING ERRCODE='23514'; END IF;
  RETURN expected_decision;
END;
$$;
