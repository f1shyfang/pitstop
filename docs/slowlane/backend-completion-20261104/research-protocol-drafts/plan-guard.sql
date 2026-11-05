-- Unallocated integration draft; not a substitute for terminal/audit/usage guards.
CREATE FUNCTION public.intelligence_research_assert_plan(target_workspace uuid, target_job uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  j public.intelligence_research_jobs%ROWTYPE;
  o public.intelligence_pilot_research_operations%ROWTYPE;
  r public.billing_pilot_reservations%ROWTYPE;
  child_count integer; first_ordinal integer; last_ordinal integer;
  expected_intent jsonb;
BEGIN
  SELECT * INTO j FROM public.intelligence_research_jobs WHERE workspace_id=target_workspace AND id=target_job;
  IF NOT FOUND OR j.accounting_protocol IS DISTINCT FROM 'pilot_research_v1' THEN
    RAISE EXCEPTION 'Research pilot job is missing' USING ERRCODE='23514';
  END IF;
  SELECT * INTO o FROM public.intelligence_pilot_research_operations WHERE workspace_id=target_workspace AND job_id=target_job;
  IF NOT FOUND THEN RAISE EXCEPTION 'Research acceptance is missing' USING ERRCODE='23514'; END IF;
  SELECT * INTO r FROM public.billing_pilot_reservations WHERE id=o.reservation_id;
  IF NOT FOUND OR ROW(r.workspace_id,r.grant_id,r.operation_id,r.producer,r.job_or_resource_id,r.policy_hash,r.intent_hash)
    IS DISTINCT FROM ROW(target_workspace,o.grant_id,target_job,'intelligence'::varchar,target_job::text,o.policy_hash,o.intent_hash)
    OR j.billing_reference IS DISTINCT FROM r.id::text THEN
    RAISE EXCEPTION 'Research reservation binding differs' USING ERRCODE='23514';
  END IF;
  IF j.generation<=0 OR j.config_revision !~ '^[0-9a-f]{64}$'
    OR j.type NOT IN ('customer_sources','trend_sources','competitor_ads')
    OR j.provider IS DISTINCT FROM (CASE WHEN j.type='competitor_ads' THEN 'meta_ad_library' ELSE 'tavily' END)
    OR (j.type<>'competitor_ads' AND o.planned_count<>1) THEN
    RAISE EXCEPTION 'Research type and provider differ' USING ERRCODE='23514';
  END IF;
  SELECT count(*)::integer,min(child_ordinal),max(child_ordinal)
    INTO child_count,first_ordinal,last_ordinal
    FROM public.intelligence_research_children WHERE workspace_id=target_workspace AND job_id=target_job;
  IF child_count<>o.planned_count OR first_ordinal<>0 OR last_ordinal<>child_count-1
    OR EXISTS(SELECT 1 FROM public.intelligence_research_children c WHERE c.workspace_id=target_workspace AND c.job_id=target_job
      AND (c.provider IS DISTINCT FROM j.provider OR c.target_kind IS DISTINCT FROM (CASE WHEN j.type='competitor_ads' THEN 'competitor' ELSE 'source' END)))
    OR o.plan_hash IS DISTINCT FROM public.intelligence_research_plan_hash(target_workspace,target_job) THEN
    RAISE EXCEPTION 'Research child plan is incomplete' USING ERRCODE='23514';
  END IF;
  expected_intent:=jsonb_build_object('protocol','pilot_research_v1','jobId',j.id::text,'type',j.type,
    'configRevision',j.config_revision,'generation',j.generation,'provider',j.provider,
    'plannedCount',o.planned_count,'planHash',o.plan_hash);
  IF r.intent_json IS DISTINCT FROM expected_intent OR r.intent_hash IS DISTINCT FROM encode(digest(public.intelligence_research_canonical_json(expected_intent),'sha256'),'hex') THEN
    RAISE EXCEPTION 'Research intent differs from persisted plan' USING ERRCODE='23514';
  END IF;
  IF (SELECT count(*) FROM public.billing_pilot_reservation_lines WHERE reservation_id=r.id)<>1
    OR NOT EXISTS(SELECT 1 FROM public.billing_pilot_reservation_lines l WHERE l.reservation_id=r.id AND l.workspace_id=target_workspace
      AND l.meter='intelligence.research' AND l.requested=1 AND l.approved_growth=0) THEN
    RAISE EXCEPTION 'Research requires exactly one lifetime unit' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.intelligence_research_request_bindings b WHERE b.workspace_id=target_workspace AND b.job_id=target_job AND b.actor_id=j.requested_by) THEN
    RAISE EXCEPTION 'Research permanent request binding is missing' USING ERRCODE='23514';
  END IF;
END;
$$;
