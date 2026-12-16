ALTER TABLE "intelligence_research_batches" DROP CONSTRAINT "intelligence_research_batches_workspace_id_job_id_key";--> statement-breakpoint
ALTER TABLE "intelligence_invalidation_outbox" ADD COLUMN "research_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "intelligence_research_batches" ADD COLUMN "child_ordinal" smallint;--> statement-breakpoint
ALTER TABLE "intelligence_research_finalities" ADD COLUMN "result_generation" integer;--> statement-breakpoint
ALTER TABLE "intelligence_invalidation_outbox" ADD CONSTRAINT "intelligence_outbox_research_batch_fk" FOREIGN KEY ("workspace_id","research_batch_id") REFERENCES "public"."intelligence_research_batches"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "intelligence_outbox_research_generation_uq" ON "intelligence_invalidation_outbox" USING btree ("workspace_id","generation") WHERE "intelligence_invalidation_outbox"."research_batch_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "intelligence_research_batches" ADD CONSTRAINT "intelligence_research_batches_child_uq" UNIQUE NULLS NOT DISTINCT("workspace_id","job_id","child_ordinal");--> statement-breakpoint
ALTER TABLE "intelligence_research_children" ADD CONSTRAINT "intelligence_research_child_competitor_uq" UNIQUE("workspace_id","job_id","competitor_id");--> statement-breakpoint
ALTER TABLE "intelligence_invalidation_outbox" ADD CONSTRAINT "intelligence_outbox_research_batch_ck" CHECK ("intelligence_invalidation_outbox"."research_batch_id" IS NULL OR ("intelligence_invalidation_outbox"."event_protocol"='research_use_v1' AND "intelligence_invalidation_outbox"."event_type"='corrected' AND "intelligence_invalidation_outbox"."destination"='planning' AND "intelligence_invalidation_outbox"."evidence_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "intelligence_research_batches" ADD CONSTRAINT "intelligence_research_batches_child_ck" CHECK (child_ordinal IS NULL OR (child_ordinal >= 0 AND child_ordinal <= 9));

--> statement-breakpoint
-- Existing and non-competitor batches keep one unnumbered slot. A new Pilot
-- competitor batch belongs to exactly one planned and authorized target.
CREATE FUNCTION public.intelligence_research_bind_batch_child()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE competitor_job boolean;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF ROW(NEW.workspace_id,NEW.job_id,NEW.id,NEW.child_ordinal)
       IS NOT DISTINCT FROM ROW(OLD.workspace_id,OLD.job_id,OLD.id,OLD.child_ordinal)
    THEN RETURN NEW; END IF;
    IF NEW.child_ordinal IS NOT NULL OR OLD.child_ordinal IS NOT NULL THEN
      RAISE EXCEPTION 'A child batch cannot be reassigned' USING ERRCODE='55000';
    END IF;
  END IF;
  SELECT j.type='competitor_ads' AND j.accounting_protocol='pilot_research_v1'
    INTO competitor_job FROM public.intelligence_research_jobs j
    WHERE j.workspace_id=NEW.workspace_id AND j.id=NEW.job_id;
  IF competitor_job IS DISTINCT FROM (NEW.child_ordinal IS NOT NULL) THEN
    RAISE EXCEPTION 'Research batch scope differs from job' USING ERRCODE='23514';
  END IF;
  IF competitor_job AND (NOT EXISTS (
    SELECT 1 FROM public.intelligence_research_children c
    JOIN public.intelligence_research_authorizations au USING(workspace_id,job_id,child_ordinal)
    JOIN public.intelligence_pilot_research_operations o USING(workspace_id,job_id)
    JOIN public.intelligence_research_jobs j ON j.workspace_id=c.workspace_id AND j.id=c.job_id
    JOIN public.intelligence_workspace_state s ON s.workspace_id=j.workspace_id
    WHERE c.workspace_id=NEW.workspace_id AND c.job_id=NEW.job_id
      AND s.generation=coalesce((SELECT max(f.result_generation)
        FROM public.intelligence_research_finalities f
        WHERE f.workspace_id=c.workspace_id AND f.job_id=c.job_id),j.generation)
      AND c.child_ordinal=NEW.child_ordinal AND c.target_kind='competitor'
      AND o.final_revision_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM public.intelligence_research_finalities f
        WHERE f.workspace_id=c.workspace_id AND f.job_id=c.job_id AND f.child_ordinal=c.child_ordinal)
  ) OR EXISTS (
    SELECT 1 FROM public.intelligence_research_batches b
    WHERE b.workspace_id=NEW.workspace_id AND b.job_id=NEW.job_id AND b.child_ordinal IS NULL
  )) THEN
    RAISE EXCEPTION 'Research batch requires its authorized competitor child' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER research_batch_child BEFORE INSERT OR UPDATE OF workspace_id,job_id,id,child_ordinal
ON public.intelligence_research_batches
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_bind_batch_child();

--> statement-breakpoint
-- Apply the new binding at birth only. Previously committed deliveries keep
-- their original unnumbered batches and immutable accounting facts.
CREATE FUNCTION public.intelligence_research_bind_delivery_child()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.target_type='competitor' AND NOT EXISTS (
    SELECT 1 FROM public.intelligence_research_batches b
    WHERE b.workspace_id=NEW.workspace_id AND b.job_id=NEW.job_id AND b.id=NEW.batch_id
      AND b.child_ordinal=NEW.child_ordinal
  ) THEN
    RAISE EXCEPTION 'Research delivery differs from its child batch' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER research_delivery_child BEFORE INSERT ON public.intelligence_research_deliveries
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_bind_delivery_child();

--> statement-breakpoint
-- The shared outbox may be retried and acknowledged, but a correction
-- cannot be reassigned to another batch that also observed the same ad.
CREATE FUNCTION public.intelligence_research_bind_correction()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.research_batch_id IS DISTINCT FROM OLD.research_batch_id THEN
      RAISE EXCEPTION 'Research correction binding immutable' USING ERRCODE='23514';
    END IF;
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.intelligence_research_deliveries d
      JOIN public.intelligence_research_batches b ON b.workspace_id=d.workspace_id
        AND b.id=d.batch_id AND b.job_id=d.job_id AND b.child_ordinal=d.child_ordinal
      WHERE d.workspace_id=NEW.workspace_id AND d.batch_id=NEW.research_batch_id
        AND d.target_type='competitor' AND d.evidence_id=NEW.evidence_id
        AND d.creation_transaction_id=txid_current()
  ) THEN
    RAISE EXCEPTION 'Research correction lacks its own delivery' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER research_correction_immutable BEFORE UPDATE OF research_batch_id
ON public.intelligence_invalidation_outbox
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_bind_correction();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER research_correction_delivery
AFTER INSERT ON public.intelligence_invalidation_outbox DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW.research_batch_id IS NOT NULL)
EXECUTE FUNCTION public.intelligence_research_bind_correction();

--> statement-breakpoint
-- Accepted generations never change. A correction in a delivered child may
-- advance the workspace, but cannot authorize unrelated changes or stale work.
-- This derived checkpoint is append-only and outside the v1 outcome hash.
CREATE FUNCTION public.intelligence_research_stamp_result_generation()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  expected integer;
  observed integer;
  corrections integer;
BEGIN
  IF NEW.result_generation IS NOT NULL THEN
    RAISE EXCEPTION 'Research result generation is server-derived' USING ERRCODE='23514';
  END IF;
  IF NEW.adapter_protocol<>'meta-ad-library/v1' OR NEW.terminal_kind<>'result'
    OR NOT EXISTS (
      SELECT 1 FROM public.intelligence_research_deliveries d
      WHERE d.workspace_id=NEW.workspace_id AND d.job_id=NEW.job_id
        AND d.child_ordinal=NEW.child_ordinal AND d.creation_transaction_id=txid_current()
    ) THEN RETURN NEW; END IF;

  SELECT coalesce((SELECT max(f.result_generation)
      FROM public.intelligence_research_finalities f
      WHERE f.workspace_id=j.workspace_id AND f.job_id=j.id),j.generation),s.generation
    INTO STRICT expected,observed FROM public.intelligence_research_jobs j
    JOIN public.intelligence_workspace_state s ON s.workspace_id=j.workspace_id
    WHERE j.workspace_id=NEW.workspace_id AND j.id=NEW.job_id
    FOR UPDATE OF s;
  IF observed=expected THEN RETURN NEW; END IF;

  SELECT count(DISTINCT i.generation) INTO corrections
    FROM public.intelligence_research_deliveries d
    JOIN public.intelligence_invalidation_outbox i
      ON i.workspace_id=d.workspace_id AND i.evidence_id=d.evidence_id AND i.research_batch_id=d.batch_id
    WHERE d.workspace_id=NEW.workspace_id AND d.job_id=NEW.job_id
      AND d.child_ordinal=NEW.child_ordinal AND d.creation_transaction_id=txid_current()
      AND i.generation>expected AND i.generation<=observed
      AND i.event_protocol='research_use_v1' AND i.event_type='corrected' AND i.destination='planning';
  IF observed-expected<>corrections THEN
    RAISE EXCEPTION 'Unrelated workspace change during research' USING ERRCODE='23514';
  END IF;
  NEW.result_generation:=observed;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER research_result_generation BEFORE INSERT ON public.intelligence_research_finalities
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_stamp_result_generation();

--> statement-breakpoint
-- The accepted plan has one source or one to ten distinct competitors.
-- Keep the 100-observation ceiling per child while holding one family unit.
CREATE OR REPLACE FUNCTION public.intelligence_research_assert_producer_facts(target_workspace uuid, target_job uuid)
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
  IF delivery_count>100*o.planned_count OR EXISTS (
    SELECT 1 FROM public.intelligence_research_deliveries
    WHERE workspace_id=target_workspace AND job_id=target_job
    GROUP BY child_ordinal HAVING count(*)>100
  ) OR EXISTS (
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
