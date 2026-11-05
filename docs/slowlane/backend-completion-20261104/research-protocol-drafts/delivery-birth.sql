-- Only newly inserted facts are checked for current usability. Later erasure
-- cannot undo the already committed fact of delivery.
CREATE FUNCTION public.intelligence_research_assert_delivery_birth(target_workspace uuid,target_delivery uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE d public.intelligence_research_deliveries%ROWTYPE;
BEGIN
  PERFORM 1 FROM public.identity_workspaces WHERE id=target_workspace FOR UPDATE;
  SELECT * INTO d FROM public.intelligence_research_deliveries WHERE workspace_id=target_workspace AND delivery_id=target_delivery;
  IF NOT FOUND THEN RAISE EXCEPTION 'Research delivery disappeared before commit' USING ERRCODE='23514'; END IF;
  PERFORM 1 FROM public.intelligence_research_batches WHERE workspace_id=d.workspace_id AND id=d.batch_id FOR UPDATE;
  PERFORM 1 FROM public.intelligence_evidence WHERE workspace_id=d.workspace_id AND id=d.evidence_id FOR UPDATE;
  PERFORM 1 FROM public.intelligence_evidence_revisions WHERE workspace_id=d.workspace_id AND evidence_id=d.evidence_id AND revision=d.revision FOR UPDATE;
  IF d.target_type='competitor' THEN
    PERFORM 1 FROM public.intelligence_competitors WHERE workspace_id=d.workspace_id AND id=d.target_id FOR UPDATE;
  END IF;
  IF NOT EXISTS(
    SELECT 1 FROM public.intelligence_research_children c
    JOIN public.intelligence_research_finalities f USING(workspace_id,job_id,child_ordinal)
    JOIN public.intelligence_research_jobs j ON j.workspace_id=c.workspace_id AND j.id=c.job_id
    JOIN public.intelligence_research_batches b ON b.workspace_id=d.workspace_id AND b.id=d.batch_id AND b.job_id=d.job_id
    JOIN public.intelligence_batch_observations bo ON
      ROW(bo.workspace_id,bo.batch_id,bo.evidence_id,bo.revision,bo.target_type,bo.target_id,bo.target_version)=
      ROW(d.workspace_id,d.batch_id,d.evidence_id,d.revision,d.target_type,d.target_id,d.target_version)
    JOIN public.intelligence_evidence e ON e.workspace_id=d.workspace_id AND e.id=d.evidence_id
    JOIN public.intelligence_evidence_revisions er ON er.workspace_id=d.workspace_id AND er.evidence_id=d.evidence_id AND er.revision=d.revision
    WHERE c.workspace_id=d.workspace_id AND c.job_id=d.job_id AND c.child_ordinal=d.child_ordinal
      AND f.terminal_kind='result' AND f.producer_version=d.producer_version
      AND e.redacted_at IS NULL AND e.current_revision=d.revision AND e.origin='provider'
      AND er.origin='provider' AND er.provider=c.provider AND er.provider_version IS NOT NULL
      AND length(btrim(er.excerpt,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'))>0
      AND er.reference_url ~ '^https?://[^[:space:]/?#@]+([/?#][^[:space:]]*)?$'
      AND ((c.target_kind='source' AND d.target_type='source' AND d.target_id=d.job_id AND d.target_version=1
        AND er.source_class='discovered_source' AND e.kind IN ('manual_customer','trend_source'))
        OR (c.target_kind='competitor' AND d.target_type='competitor' AND d.target_id=c.competitor_id AND d.target_version=c.target_version
          AND er.source_class='competitor_ad' AND e.kind='competitor_ad'
          AND EXISTS(SELECT 1 FROM public.intelligence_competitors t WHERE t.workspace_id=c.workspace_id AND t.id=c.competitor_id AND t.version=c.target_version AND t.archived_at IS NULL)))
  ) THEN RAISE EXCEPTION 'New research delivery is not a usable current observation' USING ERRCODE='23514'; END IF;
END;
$$;
CREATE FUNCTION public.intelligence_research_check_delivery_birth()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.intelligence_research_assert_delivery_birth(NEW.workspace_id,NEW.delivery_id);
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER research_delivery_birth AFTER INSERT ON public.intelligence_research_deliveries
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_check_delivery_birth();

-- Owning-batch membership is historical identity. Mutable batch counts/outcome
-- can change while children arrive, but a batch cannot be reassigned afterwards.
CREATE FUNCTION public.intelligence_research_guard_batch_binding()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.workspace_id,NEW.id,NEW.job_id) IS DISTINCT FROM ROW(OLD.workspace_id,OLD.id,OLD.job_id)
    AND EXISTS(SELECT 1 FROM public.intelligence_research_deliveries WHERE workspace_id=OLD.workspace_id AND batch_id=OLD.id)
  THEN RAISE EXCEPTION 'Delivered research batch ownership is immutable' USING ERRCODE='55000'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER research_batch_binding BEFORE UPDATE ON public.intelligence_research_batches
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_batch_binding();
