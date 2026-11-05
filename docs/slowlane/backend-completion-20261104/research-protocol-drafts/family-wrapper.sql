-- Full COMMIT guard wraps the same producer-only proof used before settlement.
CREATE FUNCTION public.intelligence_research_assert_family(target_workspace uuid, target_job uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  o public.intelligence_pilot_research_operations%ROWTYPE;
  r public.billing_pilot_reservations%ROWTYPE;
  l public.billing_pilot_reservation_lines%ROWTYPE;
  a public.intelligence_research_aggregates%ROWTYPE;
  expected_decision text;
BEGIN
  expected_decision:=public.intelligence_research_assert_producer_facts(target_workspace,target_job);
  PERFORM public.intelligence_research_assert_audits(target_workspace,target_job);
  SELECT * INTO STRICT o FROM public.intelligence_pilot_research_operations WHERE workspace_id=target_workspace AND job_id=target_job;
  SELECT * INTO STRICT r FROM public.billing_pilot_reservations WHERE id=o.reservation_id;
  SELECT * INTO STRICT l FROM public.billing_pilot_reservation_lines WHERE reservation_id=r.id AND meter='intelligence.research';
  PERFORM public.intelligence_research_assert_usage(o.grant_id);
  IF expected_decision='held' THEN
    IF r.state<>'held'
      OR ROW(l.committed,l.held,l.released,l.producer_version) IS DISTINCT FROM ROW(0::bigint,1::bigint,0::bigint,0::bigint)
      OR EXISTS(SELECT 1 FROM public.billing_pilot_settlement_evidence WHERE reservation_id=r.id)
    THEN RAISE EXCEPTION 'Unknown research must retain the whole hold' USING ERRCODE='23514'; END IF;
    RETURN;
  END IF;
  SELECT * INTO STRICT a FROM public.intelligence_research_aggregates WHERE workspace_id=target_workspace AND job_id=target_job;
  IF r.state IS DISTINCT FROM (CASE WHEN expected_decision='capture' THEN 'captured' ELSE 'released' END)
    OR ROW(l.committed,l.held,l.released) IS DISTINCT FROM ROW((CASE WHEN expected_decision='capture' THEN 1 ELSE 0 END)::bigint,0::bigint,(CASE WHEN expected_decision='release' THEN 1 ELSE 0 END)::bigint)
    OR ROW(l.producer_version,l.evidence_revision,l.result_hash,l.resource_id,l.evidence_id)
      IS DISTINCT FROM ROW(a.producer_version,a.revision_id::text,a.result_hash,target_job::text,a.revision_id::text)
    OR (SELECT count(*) FROM public.billing_pilot_settlement_evidence WHERE reservation_id=r.id)<>1
    OR NOT EXISTS(SELECT 1 FROM public.billing_pilot_settlement_evidence e WHERE e.reservation_id=r.id AND e.workspace_id=target_workspace
      AND e.evidence_version=1 AND e.producer='intelligence' AND e.producer_operation_id=target_job
      AND e.evidence_revision=a.revision_id::text AND e.outcome=expected_decision
      AND e.result_hash=public.intelligence_research_billing_family_hash(a))
  THEN RAISE EXCEPTION 'Research aggregate and Billing settlement differ' USING ERRCODE='23514'; END IF;
END;
$$;
