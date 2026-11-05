-- Integration draft: requires the generated nullable source_class column/check.
-- Backfill only retained revision provenance; do not inspect or restore content.
UPDATE public.intelligence_evidence_revisions r SET source_class = CASE
  WHEN r.origin='manual' AND e.origin='manual' AND r.provider IS NULL AND r.provider_version IS NULL
    AND e.kind IN ('manual_customer','trend_source') THEN 'manual_observation'
  WHEN r.origin='provider' AND e.origin='provider' AND r.provider='tavily'
    AND e.kind IN ('manual_customer','trend_source') THEN 'discovered_source'
  WHEN r.origin='provider' AND e.origin='provider' AND r.provider='meta_ad_library'
    AND e.kind='competitor_ad' THEN 'competitor_ad'
  ELSE NULL END
FROM public.intelligence_evidence e
WHERE e.workspace_id=r.workspace_id AND e.id=r.evidence_id;

CREATE FUNCTION public.intelligence_guard_revision_source_class()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE evidence_kind text; evidence_origin text;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF ROW(NEW.workspace_id,NEW.evidence_id,NEW.revision,NEW.source_class,NEW.origin,NEW.provider,NEW.provider_version)
      IS DISTINCT FROM ROW(OLD.workspace_id,OLD.evidence_id,OLD.revision,OLD.source_class,OLD.origin,OLD.provider,OLD.provider_version) THEN
      RAISE EXCEPTION 'Evidence revision provenance is immutable' USING ERRCODE='55000';
    END IF;
    -- Excerpt/payload/reference/external identity clearing remains legal.
    RETURN NEW;
  END IF;
  SELECT kind,origin INTO evidence_kind,evidence_origin FROM public.intelligence_evidence
    WHERE workspace_id=NEW.workspace_id AND id=NEW.evidence_id FOR UPDATE;
  IF NOT FOUND OR NEW.source_class IS NULL OR evidence_origin IS DISTINCT FROM NEW.origin THEN
    RAISE EXCEPTION 'New evidence revision requires known provenance' USING ERRCODE='23514';
  END IF;
  IF (
    (NEW.origin='manual' AND NEW.provider IS NULL AND NEW.provider_version IS NULL
      AND ((evidence_kind='manual_customer' AND NEW.source_class IN ('manual_review','manual_observation'))
        OR (evidence_kind='trend_source' AND NEW.source_class='manual_observation')))
    OR (NEW.origin='provider' AND NEW.provider='tavily' AND NEW.source_class='discovered_source' AND evidence_kind IN ('manual_customer','trend_source'))
    OR (NEW.origin='provider' AND NEW.provider='meta_ad_library' AND NEW.source_class='competitor_ad' AND evidence_kind='competitor_ad')
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Evidence source class differs from provenance' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM public.intelligence_evidence_revisions r
    WHERE r.workspace_id=NEW.workspace_id AND r.evidence_id=NEW.evidence_id
      AND r.source_class IS DISTINCT FROM NEW.source_class) THEN
    RAISE EXCEPTION 'Evidence correction cannot change its source class' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER intelligence_revision_source_class_guard BEFORE INSERT OR UPDATE ON public.intelligence_evidence_revisions
FOR EACH ROW EXECUTE FUNCTION public.intelligence_guard_revision_source_class();
