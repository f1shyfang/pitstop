CREATE TABLE "intelligence_audience_opportunities" (
	"validation_transaction_id" bigint DEFAULT txid_current() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"audience_id" uuid NOT NULL,
	"audience_version" integer NOT NULL,
	"insight_id" uuid NOT NULL,
	"insight_version" integer NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"status" varchar(16) DEFAULT 'active' NOT NULL,
	"created_by" uuid NOT NULL,
	"updated_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "intelligence_audience_opportunities_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "intelligence_opportunity_versions_ck" CHECK ("intelligence_audience_opportunities"."version">0 AND "intelligence_audience_opportunities"."audience_version">0 AND "intelligence_audience_opportunities"."insight_version">0),
	CONSTRAINT "intelligence_opportunity_status_ck" CHECK ("intelligence_audience_opportunities"."status" IN ('active','stale','archived'))
);
--> statement-breakpoint
CREATE TABLE "planning_campaign_research_review_bindings" (
	"creation_transaction_id" bigint DEFAULT txid_current() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"brief_id" uuid NOT NULL,
	"campaign_id" uuid NOT NULL,
	"selected_use_version" integer,
	"research_epoch" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "planning_campaign_research_review_bindings_workspace_id_brief_id_pk" PRIMARY KEY("workspace_id","brief_id"),
	CONSTRAINT "planning_research_review_epoch_ck" CHECK ("planning_campaign_research_review_bindings"."research_epoch">=0 AND ("planning_campaign_research_review_bindings"."selected_use_version" IS NULL OR ("planning_campaign_research_review_bindings"."selected_use_version">0 AND "planning_campaign_research_review_bindings"."selected_use_version"<="planning_campaign_research_review_bindings"."research_epoch")))
);
--> statement-breakpoint
CREATE TABLE "planning_campaign_research_use_sources" (
	"workspace_id" uuid NOT NULL,
	"campaign_id" uuid NOT NULL,
	"use_version" integer NOT NULL,
	"evidence_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	CONSTRAINT "planning_campaign_research_use_sources_workspace_id_campaign_id_use_version_evidence_id_revision_pk" PRIMARY KEY("workspace_id","campaign_id","use_version","evidence_id","revision")
);
--> statement-breakpoint
CREATE TABLE "planning_campaign_research_uses" (
	"workspace_id" uuid NOT NULL,
	"campaign_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"creation_transaction_id" bigint DEFAULT txid_current() NOT NULL,
	"is_current" boolean DEFAULT true NOT NULL,
	"opportunity_id" uuid NOT NULL,
	"opportunity_version" integer NOT NULL,
	"insight_id" uuid NOT NULL,
	"insight_version" integer NOT NULL,
	"audience_id" uuid NOT NULL,
	"audience_version" integer NOT NULL,
	"source_generation" integer NOT NULL,
	"state" varchar(16) DEFAULT 'current' NOT NULL,
	"linked_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"invalidated_generation" integer,
	CONSTRAINT "planning_campaign_research_uses_workspace_id_campaign_id_version_pk" PRIMARY KEY("workspace_id","campaign_id","version"),
	CONSTRAINT "planning_research_use_versions_ck" CHECK ("planning_campaign_research_uses"."version">0 AND "planning_campaign_research_uses"."opportunity_version">0 AND "planning_campaign_research_uses"."insight_version">0 AND "planning_campaign_research_uses"."audience_version">0 AND "planning_campaign_research_uses"."source_generation">0 AND ("planning_campaign_research_uses"."invalidated_generation" IS NULL OR "planning_campaign_research_uses"."invalidated_generation">="planning_campaign_research_uses"."source_generation")),
	CONSTRAINT "planning_research_use_state_ck" CHECK (("planning_campaign_research_uses"."state"='current' AND "planning_campaign_research_uses"."invalidated_generation" IS NULL) OR ("planning_campaign_research_uses"."state" IN ('stale','revoked') AND "planning_campaign_research_uses"."invalidated_generation" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "planning_intelligence_invalidation_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"destination" varchar(48) NOT NULL,
	"event_protocol" varchar(24) NOT NULL,
	"event_type" varchar(16) NOT NULL,
	"generation" integer NOT NULL,
	"applied_generation" integer NOT NULL,
	"evidence_id" uuid,
	"insight_id" uuid,
	"audience_id" uuid,
	"opportunity_id" uuid,
	"stale_count" integer NOT NULL,
	"revoked_count" integer NOT NULL,
	"checked_count" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "planning_intelligence_receipt_shape_ck" CHECK ("planning_intelligence_invalidation_receipts"."destination"='planning' AND "planning_intelligence_invalidation_receipts"."event_protocol" IN ('legacy','research_use_v1') AND "planning_intelligence_invalidation_receipts"."event_type" IN ('corrected','redacted','invalidated') AND "planning_intelligence_invalidation_receipts"."generation">0 AND "planning_intelligence_invalidation_receipts"."applied_generation">="planning_intelligence_invalidation_receipts"."generation" AND "planning_intelligence_invalidation_receipts"."stale_count">=0 AND "planning_intelligence_invalidation_receipts"."revoked_count">=0 AND "planning_intelligence_invalidation_receipts"."checked_count">="planning_intelligence_invalidation_receipts"."stale_count"+"planning_intelligence_invalidation_receipts"."revoked_count")
);
--> statement-breakpoint
ALTER TABLE "intelligence_invalidation_outbox" DROP CONSTRAINT "intelligence_invalidation_outbox_event_type_check";--> statement-breakpoint
ALTER TABLE "intelligence_invalidation_outbox" ADD COLUMN "event_protocol" varchar(24) DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
ALTER TABLE "intelligence_invalidation_outbox" ADD COLUMN "audience_id" uuid;--> statement-breakpoint
ALTER TABLE "intelligence_invalidation_outbox" ADD COLUMN "opportunity_id" uuid;--> statement-breakpoint
ALTER TABLE "planning_campaigns" ADD COLUMN "research_epoch" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "planning_campaigns" ADD COLUMN "research_epoch_transaction_id" bigint;--> statement-breakpoint
ALTER TABLE "intelligence_audience_opportunities" ADD CONSTRAINT "intelligence_audience_opportunities_workspace_id_identity_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."identity_workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_audience_opportunities" ADD CONSTRAINT "intelligence_audience_opportunities_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_audience_opportunities" ADD CONSTRAINT "intelligence_audience_opportunities_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_audience_opportunities" ADD CONSTRAINT "intelligence_opportunity_audience_fk" FOREIGN KEY ("workspace_id","audience_id") REFERENCES "public"."intelligence_audiences"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_audience_opportunities" ADD CONSTRAINT "intelligence_opportunity_insight_fk" FOREIGN KEY ("workspace_id","insight_id") REFERENCES "public"."intelligence_insights"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_campaign_research_review_bindings" ADD CONSTRAINT "planning_research_review_brief_fk" FOREIGN KEY ("brief_id","workspace_id","campaign_id") REFERENCES "public"."planning_briefs"("id","workspace_id","campaign_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_campaign_research_review_bindings" ADD CONSTRAINT "planning_research_review_use_fk" FOREIGN KEY ("workspace_id","campaign_id","selected_use_version") REFERENCES "public"."planning_campaign_research_uses"("workspace_id","campaign_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_campaign_research_use_sources" ADD CONSTRAINT "planning_research_source_use_fk" FOREIGN KEY ("workspace_id","campaign_id","use_version") REFERENCES "public"."planning_campaign_research_uses"("workspace_id","campaign_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_campaign_research_use_sources" ADD CONSTRAINT "planning_research_source_revision_fk" FOREIGN KEY ("workspace_id","evidence_id","revision") REFERENCES "public"."intelligence_evidence_revisions"("workspace_id","evidence_id","revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_campaign_research_uses" ADD CONSTRAINT "planning_campaign_research_uses_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_campaign_research_uses" ADD CONSTRAINT "planning_research_use_campaign_fk" FOREIGN KEY ("campaign_id","workspace_id") REFERENCES "public"."planning_campaigns"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_campaign_research_uses" ADD CONSTRAINT "planning_research_use_opportunity_fk" FOREIGN KEY ("workspace_id","opportunity_id") REFERENCES "public"."intelligence_audience_opportunities"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_campaign_research_uses" ADD CONSTRAINT "planning_research_use_insight_fk" FOREIGN KEY ("workspace_id","insight_id") REFERENCES "public"."intelligence_insights"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_campaign_research_uses" ADD CONSTRAINT "planning_research_use_audience_fk" FOREIGN KEY ("workspace_id","audience_id") REFERENCES "public"."intelligence_audiences"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "intelligence_outbox_tenant_event_uq" ON "intelligence_invalidation_outbox" USING btree ("workspace_id","id");--> statement-breakpoint
ALTER TABLE "planning_intelligence_invalidation_receipts" ADD CONSTRAINT "planning_intelligence_receipt_event_fk" FOREIGN KEY ("workspace_id","event_id") REFERENCES "public"."intelligence_invalidation_outbox"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "intelligence_opportunity_active_pair_uq" ON "intelligence_audience_opportunities" USING btree ("workspace_id","audience_id","insight_id") WHERE "intelligence_audience_opportunities"."status"='active';--> statement-breakpoint
CREATE UNIQUE INDEX "planning_research_current_use_uq" ON "planning_campaign_research_uses" USING btree ("workspace_id","campaign_id") WHERE "planning_campaign_research_uses"."is_current";--> statement-breakpoint
CREATE UNIQUE INDEX "planning_intelligence_event_receipt_uq" ON "planning_intelligence_invalidation_receipts" USING btree ("workspace_id","event_id","destination");--> statement-breakpoint
ALTER TABLE "intelligence_invalidation_outbox" ADD CONSTRAINT "intelligence_outbox_audience_fk" FOREIGN KEY ("workspace_id","audience_id") REFERENCES "public"."intelligence_audiences"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_invalidation_outbox" ADD CONSTRAINT "intelligence_outbox_opportunity_fk" FOREIGN KEY ("workspace_id","opportunity_id") REFERENCES "public"."intelligence_audience_opportunities"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_invalidation_outbox" ADD CONSTRAINT "intelligence_outbox_protocol_ck" CHECK ("intelligence_invalidation_outbox"."event_protocol" IN ('legacy','research_use_v1'));--> statement-breakpoint
ALTER TABLE "intelligence_invalidation_outbox" ADD CONSTRAINT "intelligence_outbox_v1_locator_ck" CHECK ("intelligence_invalidation_outbox"."event_protocol"='legacy' OR (num_nonnulls("intelligence_invalidation_outbox"."evidence_id","intelligence_invalidation_outbox"."insight_id","intelligence_invalidation_outbox"."audience_id","intelligence_invalidation_outbox"."opportunity_id")=1 AND (("intelligence_invalidation_outbox"."event_type" IN ('corrected','redacted') AND ("intelligence_invalidation_outbox"."evidence_id" IS NOT NULL OR "intelligence_invalidation_outbox"."insight_id" IS NOT NULL)) OR ("intelligence_invalidation_outbox"."event_type"='invalidated' AND ("intelligence_invalidation_outbox"."insight_id" IS NOT NULL OR "intelligence_invalidation_outbox"."audience_id" IS NOT NULL OR "intelligence_invalidation_outbox"."opportunity_id" IS NOT NULL)))));--> statement-breakpoint
ALTER TABLE "intelligence_invalidation_outbox" ADD CONSTRAINT "intelligence_outbox_event_ck" CHECK ("intelligence_invalidation_outbox"."event_type" in ('corrected','redacted','invalidated'));--> statement-breakpoint
ALTER TABLE "planning_campaigns" ADD CONSTRAINT "planning_campaign_research_epoch_ck" CHECK ("planning_campaigns"."research_epoch">=0);
--> statement-breakpoint
-- Existing events retain their exact binding. Only new events use the new protocol.
ALTER TABLE intelligence_invalidation_outbox ALTER COLUMN event_protocol SET DEFAULT 'research_use_v1';
--> statement-breakpoint
-- Installation-only explicit no-link marker; all five new tables started empty.
INSERT INTO planning_campaign_research_review_bindings(workspace_id,brief_id,campaign_id,selected_use_version,research_epoch)
SELECT workspace_id,id,campaign_id,NULL,0 FROM planning_briefs;

--> statement-breakpoint
CREATE FUNCTION public.planning_research_lock_prefix(w uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM id FROM public.identity_workspaces WHERE id=w FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Research workspace absent' USING ERRCODE='23514'; END IF;
  PERFORM workspace_id FROM public.intelligence_workspace_state WHERE workspace_id=w FOR UPDATE;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.planning_research_no_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Research history is immutable' USING ERRCODE='55000';
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.intelligence_opportunity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Opportunity history cannot be removed' USING ERRCODE='55000'; END IF;
  PERFORM public.planning_research_lock_prefix(NEW.workspace_id);
  IF TG_OP='UPDATE' THEN
    IF NEW.validation_transaction_id IS DISTINCT FROM OLD.validation_transaction_id THEN RAISE EXCEPTION 'Opportunity validation marker is server owned' USING ERRCODE='23514'; END IF;
    IF ROW(NEW.workspace_id,NEW.id,NEW.audience_id,NEW.insight_id,NEW.created_by,NEW.created_at)
       IS DISTINCT FROM ROW(OLD.workspace_id,OLD.id,OLD.audience_id,OLD.insight_id,OLD.created_by,OLD.created_at)
       OR (OLD.status='archived' AND NEW IS DISTINCT FROM OLD)
       OR (NEW IS DISTINCT FROM OLD AND NEW.version<>OLD.version+1) THEN
      RAISE EXCEPTION 'Opportunity identity/version invalid' USING ERRCODE='23514';
    END IF;
    IF NEW IS DISTINCT FROM OLD THEN NEW.validation_transaction_id:=txid_current(); END IF;
  ELSIF NEW.version<>1 OR NEW.validation_transaction_id<>txid_current() THEN RAISE EXCEPTION 'Opportunity initial version invalid' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER intelligence_opportunity_identity BEFORE INSERT OR UPDATE OR DELETE ON intelligence_audience_opportunities FOR EACH ROW EXECUTE FUNCTION public.intelligence_opportunity_guard();
--> statement-breakpoint
CREATE FUNCTION public.planning_research_epoch_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.research_epoch>0 THEN RAISE EXCEPTION 'Campaign research highwater cannot be removed' USING ERRCODE='55000'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.research_epoch<>0 OR NEW.research_epoch_transaction_id IS NOT NULL THEN
      RAISE EXCEPTION 'Campaign research must start empty' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.research_epoch IS DISTINCT FROM OLD.research_epoch THEN
    IF NEW.research_epoch<>OLD.research_epoch+1 OR NEW.version<>OLD.version+1
       OR NEW.research_epoch_transaction_id IS DISTINCT FROM OLD.research_epoch_transaction_id THEN
      RAISE EXCEPTION 'Research epoch requires campaign version advance' USING ERRCODE='23514';
    END IF;
    NEW.research_epoch_transaction_id:=txid_current();
  ELSIF NEW.research_epoch_transaction_id IS DISTINCT FROM OLD.research_epoch_transaction_id THEN
    RAISE EXCEPTION 'Research epoch marker is server owned' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER planning_research_epoch_identity BEFORE INSERT OR UPDATE OR DELETE ON planning_campaigns FOR EACH ROW EXECUTE FUNCTION public.planning_research_epoch_guard();
--> statement-breakpoint
CREATE FUNCTION public.planning_research_use_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c public.planning_campaigns%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Research use history cannot be removed' USING ERRCODE='55000'; END IF;
  PERFORM public.planning_research_lock_prefix(NEW.workspace_id);
  SELECT * INTO STRICT c FROM public.planning_campaigns WHERE workspace_id=NEW.workspace_id AND id=NEW.campaign_id FOR UPDATE;
  IF TG_OP='INSERT' THEN
    IF NEW.creation_transaction_id<>txid_current() OR NEW.version<>c.research_epoch
      OR c.research_epoch_transaction_id IS DISTINCT FROM txid_current() OR NOT NEW.is_current OR NEW.state<>'current' THEN
      RAISE EXCEPTION 'Research use requires current transaction epoch' USING ERRCODE='23514';
    END IF;
  ELSE
    IF (to_jsonb(NEW)-ARRAY['is_current','state','invalidated_generation']) IS DISTINCT FROM
       (to_jsonb(OLD)-ARRAY['is_current','state','invalidated_generation'])
       OR (NOT OLD.is_current AND NEW.is_current)
       OR (OLD.state='revoked' AND NEW.state<>'revoked') OR (OLD.state='stale' AND NEW.state='current')
       OR (OLD.invalidated_generation IS NOT NULL AND (NEW.invalidated_generation IS NULL OR NEW.invalidated_generation<OLD.invalidated_generation)) THEN
      RAISE EXCEPTION 'Research use identity/state is monotonic' USING ERRCODE='23514';
    END IF;
    IF OLD.is_current AND NOT NEW.is_current AND
       (c.research_epoch<=OLD.version OR c.research_epoch_transaction_id IS DISTINCT FROM txid_current()) THEN
      RAISE EXCEPTION 'Research retirement requires new epoch' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER planning_research_use_identity BEFORE INSERT OR UPDATE OR DELETE ON planning_campaign_research_uses FOR EACH ROW EXECUTE FUNCTION public.planning_research_use_guard();
--> statement-breakpoint
CREATE FUNCTION public.planning_research_source_birth_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.planning_research_lock_prefix(NEW.workspace_id);
  IF NOT EXISTS(SELECT 1 FROM public.planning_campaign_research_uses WHERE workspace_id=NEW.workspace_id AND campaign_id=NEW.campaign_id AND version=NEW.use_version AND creation_transaction_id=txid_current()) THEN
    RAISE EXCEPTION 'Research lineage only appends in use birth transaction' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER planning_research_source_birth BEFORE INSERT ON planning_campaign_research_use_sources FOR EACH ROW EXECUTE FUNCTION public.planning_research_source_birth_guard();
--> statement-breakpoint
CREATE FUNCTION public.planning_research_review_birth_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.planning_research_lock_prefix(NEW.workspace_id);
  IF NEW.creation_transaction_id<>txid_current() THEN RAISE EXCEPTION 'Research review birth marker forged' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER planning_research_review_birth BEFORE INSERT ON planning_campaign_research_review_bindings FOR EACH ROW EXECUTE FUNCTION public.planning_research_review_birth_guard();
--> statement-breakpoint
CREATE FUNCTION public.planning_research_source_readable(kind text, head_origin text, head_provider text, head_version text, revision_origin text, revision_provider text, revision_version text, source_class text, excerpt text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(length(btrim(excerpt,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'))>0 AND (
    (head_origin='manual' AND revision_origin='manual' AND head_provider IS NULL AND head_version IS NULL AND revision_provider IS NULL AND revision_version IS NULL
      AND ((kind='manual_customer' AND source_class IN ('manual_review','manual_observation')) OR (kind='trend_source' AND source_class='manual_observation')))
    OR (head_origin='provider' AND revision_origin='provider' AND head_provider=revision_provider AND head_version=revision_version AND length(btrim(revision_version,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'))>0
      AND ((kind IN ('manual_customer','trend_source') AND source_class='discovered_source' AND revision_provider='tavily') OR (kind='competitor_ad' AND source_class='competitor_ad' AND revision_provider='meta_ad_library')))
  ),false);
$$;
--> statement-breakpoint
CREATE FUNCTION public.planning_research_assert_current_use(w uuid,c uuid,v integer) RETURNS void LANGUAGE plpgsql AS $$
DECLARE u public.planning_campaign_research_uses%ROWTYPE;
BEGIN
  PERFORM public.planning_research_lock_prefix(w);
  SELECT * INTO STRICT u FROM public.planning_campaign_research_uses WHERE workspace_id=w AND campaign_id=c AND version=v;
  IF u.state<>'current' OR NOT u.is_current OR NOT EXISTS(
    SELECT 1 FROM public.planning_campaigns pc JOIN public.intelligence_audience_opportunities o ON o.workspace_id=pc.workspace_id AND o.id=u.opportunity_id
    JOIN public.intelligence_audiences a ON a.workspace_id=o.workspace_id AND a.id=o.audience_id
    JOIN public.intelligence_insights i ON i.workspace_id=o.workspace_id AND i.id=o.insight_id
    JOIN public.intelligence_workspace_state ws ON ws.workspace_id=o.workspace_id
    WHERE pc.workspace_id=w AND pc.id=c AND pc.archived_at IS NULL AND pc.research_epoch=v
      AND pc.audience_id=u.audience_id AND pc.audience_snapshot->'version'=to_jsonb(u.audience_version) AND o.status='active' AND o.version=u.opportunity_version
      AND ROW(o.audience_id,o.audience_version,o.insight_id,o.insight_version)=ROW(u.audience_id,u.audience_version,u.insight_id,u.insight_version)
      AND a.archived_at IS NULL AND a.version=u.audience_version AND i.kind='customer' AND i.status='accepted' AND i.version=u.insight_version
      AND ws.generation>=u.source_generation AND (u.creation_transaction_id<>txid_current() OR ws.generation=u.source_generation)
  ) OR EXISTS(SELECT 1 FROM public.intelligence_invalidation_outbox WHERE workspace_id=w AND destination='planning' AND acknowledged_at IS NULL) THEN
    RAISE EXCEPTION 'Research use is not current' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.planning_campaign_research_use_sources WHERE workspace_id=w AND campaign_id=c AND use_version=v)
    OR EXISTS(
      (SELECT evidence_id,revision FROM public.intelligence_insight_sources WHERE workspace_id=w AND insight_id=u.insight_id
       EXCEPT SELECT evidence_id,revision FROM public.planning_campaign_research_use_sources WHERE workspace_id=w AND campaign_id=c AND use_version=v)
      UNION ALL
      (SELECT evidence_id,revision FROM public.planning_campaign_research_use_sources WHERE workspace_id=w AND campaign_id=c AND use_version=v
       EXCEPT SELECT evidence_id,revision FROM public.intelligence_insight_sources WHERE workspace_id=w AND insight_id=u.insight_id)
    ) OR EXISTS(
      SELECT 1 FROM public.planning_campaign_research_use_sources s
      JOIN public.intelligence_evidence e ON e.workspace_id=s.workspace_id AND e.id=s.evidence_id
      JOIN public.intelligence_evidence_revisions r ON r.workspace_id=s.workspace_id AND r.evidence_id=s.evidence_id AND r.revision=s.revision
      WHERE s.workspace_id=w AND s.campaign_id=c AND s.use_version=v AND (e.redacted_at IS NOT NULL OR e.current_revision<>s.revision OR NOT public.planning_research_source_readable(e.kind,e.origin,e.provider,e.provider_version,r.origin,r.provider,r.provider_version,r.source_class,r.excerpt))
    ) THEN RAISE EXCEPTION 'Research use citations are not current' USING ERRCODE='23514'; END IF;
END;
$$;

--> statement-breakpoint
CREATE FUNCTION public.planning_research_assert_receipt(r public.planning_intelligence_invalidation_receipts) RETURNS void LANGUAGE plpgsql AS $$
DECLARE e public.intelligence_invalidation_outbox%ROWTYPE; n integer; stale integer; revoked integer;
BEGIN
  PERFORM public.planning_research_lock_prefix(r.workspace_id);
  SELECT * INTO STRICT e FROM public.intelligence_invalidation_outbox WHERE workspace_id=r.workspace_id AND id=r.event_id FOR UPDATE;
  IF ROW(r.destination,r.event_protocol,r.event_type,r.generation,r.evidence_id,r.insight_id,r.audience_id,r.opportunity_id)
     IS DISTINCT FROM ROW(e.destination,e.event_protocol,e.event_type,e.generation,e.evidence_id,e.insight_id,e.audience_id,e.opportunity_id)
     OR r.applied_generation<e.generation OR NOT EXISTS(SELECT 1 FROM public.intelligence_workspace_state WHERE workspace_id=r.workspace_id AND generation>=r.applied_generation) THEN
    RAISE EXCEPTION 'Invalidation receipt binding invalid' USING ERRCODE='23514';
  END IF;
  IF e.event_protocol='legacy' AND num_nonnulls(e.evidence_id,e.insight_id,e.audience_id,e.opportunity_id)<>1 THEN
    -- The approved only ambiguous-history adapter: prove zero ALL retained uses,
    -- including retired history, under the shared fence. Never invent a target.
    IF EXISTS(SELECT 1 FROM public.planning_campaign_research_uses WHERE workspace_id=r.workspace_id)
       OR ROW(r.checked_count,r.stale_count,r.revoked_count) IS DISTINCT FROM ROW(0,0,0) THEN
      RAISE EXCEPTION 'Ambiguous legacy invalidation remains pending' USING ERRCODE='23514';
    END IF;
    RETURN;
  END IF;
  SELECT count(*)::int,
    count(*) FILTER(WHERE u.state='stale')::int,
    count(*) FILTER(WHERE u.state='revoked')::int INTO n,stale,revoked
    FROM public.planning_campaign_research_uses u WHERE u.workspace_id=e.workspace_id AND (
      (e.insight_id IS NOT NULL AND u.insight_id=e.insight_id) OR
      (e.audience_id IS NOT NULL AND u.audience_id=e.audience_id) OR
      (e.opportunity_id IS NOT NULL AND u.opportunity_id=e.opportunity_id) OR
      (e.evidence_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.planning_campaign_research_use_sources s WHERE s.workspace_id=u.workspace_id AND s.campaign_id=u.campaign_id AND s.use_version=u.version AND s.evidence_id=e.evidence_id)));
  IF n<>stale+revoked OR (e.event_type='redacted' AND n<>revoked)
    OR ROW(r.checked_count,r.stale_count,r.revoked_count) IS DISTINCT FROM ROW(n,stale,revoked)
    OR EXISTS(SELECT 1 FROM public.planning_campaign_research_uses u WHERE u.workspace_id=e.workspace_id AND (
      (e.insight_id IS NOT NULL AND u.insight_id=e.insight_id) OR (e.audience_id IS NOT NULL AND u.audience_id=e.audience_id) OR (e.opportunity_id IS NOT NULL AND u.opportunity_id=e.opportunity_id) OR
      (e.evidence_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.planning_campaign_research_use_sources s WHERE s.workspace_id=u.workspace_id AND s.campaign_id=u.campaign_id AND s.use_version=u.version AND s.evidence_id=e.evidence_id))) AND (u.invalidated_generation IS NULL OR u.invalidated_generation<e.generation)) THEN
    RAISE EXCEPTION 'Invalidation receipt lacks applied use state' USING ERRCODE='23514';
  END IF;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.planning_research_receipt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Invalidation receipts are immutable' USING ERRCODE='55000'; END IF;
  IF EXISTS(SELECT 1 FROM public.intelligence_invalidation_outbox WHERE workspace_id=NEW.workspace_id AND id=NEW.event_id AND acknowledged_at IS NOT NULL) THEN
    RAISE EXCEPTION 'New receipt requires pending invalidation' USING ERRCODE='23514';
  END IF;
  PERFORM public.planning_research_assert_receipt(NEW);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER planning_intelligence_receipt_identity BEFORE INSERT OR UPDATE OR DELETE ON planning_intelligence_invalidation_receipts FOR EACH ROW EXECUTE FUNCTION public.planning_research_receipt_guard();
--> statement-breakpoint
CREATE FUNCTION public.intelligence_planning_outbox_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r public.planning_intelligence_invalidation_receipts%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Invalidation event history cannot be removed' USING ERRCODE='55000'; END IF;
  PERFORM public.planning_research_lock_prefix(NEW.workspace_id);
  IF TG_OP='INSERT' THEN
    IF NEW.event_protocol<>'research_use_v1' OR NEW.acknowledged_at IS NOT NULL OR NEW.consumer_receipt_id IS NOT NULL OR NEW.consumer_generation IS NOT NULL
       OR NOT EXISTS(SELECT 1 FROM public.intelligence_workspace_state WHERE workspace_id=NEW.workspace_id AND generation=NEW.generation) THEN
      RAISE EXCEPTION 'New invalidation protocol/generation invalid' USING ERRCODE='23514';
    END IF;
  ELSE
    IF ROW(NEW.id,NEW.workspace_id,NEW.event_protocol,NEW.event_type,NEW.generation,NEW.evidence_id,NEW.insight_id,NEW.audience_id,NEW.opportunity_id,NEW.destination,NEW.created_at)
       IS DISTINCT FROM ROW(OLD.id,OLD.workspace_id,OLD.event_protocol,OLD.event_type,OLD.generation,OLD.evidence_id,OLD.insight_id,OLD.audience_id,OLD.opportunity_id,OLD.destination,OLD.created_at) THEN
      RAISE EXCEPTION 'Invalidation event binding immutable' USING ERRCODE='23514';
    END IF;
    IF OLD.acknowledged_at IS NOT NULL AND ROW(NEW.acknowledged_at,NEW.consumer_receipt_id,NEW.consumer_generation)
       IS DISTINCT FROM ROW(OLD.acknowledged_at,OLD.consumer_receipt_id,OLD.consumer_generation) THEN
      RAISE EXCEPTION 'Invalidation acknowledgment immutable' USING ERRCODE='23514';
    END IF;
    IF OLD.acknowledged_at IS NULL AND NEW.acknowledged_at IS NOT NULL THEN
      SELECT * INTO r FROM public.planning_intelligence_invalidation_receipts WHERE workspace_id=NEW.workspace_id AND event_id=NEW.id AND destination=NEW.destination AND id::text=NEW.consumer_receipt_id;
      IF NOT FOUND OR NEW.consumer_generation IS DISTINCT FROM r.applied_generation THEN
        RAISE EXCEPTION 'Invalidation acknowledgment lacks receipt' USING ERRCODE='23514';
      END IF;
      -- Receipt binding was validated at immutable receipt birth. Re-applying a
      -- historical receipt against later legitimate uses would rewrite history.
      IF ROW(r.event_protocol,r.event_type,r.generation,r.evidence_id,r.insight_id,r.audience_id,r.opportunity_id)
        IS DISTINCT FROM ROW(NEW.event_protocol,NEW.event_type,NEW.generation,NEW.evidence_id,NEW.insight_id,NEW.audience_id,NEW.opportunity_id) THEN
        RAISE EXCEPTION 'Invalidation acknowledgment receipt mismatch' USING ERRCODE='23514';
      END IF;
    ELSIF NEW.acknowledged_at IS NULL AND ROW(NEW.consumer_receipt_id,NEW.consumer_generation) IS DISTINCT FROM ROW(OLD.consumer_receipt_id,OLD.consumer_generation) THEN
      RAISE EXCEPTION 'Invalidation receipt requires atomic acknowledgment' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER intelligence_planning_outbox_identity BEFORE INSERT OR UPDATE OR DELETE ON intelligence_invalidation_outbox FOR EACH ROW EXECUTE FUNCTION public.intelligence_planning_outbox_guard();
--> statement-breakpoint
CREATE FUNCTION public.intelligence_opportunity_assert_current(w uuid, opportunity uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE o public.intelligence_audience_opportunities%ROWTYPE;
BEGIN
  SELECT * INTO o FROM public.intelligence_audience_opportunities WHERE workspace_id=w AND id=opportunity;
  IF o.status='active' AND (NOT EXISTS(SELECT 1 FROM public.intelligence_audiences a JOIN public.intelligence_insights i ON i.workspace_id=a.workspace_id WHERE a.workspace_id=o.workspace_id AND a.id=o.audience_id AND a.version=o.audience_version AND a.archived_at IS NULL AND i.id=o.insight_id AND i.version=o.insight_version AND i.status='accepted' AND i.kind='customer')
    OR NOT EXISTS(SELECT 1 FROM public.intelligence_insight_sources WHERE workspace_id=o.workspace_id AND insight_id=o.insight_id)
    OR EXISTS(SELECT 1 FROM public.intelligence_insight_sources s JOIN public.intelligence_evidence e ON e.workspace_id=s.workspace_id AND e.id=s.evidence_id JOIN public.intelligence_evidence_revisions r ON r.workspace_id=s.workspace_id AND r.evidence_id=s.evidence_id AND r.revision=s.revision WHERE s.workspace_id=o.workspace_id AND s.insight_id=o.insight_id AND (e.redacted_at IS NOT NULL OR e.current_revision<>s.revision OR NOT public.planning_research_source_readable(e.kind,e.origin,e.provider,e.provider_version,r.origin,r.provider,r.provider_version,r.source_class,r.excerpt)))) THEN
    RAISE EXCEPTION 'Active opportunity requires current accepted customer insight' USING ERRCODE='23514';
  END IF;
  RETURN;
END;
$$;
--> statement-breakpoint


--> statement-breakpoint
CREATE FUNCTION public.planning_research_assert_fresh(w uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE u record; b record; o record; c public.planning_campaigns%ROWTYPE; current_version integer;
BEGIN
  PERFORM public.planning_research_lock_prefix(w);
  FOR o IN SELECT id FROM public.intelligence_audience_opportunities WHERE workspace_id=w AND validation_transaction_id=txid_current() AND status='active' LOOP
    PERFORM public.intelligence_opportunity_assert_current(w,o.id);
  END LOOP;
  FOR u IN SELECT campaign_id,version FROM public.planning_campaign_research_uses WHERE workspace_id=w AND creation_transaction_id=txid_current() LOOP
    PERFORM public.planning_research_assert_current_use(w,u.campaign_id,u.version);
  END LOOP;
  FOR b IN SELECT * FROM public.planning_campaign_research_review_bindings WHERE workspace_id=w AND creation_transaction_id=txid_current() LOOP
    SELECT * INTO STRICT c FROM public.planning_campaigns WHERE workspace_id=w AND id=b.campaign_id FOR UPDATE;
    SELECT version INTO current_version FROM public.planning_campaign_research_uses WHERE workspace_id=w AND campaign_id=b.campaign_id AND is_current;
    IF b.research_epoch<>c.research_epoch OR b.selected_use_version IS DISTINCT FROM current_version THEN
      RAISE EXCEPTION 'Review research marker is not current' USING ERRCODE='23514';
    END IF;
    IF current_version IS NOT NULL THEN PERFORM public.planning_research_assert_current_use(w,b.campaign_id,current_version); END IF;
  END LOOP;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.planning_research_recheck_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE w uuid; o record;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id THEN
      RAISE EXCEPTION 'Research proof dependency cannot change workspace' USING ERRCODE='55000';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN w:=OLD.workspace_id; ELSE w:=NEW.workspace_id; END IF;
  PERFORM public.planning_research_lock_prefix(w);
  IF TG_TABLE_NAME='planning_briefs' THEN
    IF TG_OP='INSERT' THEN
      IF NOT EXISTS(SELECT 1 FROM public.planning_campaign_research_review_bindings WHERE workspace_id=w AND brief_id=NEW.id AND campaign_id=NEW.campaign_id) THEN
        RAISE EXCEPTION 'Every brief requires an explicit research marker' USING ERRCODE='23514';
      END IF;
    END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM public.planning_campaign_research_uses u JOIN public.planning_campaigns c ON c.workspace_id=u.workspace_id AND c.id=u.campaign_id WHERE u.workspace_id=w AND (u.version>c.research_epoch OR (u.is_current AND u.version<>c.research_epoch))) THEN
    RAISE EXCEPTION 'Campaign research epoch/current selection inconsistent' USING ERRCODE='23514';
  END IF;
  -- Only rows born in THIS transaction are checked against current producers.
  -- Historic uses/bindings must not prevent later erasure, correction or retire.
  PERFORM public.planning_research_assert_fresh(w);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['planning_campaign_research_use_sources','planning_campaign_research_review_bindings'] LOOP
    EXECUTE format('CREATE TRIGGER research_history_immutable BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.planning_research_no_history_mutation()',t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['intelligence_insight_sources','intelligence_workspace_state','intelligence_audience_opportunities','planning_campaign_research_uses','planning_campaign_research_use_sources','planning_campaign_research_review_bindings','planning_intelligence_invalidation_receipts','intelligence_invalidation_outbox'] LOOP
    EXECUTE format('CREATE TRIGGER research_history_no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.planning_research_no_history_mutation()',t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['intelligence_evidence','intelligence_evidence_revisions','intelligence_insights','intelligence_insight_sources','intelligence_audiences','intelligence_audience_opportunities','intelligence_workspace_state','intelligence_invalidation_outbox','planning_campaigns','planning_campaign_research_uses','planning_campaign_research_use_sources','planning_campaign_research_review_bindings','planning_briefs'] LOOP
    EXECUTE format('CREATE CONSTRAINT TRIGGER research_current_transaction_recheck AFTER INSERT OR UPDATE OR DELETE ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.planning_research_recheck_transaction()',t);
  END LOOP;
END;
$$;

--> statement-breakpoint
CREATE FUNCTION public.planning_research_receipt_ack_atomic() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.intelligence_invalidation_outbox WHERE workspace_id=NEW.workspace_id AND id=NEW.event_id AND destination=NEW.destination AND acknowledged_at IS NOT NULL AND consumer_receipt_id=NEW.id::text AND consumer_generation=NEW.applied_generation) THEN
    RAISE EXCEPTION 'Invalidation receipt and acknowledgment must commit together' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER planning_intelligence_receipt_ack_atomic AFTER INSERT ON planning_intelligence_invalidation_receipts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.planning_research_receipt_ack_atomic();
