ALTER TABLE "intelligence_evidence_revisions" ADD COLUMN "window_start" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "intelligence_evidence_revisions" ADD COLUMN "window_end" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "intelligence_evidence_revisions" ADD COLUMN "limitations" varchar(2000);--> statement-breakpoint
ALTER TABLE "intelligence_insights" ADD COLUMN "window_start" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "intelligence_insights" ADD COLUMN "window_end" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "intelligence_insights" ADD COLUMN "limitations" varchar(2000);--> statement-breakpoint
ALTER TABLE "intelligence_insights" ADD COLUMN "method" varchar(2000);--> statement-breakpoint
ALTER TABLE "intelligence_insights" ADD COLUMN "sample_count" integer;--> statement-breakpoint
ALTER TABLE "intelligence_evidence_revisions" ADD CONSTRAINT "intelligence_revision_window_ck" CHECK ((window_start IS NULL AND window_end IS NULL) OR (window_start IS NOT NULL AND window_end IS NOT NULL AND isfinite(window_start) AND isfinite(window_end) AND window_start <= window_end));--> statement-breakpoint
ALTER TABLE "intelligence_evidence_revisions" ADD CONSTRAINT "intelligence_revision_limits_ck" CHECK (limitations IS NULL OR limitations::text ~ '[^[:space:]]'::text);--> statement-breakpoint
ALTER TABLE "intelligence_insights" ADD CONSTRAINT "intelligence_insight_window_ck" CHECK ((window_start IS NULL AND window_end IS NULL) OR (window_start IS NOT NULL AND window_end IS NOT NULL AND isfinite(window_start) AND isfinite(window_end) AND window_start <= window_end));--> statement-breakpoint
ALTER TABLE "intelligence_insights" ADD CONSTRAINT "intelligence_insight_limits_ck" CHECK (limitations IS NULL OR limitations::text ~ '[^[:space:]]'::text);--> statement-breakpoint
ALTER TABLE "intelligence_insights" ADD CONSTRAINT "intelligence_insight_method_ck" CHECK (method IS NULL OR method::text ~ '[^[:space:]]'::text);--> statement-breakpoint
ALTER TABLE "intelligence_insights" ADD CONSTRAINT "intelligence_insight_count_ck" CHECK (sample_count IS NULL OR (sample_count >= 1 AND sample_count <= 1000000));--> statement-breakpoint
ALTER TABLE "intelligence_insights" ADD CONSTRAINT "intelligence_insight_redacted_details_ck" CHECK (status::text <> 'redacted'::text OR (window_start IS NULL AND window_end IS NULL AND limitations IS NULL AND method IS NULL AND sample_count IS NULL));
--> statement-breakpoint
-- The nullable columns preserve existing incomplete records. New revisions
-- are classified by their locked head, never by an inferred observation date.
CREATE FUNCTION public.intelligence_guard_observation_window()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE head_kind text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF ROW(NEW.window_start,NEW.window_end,NEW.limitations)
      IS DISTINCT FROM ROW(OLD.window_start,OLD.window_end,OLD.limitations)
    AND NOT (
      NEW.window_start IS NULL AND NEW.window_end IS NULL AND NEW.limitations IS NULL
      AND NEW.excerpt IS NULL AND NEW.payload IS NULL AND NEW.reference_url IS NULL
      AND NEW.observed_at IS NULL AND NEW.external_id IS NULL AND NEW.dedupe_digest IS NULL
      AND EXISTS (SELECT 1 FROM public.intelligence_evidence_erasures c
        WHERE c.workspace_id=OLD.workspace_id AND c.evidence_id=OLD.evidence_id)
    ) THEN
      RAISE EXCEPTION 'observation_requires_new_revision' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.origin = 'manual' THEN
    SELECT kind INTO head_kind FROM public.intelligence_evidence
      WHERE workspace_id=NEW.workspace_id AND id=NEW.evidence_id AND redacted_at IS NULL
      FOR UPDATE;
    IF NOT FOUND OR (head_kind='trend_source' AND (
      NEW.source_class IS DISTINCT FROM 'manual_observation'
      OR NEW.window_start IS NULL OR NEW.window_end IS NULL OR NEW.limitations IS NULL
    )) OR NEW.window_end > clock_timestamp() + interval '5 minutes' THEN
      RAISE EXCEPTION 'invalid_manual_observation' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.window_start IS NOT NULL OR NEW.window_end IS NOT NULL OR NEW.limitations IS NOT NULL THEN
    RAISE EXCEPTION 'manual_observation_fields_only' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER intelligence_observation_window_guard
BEFORE INSERT OR UPDATE ON public.intelligence_evidence_revisions
FOR EACH ROW EXECUTE FUNCTION public.intelligence_guard_observation_window();
--> statement-breakpoint
-- Historical incomplete trends can still be marked stale, archived and
-- redacted. A new manual hypothesis or fresh acceptance needs a real window.
CREATE FUNCTION public.intelligence_guard_hypothesis_details()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.kind IS DISTINCT FROM OLD.kind OR NEW.derivation IS DISTINCT FROM OLD.derivation
      OR (OLD.status='redacted' AND NEW.status<>'redacted') THEN
      RAISE EXCEPTION 'insight_classification_changed' USING ERRCODE='23514';
    END IF;
    IF ROW(NEW.window_start,NEW.window_end,NEW.limitations,NEW.method,NEW.sample_count)
      IS DISTINCT FROM ROW(OLD.window_start,OLD.window_end,OLD.limitations,OLD.method,OLD.sample_count)
      AND NEW.status<>'redacted' AND (NEW.status<>'draft' OR NEW.version<>OLD.version+1)
    THEN
      RAISE EXCEPTION 'insight_details_require_draft_edit' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.status='redacted' THEN RETURN NEW; END IF;
  IF (NEW.kind='trend' AND
      ((NEW.derivation='manual' AND (TG_OP='INSERT' OR NEW.status='draft'))
        OR (NEW.status='accepted' AND (TG_OP='INSERT' OR OLD.status IS DISTINCT FROM 'accepted'))) AND
      (NEW.window_start IS NULL OR NEW.window_end IS NULL OR NEW.limitations IS NULL))
    OR NEW.window_end > clock_timestamp() + interval '5 minutes'
    OR (NEW.derivation<>'manual' AND (
      NEW.window_start IS NOT NULL OR NEW.window_end IS NOT NULL OR NEW.limitations IS NOT NULL
      OR NEW.method IS NOT NULL OR NEW.sample_count IS NOT NULL)) THEN
    RAISE EXCEPTION 'invalid_hypothesis_details' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER intelligence_hypothesis_details_guard
BEFORE INSERT OR UPDATE ON public.intelligence_insights
FOR EACH ROW EXECUTE FUNCTION public.intelligence_guard_hypothesis_details();
--> statement-breakpoint
-- An older client must never successfully clear a head while keeping its
-- observation window or limitations. All revisions are scrubbed together.
CREATE FUNCTION public.intelligence_check_observation_scrub()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM public.intelligence_evidence_revisions r
      WHERE r.workspace_id=NEW.workspace_id AND r.evidence_id=NEW.id
        AND (r.window_start IS NOT NULL OR r.window_end IS NOT NULL OR r.limitations IS NOT NULL)) THEN
    RAISE EXCEPTION 'observation_details_not_scrubbed' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER intelligence_observation_scrub_guard
AFTER UPDATE ON public.intelligence_evidence
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (OLD.redacted_at IS NULL AND NEW.redacted_at IS NOT NULL)
EXECUTE FUNCTION public.intelligence_check_observation_scrub();
