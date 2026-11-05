CREATE TABLE "intelligence_pilot_research_operations" (
	"creation_transaction_id" bigint DEFAULT txid_current() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"reservation_id" uuid NOT NULL,
	"grant_id" uuid NOT NULL,
	"protocol" varchar(32) NOT NULL,
	"policy_hash" varchar(64) NOT NULL,
	"intent_hash" varchar(64) NOT NULL,
	"plan_hash" varchar(64) NOT NULL,
	"planned_count" smallint NOT NULL,
	"semantic_scope_hash" varchar(64) NOT NULL,
	"scope_key_id" varchar(64) NOT NULL,
	"producer_version" bigint DEFAULT 1 NOT NULL,
	"reconciliation_epoch" bigint DEFAULT 0 NOT NULL,
	"reconciliation_token" uuid,
	"reconciliation_lease_until" timestamp with time zone,
	"cancel_requested_at" timestamp with time zone,
	"final_revision_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "intelligence_pilot_research_operations_pk" PRIMARY KEY("workspace_id","job_id"),
	CONSTRAINT "intelligence_pilot_research_reservation_uq" UNIQUE("reservation_id"),
	CONSTRAINT "intelligence_pilot_research_protocol_ck" CHECK ("intelligence_pilot_research_operations"."protocol"='pilot_research_v1'),
	CONSTRAINT "intelligence_pilot_research_hashes_ck" CHECK ("intelligence_pilot_research_operations"."policy_hash" ~ '^[0-9a-f]{64}$' AND "intelligence_pilot_research_operations"."intent_hash" ~ '^[0-9a-f]{64}$' AND "intelligence_pilot_research_operations"."plan_hash" ~ '^[0-9a-f]{64}$' AND "intelligence_pilot_research_operations"."semantic_scope_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "intelligence_pilot_research_scope_key_ck" CHECK ("intelligence_pilot_research_operations"."scope_key_id" ~ '^[A-Za-z0-9._-]{1,64}$'),
	CONSTRAINT "intelligence_pilot_research_count_ck" CHECK ("intelligence_pilot_research_operations"."planned_count" BETWEEN 1 AND 10),
	CONSTRAINT "intelligence_pilot_research_versions_ck" CHECK ("intelligence_pilot_research_operations"."producer_version" BETWEEN 1 AND 9000000000000000 AND "intelligence_pilot_research_operations"."reconciliation_epoch" BETWEEN 0 AND 9000000000000000),
	CONSTRAINT "intelligence_pilot_research_lease_ck" CHECK (("intelligence_pilot_research_operations"."reconciliation_token" IS NULL AND "intelligence_pilot_research_operations"."reconciliation_lease_until" IS NULL) OR ("intelligence_pilot_research_operations"."reconciliation_token" IS NOT NULL AND "intelligence_pilot_research_operations"."reconciliation_lease_until" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "intelligence_research_aggregates" (
	"workspace_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"revision_id" uuid NOT NULL,
	"producer_version" bigint NOT NULL,
	"reconciliation_epoch" bigint NOT NULL,
	"decision" varchar(8) NOT NULL,
	"result_hash" varchar(64) NOT NULL,
	"sealed_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "intelligence_research_aggregates_pk" PRIMARY KEY("workspace_id","job_id"),
	CONSTRAINT "intelligence_research_aggregate_job_revision_uq" UNIQUE("workspace_id","job_id","revision_id"),
	CONSTRAINT "intelligence_research_aggregate_revision_uq" UNIQUE("workspace_id","revision_id"),
	CONSTRAINT "intelligence_research_aggregate_decision_ck" CHECK ("intelligence_research_aggregates"."decision" IN ('capture','release')),
	CONSTRAINT "intelligence_research_aggregate_versions_ck" CHECK ("intelligence_research_aggregates"."producer_version" BETWEEN 1 AND 9000000000000000 AND "intelligence_research_aggregates"."reconciliation_epoch" BETWEEN 0 AND 9000000000000000),
	CONSTRAINT "intelligence_research_aggregate_hash_ck" CHECK ("intelligence_research_aggregates"."result_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "intelligence_research_authorizations" (
	"creation_transaction_id" bigint DEFAULT txid_current() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"child_ordinal" smallint NOT NULL,
	"dispatch_id" uuid NOT NULL,
	"attempt" smallint NOT NULL,
	"execution_fence" uuid NOT NULL,
	"execution_lease_until" timestamp with time zone NOT NULL,
	"authorized_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"request_digest" varchar(64) NOT NULL,
	"producer_version" bigint NOT NULL,
	CONSTRAINT "intelligence_research_authorizations_pk" PRIMARY KEY("workspace_id","job_id","child_ordinal"),
	CONSTRAINT "intelligence_research_authorization_dispatch_uq" UNIQUE("workspace_id","dispatch_id"),
	CONSTRAINT "intelligence_research_authorization_child_dispatch_uq" UNIQUE("workspace_id","job_id","child_ordinal","dispatch_id"),
	CONSTRAINT "intelligence_research_authorization_attempt_ck" CHECK ("intelligence_research_authorizations"."attempt"=1),
	CONSTRAINT "intelligence_research_authorization_version_ck" CHECK ("intelligence_research_authorizations"."producer_version" BETWEEN 1 AND 9000000000000000),
	CONSTRAINT "intelligence_research_authorization_digest_ck" CHECK ("intelligence_research_authorizations"."request_digest" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "intelligence_research_children" (
	"workspace_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"child_ordinal" smallint NOT NULL,
	"provider" varchar(48) NOT NULL,
	"adapter_protocol" varchar(64) NOT NULL,
	"target_kind" varchar(16) NOT NULL,
	"competitor_id" uuid,
	"target_version" integer,
	"query_digest" varchar(64),
	"digest_key_id" varchar(64) NOT NULL,
	"request_digest" varchar(64) NOT NULL,
	CONSTRAINT "intelligence_research_children_pk" PRIMARY KEY("workspace_id","job_id","child_ordinal"),
	CONSTRAINT "intelligence_research_child_request_uq" UNIQUE("workspace_id","job_id","request_digest"),
	CONSTRAINT "intelligence_research_child_ordinal_ck" CHECK ("intelligence_research_children"."child_ordinal" BETWEEN 0 AND 9),
	CONSTRAINT "intelligence_research_child_target_ck" CHECK (("intelligence_research_children"."target_kind"='competitor' AND "intelligence_research_children"."competitor_id" IS NOT NULL AND "intelligence_research_children"."target_version" IS NOT NULL AND "intelligence_research_children"."target_version">0 AND "intelligence_research_children"."query_digest" IS NULL AND "intelligence_research_children"."provider"='meta_ad_library' AND "intelligence_research_children"."adapter_protocol"='meta-ad-library/v1') OR ("intelligence_research_children"."target_kind"='source' AND "intelligence_research_children"."competitor_id" IS NULL AND "intelligence_research_children"."target_version" IS NULL AND "intelligence_research_children"."query_digest" IS NOT NULL AND "intelligence_research_children"."provider"='tavily' AND "intelligence_research_children"."adapter_protocol"='tavily-source/v1')),
	CONSTRAINT "intelligence_research_child_digests_ck" CHECK ("intelligence_research_children"."request_digest" ~ '^[0-9a-f]{64}$' AND ("intelligence_research_children"."query_digest" IS NULL OR "intelligence_research_children"."query_digest" ~ '^[0-9a-f]{64}$') AND "intelligence_research_children"."digest_key_id" ~ '^[A-Za-z0-9._-]{1,64}$')
);
--> statement-breakpoint
CREATE TABLE "intelligence_research_deliveries" (
	"creation_transaction_id" bigint DEFAULT txid_current() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"child_ordinal" smallint NOT NULL,
	"batch_id" uuid NOT NULL,
	"evidence_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"target_type" varchar(16) NOT NULL,
	"target_id" uuid NOT NULL,
	"target_version" integer NOT NULL,
	"delivery_id" uuid NOT NULL,
	"usability_protocol" varchar(48) NOT NULL,
	"producer_version" bigint NOT NULL,
	"delivered_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "intelligence_research_deliveries_pk" PRIMARY KEY("workspace_id","job_id","child_ordinal","batch_id","evidence_id","revision","target_type","target_id","target_version"),
	CONSTRAINT "intelligence_research_delivery_id_uq" UNIQUE("workspace_id","delivery_id"),
	CONSTRAINT "intelligence_research_delivery_protocol_ck" CHECK ("intelligence_research_deliveries"."usability_protocol"='persisted-source-observation/v1'),
	CONSTRAINT "intelligence_research_delivery_version_ck" CHECK ("intelligence_research_deliveries"."producer_version" BETWEEN 1 AND 9000000000000000 AND "intelligence_research_deliveries"."revision">0 AND "intelligence_research_deliveries"."target_version">0),
	CONSTRAINT "intelligence_research_delivery_target_ck" CHECK ("intelligence_research_deliveries"."target_type" IN ('source','competitor'))
);
--> statement-breakpoint
CREATE TABLE "intelligence_research_finalities" (
	"workspace_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"child_ordinal" smallint NOT NULL,
	"terminal_id" uuid NOT NULL,
	"terminal_kind" varchar(24) NOT NULL,
	"dispatch_id" uuid,
	"reason_code" varchar(64),
	"adapter_protocol" varchar(64) NOT NULL,
	"producer_version" bigint NOT NULL,
	"reconciliation_epoch" bigint NOT NULL,
	"outcome_hash" varchar(64) NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "intelligence_research_finalities_pk" PRIMARY KEY("workspace_id","job_id","child_ordinal"),
	CONSTRAINT "intelligence_research_finality_terminal_uq" UNIQUE("workspace_id","terminal_id"),
	CONSTRAINT "intelligence_research_finality_dispatch_ck" CHECK (("intelligence_research_finalities"."terminal_kind"='not_submitted' AND "intelligence_research_finalities"."dispatch_id" IS NULL) OR ("intelligence_research_finalities"."terminal_kind" IN ('result','definitive_failure') AND "intelligence_research_finalities"."dispatch_id" IS NOT NULL)),
	CONSTRAINT "intelligence_research_finality_adapter_ck" CHECK ("intelligence_research_finalities"."adapter_protocol" IN ('tavily-source/v1','meta-ad-library/v1')),
	CONSTRAINT "intelligence_research_finality_reason_ck" CHECK ("intelligence_research_finalities"."reason_code" IS NULL OR "intelligence_research_finalities"."reason_code" ~ '^[a-z][a-z0-9_]{0,63}$'),
	CONSTRAINT "intelligence_research_finality_versions_ck" CHECK ("intelligence_research_finalities"."producer_version" BETWEEN 1 AND 9000000000000000 AND "intelligence_research_finalities"."reconciliation_epoch" BETWEEN 0 AND 9000000000000000),
	CONSTRAINT "intelligence_research_finality_hash_ck" CHECK ("intelligence_research_finalities"."outcome_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "intelligence_research_request_bindings" (
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"request_key_digest" varchar(64) NOT NULL,
	"digest_key_id" varchar(64) NOT NULL,
	"command_digest" varchar(64),
	"job_id" uuid NOT NULL,
	"state" varchar(8) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "intelligence_research_request_bindings_pk" PRIMARY KEY("workspace_id","actor_id","digest_key_id","request_key_digest"),
	CONSTRAINT "intelligence_research_request_binding_state_ck" CHECK (("intelligence_research_request_bindings"."state"='bound' AND "intelligence_research_request_bindings"."command_digest" IS NOT NULL) OR "intelligence_research_request_bindings"."state"='scrubbed'),
	CONSTRAINT "intelligence_research_request_binding_digests_ck" CHECK ("intelligence_research_request_bindings"."request_key_digest" ~ '^[0-9a-f]{64}$' AND ("intelligence_research_request_bindings"."command_digest" IS NULL OR "intelligence_research_request_bindings"."command_digest" ~ '^[0-9a-f]{64}$') AND "intelligence_research_request_bindings"."digest_key_id" ~ '^[A-Za-z0-9._-]{1,64}$')
);
--> statement-breakpoint
ALTER TABLE "intelligence_evidence_revisions" ADD COLUMN "source_class" varchar(24);--> statement-breakpoint
ALTER TABLE "intelligence_research_jobs" ADD COLUMN "accounting_protocol" varchar(32) DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
ALTER TABLE "intelligence_pilot_research_operations" ADD CONSTRAINT "intelligence_pilot_research_job_fk" FOREIGN KEY ("workspace_id","job_id") REFERENCES "public"."intelligence_research_jobs"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_pilot_research_operations" ADD CONSTRAINT "intelligence_pilot_research_reservation_fk" FOREIGN KEY ("reservation_id","workspace_id","grant_id") REFERENCES "public"."billing_pilot_reservations"("id","workspace_id","grant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_pilot_research_operations" ADD CONSTRAINT "intelligence_pilot_research_final_revision_fk" FOREIGN KEY ("workspace_id","job_id","final_revision_id") REFERENCES "public"."intelligence_research_aggregates"("workspace_id","job_id","revision_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_research_aggregates" ADD CONSTRAINT "intelligence_research_aggregate_operation_fk" FOREIGN KEY ("workspace_id","job_id") REFERENCES "public"."intelligence_pilot_research_operations"("workspace_id","job_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_research_authorizations" ADD CONSTRAINT "intelligence_research_authorization_child_fk" FOREIGN KEY ("workspace_id","job_id","child_ordinal") REFERENCES "public"."intelligence_research_children"("workspace_id","job_id","child_ordinal") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_research_children" ADD CONSTRAINT "intelligence_research_child_operation_fk" FOREIGN KEY ("workspace_id","job_id") REFERENCES "public"."intelligence_pilot_research_operations"("workspace_id","job_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_research_children" ADD CONSTRAINT "intelligence_research_child_competitor_fk" FOREIGN KEY ("workspace_id","competitor_id") REFERENCES "public"."intelligence_competitors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_research_deliveries" ADD CONSTRAINT "intelligence_research_delivery_child_fk" FOREIGN KEY ("workspace_id","job_id","child_ordinal") REFERENCES "public"."intelligence_research_children"("workspace_id","job_id","child_ordinal") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_research_deliveries" ADD CONSTRAINT "intelligence_research_delivery_observation_fk" FOREIGN KEY ("workspace_id","batch_id","evidence_id","revision","target_type","target_id","target_version") REFERENCES "public"."intelligence_batch_observations"("workspace_id","batch_id","evidence_id","revision","target_type","target_id","target_version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_research_finalities" ADD CONSTRAINT "intelligence_research_finality_child_fk" FOREIGN KEY ("workspace_id","job_id","child_ordinal") REFERENCES "public"."intelligence_research_children"("workspace_id","job_id","child_ordinal") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_research_finalities" ADD CONSTRAINT "intelligence_research_finality_authorization_fk" FOREIGN KEY ("workspace_id","job_id","child_ordinal","dispatch_id") REFERENCES "public"."intelligence_research_authorizations"("workspace_id","job_id","child_ordinal","dispatch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_research_request_bindings" ADD CONSTRAINT "intelligence_research_request_bindings_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_research_request_bindings" ADD CONSTRAINT "intelligence_research_request_binding_job_fk" FOREIGN KEY ("workspace_id","job_id") REFERENCES "public"."intelligence_research_jobs"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "intelligence_pilot_research_unresolved_scope_uq" ON "intelligence_pilot_research_operations" USING btree ("workspace_id","semantic_scope_hash") WHERE "intelligence_pilot_research_operations"."final_revision_id" IS NULL;--> statement-breakpoint
ALTER TABLE "intelligence_evidence_revisions" ADD CONSTRAINT "intelligence_revision_source_class_ck" CHECK ("intelligence_evidence_revisions"."source_class" IS NULL OR "intelligence_evidence_revisions"."source_class" IN ('manual_review','manual_observation','discovered_source','competitor_ad'));--> statement-breakpoint
ALTER TABLE "intelligence_research_jobs" ADD CONSTRAINT "intelligence_jobs_accounting_protocol_ck" CHECK ("intelligence_research_jobs"."accounting_protocol" IN ('legacy','pilot_research_v1'));--> statement-breakpoint
ALTER TABLE "intelligence_research_jobs" ADD CONSTRAINT "intelligence_jobs_pilot_intent_ck" CHECK ("intelligence_research_jobs"."accounting_protocol"<>'pilot_research_v1' OR ("intelligence_research_jobs"."generation">0 AND "intelligence_research_jobs"."config_revision" ~ '^[0-9a-f]{64}$'));
--> statement-breakpoint
ALTER TABLE public.intelligence_pilot_research_operations ALTER CONSTRAINT intelligence_pilot_research_reservation_fk DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE public.intelligence_pilot_research_operations ALTER CONSTRAINT intelligence_pilot_research_final_revision_fk DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_canonical_json(value jsonb)
RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE kind text; result text; number_value numeric;
BEGIN
  kind := jsonb_typeof(value);
  IF kind='object' THEN
    SELECT '{'||coalesce(string_agg(to_jsonb(e.key)::text||':'||public.intelligence_research_canonical_json(e.value),',' ORDER BY e.key COLLATE "C"),'')||'}' INTO result FROM jsonb_each(value) e;
    RETURN result;
  ELSIF kind='array' THEN
    SELECT '['||coalesce(string_agg(public.intelligence_research_canonical_json(e.value),',' ORDER BY e.ordinality),'')||']' INTO result FROM jsonb_array_elements(value) WITH ORDINALITY e(value,ordinality);
    RETURN result;
  ELSIF kind='number' THEN
    number_value := (value #>> '{}')::numeric;
    IF number_value<>trunc(number_value) OR abs(number_value)>9000000000000000 THEN RAISE EXCEPTION 'Unsafe research proof number' USING ERRCODE='23514'; END IF;
    RETURN trunc(number_value)::text;
  ELSIF kind IN ('null','boolean','string') THEN
    RETURN value::text;
  END IF;
  RAISE EXCEPTION 'Unsupported research proof value' USING ERRCODE='23514';
END;
$$;

--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_plan_hash(target_workspace uuid, target_job uuid)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(digest(public.intelligence_research_canonical_json(jsonb_build_object(
    'protocol','pilot_research_v1','type',j.type,'children',
    coalesce(jsonb_agg(CASE WHEN c.target_kind='source' THEN jsonb_build_object(
      'ordinal',c.child_ordinal,'provider',c.provider,'adapterProtocol',c.adapter_protocol,
      'targetKind',c.target_kind,'queryDigest',c.query_digest,'digestKeyId',c.digest_key_id,
      'requestDigest',c.request_digest
    ) ELSE jsonb_build_object(
      'ordinal',c.child_ordinal,'provider',c.provider,'adapterProtocol',c.adapter_protocol,
      'targetKind',c.target_kind,'competitorId',c.competitor_id::text,'targetVersion',c.target_version,
      'digestKeyId',c.digest_key_id,'requestDigest',c.request_digest
    ) END ORDER BY c.child_ordinal) FILTER(WHERE c.job_id IS NOT NULL),'[]'::jsonb)
  )),'sha256'),'hex')
  FROM public.intelligence_research_jobs j
  LEFT JOIN public.intelligence_research_children c ON c.workspace_id=j.workspace_id AND c.job_id=j.id
  WHERE j.workspace_id=target_workspace AND j.id=target_job
  GROUP BY j.type;
$$;

--> statement-breakpoint
-- Content-free commitments over immutable persisted facts. Hashes alone confer
-- no authority: full family/birth checks and the registered verifier are required.
CREATE FUNCTION public.intelligence_research_finality_hash(f public.intelligence_research_finalities)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(digest(public.intelligence_research_canonical_json(jsonb_build_object(
    'protocol','research-child-finality/v1',
    'workspaceId',f.workspace_id::text,'jobId',f.job_id::text,'childOrdinal',f.child_ordinal,
    'terminalId',f.terminal_id::text,'terminalKind',f.terminal_kind,
    'dispatchId',f.dispatch_id::text,'reasonCode',f.reason_code,'adapterProtocol',f.adapter_protocol,
    'producerVersion',f.producer_version,'reconciliationEpoch',f.reconciliation_epoch,
    'deliveries',coalesce((SELECT jsonb_agg(jsonb_build_object(
      'deliveryId',d.delivery_id::text,'batchId',d.batch_id::text,
      'evidenceId',d.evidence_id::text,'revision',d.revision,
      'targetType',d.target_type,'targetId',d.target_id::text,'targetVersion',d.target_version,
      'usabilityProtocol',d.usability_protocol,'producerVersion',d.producer_version
    ) ORDER BY d.delivery_id)
    FROM public.intelligence_research_deliveries d
    WHERE d.workspace_id=f.workspace_id AND d.job_id=f.job_id AND d.child_ordinal=f.child_ordinal),'[]'::jsonb)
  )),'sha256'),'hex');
$$;

--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_aggregate_hash(a public.intelligence_research_aggregates)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(digest(public.intelligence_research_canonical_json(jsonb_build_object(
    'protocol','research-aggregate/v1',
    'workspaceId',a.workspace_id::text,'jobId',a.job_id::text,
    'reservationId',o.reservation_id::text,'grantId',o.grant_id::text,'planHash',o.plan_hash,
    'policyHash',o.policy_hash,'intentHash',o.intent_hash,
    'revisionId',a.revision_id::text,'producerVersion',a.producer_version,
    'reconciliationEpoch',a.reconciliation_epoch,'decision',a.decision,
    'children',coalesce((SELECT jsonb_agg(jsonb_build_object(
      'childOrdinal',f.child_ordinal,'terminalId',f.terminal_id::text,'outcomeHash',f.outcome_hash
    ) ORDER BY f.child_ordinal)
    FROM public.intelligence_research_finalities f
    WHERE f.workspace_id=a.workspace_id AND f.job_id=a.job_id),'[]'::jsonb)
  )),'sha256'),'hex')
  FROM public.intelligence_pilot_research_operations o
  WHERE o.workspace_id=a.workspace_id AND o.job_id=a.job_id;
$$;

--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_billing_family_hash(a public.intelligence_research_aggregates)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(digest(public.intelligence_research_canonical_json(jsonb_build_array(jsonb_build_object(
    'meter','intelligence.research','producerVersion',a.producer_version,
    'evidenceRevision',a.revision_id::text,'resultHash',a.result_hash
  ))),'sha256'),'hex');
$$;

--> statement-breakpoint
-- Unallocated integration draft. Full deferred family checks are separate.
CREATE FUNCTION public.intelligence_research_reject_proof_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Research proof is append-only' USING ERRCODE='55000';
END;
$$;

--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_guard_operation_transition()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'Research acceptance cannot be removed' USING ERRCODE='55000';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['producer_version','reconciliation_epoch','reconciliation_token','reconciliation_lease_until','cancel_requested_at','final_revision_id'])
    IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['producer_version','reconciliation_epoch','reconciliation_token','reconciliation_lease_until','cancel_requested_at','final_revision_id']) THEN
    RAISE EXCEPTION 'Research acceptance identity is immutable' USING ERRCODE='55000';
  END IF;
  IF NEW.producer_version < OLD.producer_version OR NEW.reconciliation_epoch < OLD.reconciliation_epoch
    OR (OLD.final_revision_id IS NOT NULL AND NEW.final_revision_id IS DISTINCT FROM OLD.final_revision_id)
    OR (OLD.cancel_requested_at IS NOT NULL AND NEW.cancel_requested_at IS DISTINCT FROM OLD.cancel_requested_at) THEN
    RAISE EXCEPTION 'Research authority cannot move backwards' USING ERRCODE='23514';
  END IF;
  IF OLD.final_revision_id IS NOT NULL AND
    (NEW.producer_version IS DISTINCT FROM OLD.producer_version OR NEW.reconciliation_epoch IS DISTINCT FROM OLD.reconciliation_epoch
     OR NEW.reconciliation_token IS DISTINCT FROM OLD.reconciliation_token OR NEW.reconciliation_lease_until IS DISTINCT FROM OLD.reconciliation_lease_until) THEN
    RAISE EXCEPTION 'Final research authority is sealed' USING ERRCODE='23514';
  END IF;
  -- A new authority gets a new epoch. Clearing a lease cannot recycle its epoch.
  IF NEW.reconciliation_token IS DISTINCT FROM OLD.reconciliation_token
     AND NEW.reconciliation_token IS NOT NULL AND NEW.reconciliation_epoch<=OLD.reconciliation_epoch THEN
    RAISE EXCEPTION 'Research reconciliation acquisition requires a fresh epoch' USING ERRCODE='23514';
  END IF;
  IF NEW.reconciliation_epoch>OLD.reconciliation_epoch AND
     (NEW.reconciliation_token IS NULL OR NEW.reconciliation_token IS NOT DISTINCT FROM OLD.reconciliation_token) THEN
    RAISE EXCEPTION 'Research epoch advancement requires new authority' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_guard_request_binding()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'Research request binding cannot be removed' USING ERRCODE='55000';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['state','command_digest']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['state','command_digest']) THEN
    RAISE EXCEPTION 'Research request identity is immutable' USING ERRCODE='55000';
  END IF;
  IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
  IF OLD.state <> 'bound' OR NEW.state <> 'scrubbed' OR NEW.command_digest IS NOT NULL THEN
    RAISE EXCEPTION 'Research request binding only permits content scrubbing' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_guard_job_identity()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.accounting_protocol='pilot_research_v1' THEN
      RAISE EXCEPTION 'Research acceptance job cannot be removed' USING ERRCODE='55000';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.accounting_protocol IS DISTINCT FROM OLD.accounting_protocol THEN
    RAISE EXCEPTION 'Research accounting protocol is immutable' USING ERRCODE='55000';
  END IF;
  IF OLD.accounting_protocol='pilot_research_v1' AND ROW(
    NEW.workspace_id,NEW.id,NEW.requested_by,NEW.type,NEW.scope_hash,NEW.provider,NEW.config_revision,NEW.generation,NEW.billing_reference,NEW.queued_at
  ) IS DISTINCT FROM ROW(
    OLD.workspace_id,OLD.id,OLD.requested_by,OLD.type,OLD.scope_hash,OLD.provider,OLD.config_revision,OLD.generation,OLD.billing_reference,OLD.queued_at
  ) THEN
    RAISE EXCEPTION 'Research job acceptance is immutable' USING ERRCODE='55000';
  END IF;
  -- The pilot privacy path clears the entire content-bearing array. Opaque
  -- accepted target/query commitments remain in immutable child records.
  IF OLD.accounting_protocol='pilot_research_v1' AND NEW.input_refs IS DISTINCT FROM OLD.input_refs
     AND NEW.input_refs IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'Research accepted input only permits irreversible clearing' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

--> statement-breakpoint
DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['intelligence_research_children','intelligence_research_authorizations','intelligence_research_finalities','intelligence_research_deliveries','intelligence_research_aggregates'] LOOP
    EXECUTE format('CREATE TRIGGER research_proof_immutable BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_reject_proof_mutation()',name);
  END LOOP;
  FOREACH name IN ARRAY ARRAY['intelligence_pilot_research_operations','intelligence_research_children','intelligence_research_authorizations','intelligence_research_finalities','intelligence_research_deliveries','intelligence_research_aggregates','intelligence_research_request_bindings'] LOOP
    EXECUTE format('CREATE TRIGGER research_proof_no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.intelligence_research_reject_proof_mutation()',name);
  END LOOP;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER research_operation_transition BEFORE UPDATE OR DELETE ON public.intelligence_pilot_research_operations
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_operation_transition();
--> statement-breakpoint
CREATE TRIGGER research_request_transition BEFORE UPDATE OR DELETE ON public.intelligence_research_request_bindings
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_request_binding();
--> statement-breakpoint
CREATE TRIGGER research_job_identity BEFORE UPDATE OR DELETE ON public.intelligence_research_jobs
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_job_identity();

--> statement-breakpoint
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

--> statement-breakpoint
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

--> statement-breakpoint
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
--> statement-breakpoint
CREATE TRIGGER intelligence_revision_source_class_guard BEFORE INSERT OR UPDATE ON public.intelligence_evidence_revisions
FOR EACH ROW EXECUTE FUNCTION public.intelligence_guard_revision_source_class();


-- Research full transaction integrity
-- Historical family integrity only. Birth authorization/usability and usage
-- projection guards are separate; mutable evidence content is never re-read here.
--> statement-breakpoint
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


-- Lifetime research has no opening inventory: its usage is exactly the sum of
-- persisted research lines. Run at COMMIT from both projection and line sides.
--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_assert_usage(target_grant uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE u public.billing_pilot_usage%ROWTYPE; actual_used numeric; actual_held numeric;
BEGIN
  SELECT * INTO u FROM public.billing_pilot_usage WHERE grant_id=target_grant AND meter='intelligence.research';
  IF NOT FOUND THEN RAISE EXCEPTION 'Research lifetime projection is missing' USING ERRCODE='23514'; END IF;
  SELECT coalesce(sum(l.committed),0),coalesce(sum(l.held),0) INTO actual_used,actual_held
    FROM public.billing_pilot_reservation_lines l JOIN public.billing_pilot_reservations r ON r.id=l.reservation_id
    WHERE r.grant_id=target_grant AND l.meter='intelligence.research';
  IF u.used IS DISTINCT FROM actual_used OR u.held IS DISTINCT FROM actual_held
    OR u.known_used_lower_bound IS DISTINCT FROM actual_used OR u.known_held_lower_bound IS DISTINCT FROM actual_held
  THEN RAISE EXCEPTION 'Research quota differs from persisted commitments' USING ERRCODE='23514'; END IF;
END;
$$;

-- The queued event is a locator, never the proof. Read the final committed row
-- family so multiple writes in one transaction are checked against final state.
--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_check_producer_family()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE row_data jsonb; target_workspace uuid; target_job uuid;
BEGIN
  row_data:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  target_workspace:=(row_data->>'workspace_id')::uuid;
  IF TG_TABLE_NAME='intelligence_research_jobs' THEN
    IF row_data->>'accounting_protocol'<>'pilot_research_v1' THEN RETURN NULL; END IF;
    target_job:=(row_data->>'id')::uuid;
  ELSE target_job:=(row_data->>'job_id')::uuid;
  END IF;
  PERFORM public.intelligence_research_assert_family(target_workspace,target_job);
  RETURN NULL;
END;
$$;

--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_check_billing_family()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE row_data jsonb; target_reservation uuid; r public.billing_pilot_reservations%ROWTYPE; o public.intelligence_pilot_research_operations%ROWTYPE;
BEGIN
  row_data:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  IF TG_TABLE_NAME='billing_pilot_reservations' THEN target_reservation:=(row_data->>'id')::uuid;
  ELSE target_reservation:=(row_data->>'reservation_id')::uuid; END IF;
  SELECT * INTO r FROM public.billing_pilot_reservations WHERE id=target_reservation;
  SELECT * INTO o FROM public.intelligence_pilot_research_operations WHERE reservation_id=target_reservation;
  IF o.job_id IS NOT NULL THEN
    PERFORM public.intelligence_research_assert_family(o.workspace_id,o.job_id);
    PERFORM public.intelligence_research_assert_usage(o.grant_id);
  ELSIF r.intent_json->>'protocol'='pilot_research_v1' THEN
    RAISE EXCEPTION 'Pilot research reservation requires its accepted producer family' USING ERRCODE='23514';
  ELSIF TG_TABLE_NAME='billing_pilot_reservation_lines' AND row_data->>'meter'='intelligence.research' AND TG_OP='INSERT' THEN
    -- No new legacy-label escape. Already-existing legacy commitments are not
    -- converted into invented producer proof by this migration.
    RAISE EXCEPTION 'New research commitment requires its accepted producer family' USING ERRCODE='23514';
  END IF;
  IF r.id IS NOT NULL AND EXISTS(SELECT 1 FROM public.billing_pilot_reservation_lines WHERE reservation_id=r.id AND meter='intelligence.research') THEN
    PERFORM public.intelligence_research_assert_usage(r.grant_id);
  END IF;
  RETURN NULL;
END;
$$;

--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_check_usage()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.meter='intelligence.research' THEN PERFORM public.intelligence_research_assert_usage(NEW.grant_id); END IF;
  RETURN NULL;
END;
$$;

--> statement-breakpoint
DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['intelligence_research_jobs','intelligence_pilot_research_operations','intelligence_research_children','intelligence_research_authorizations','intelligence_research_finalities','intelligence_research_deliveries','intelligence_research_aggregates','intelligence_research_request_bindings'] LOOP
    EXECUTE format('CREATE CONSTRAINT TRIGGER research_family_commit AFTER INSERT OR UPDATE OR DELETE ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_check_producer_family()',table_name);
  END LOOP;
  FOREACH table_name IN ARRAY ARRAY['billing_pilot_reservations','billing_pilot_reservation_lines','billing_pilot_settlement_evidence'] LOOP
    EXECUTE format('CREATE CONSTRAINT TRIGGER research_billing_commit AFTER INSERT OR UPDATE OR DELETE ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_check_billing_family()',table_name);
  END LOOP;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER research_usage_commit AFTER INSERT OR UPDATE ON public.billing_pilot_usage
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_check_usage();

--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_guard_billing_identity()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE is_research boolean;
BEGIN
  IF TG_TABLE_NAME='billing_pilot_reservation_lines' THEN
    is_research:=OLD.meter='intelligence.research' OR (TG_OP='UPDATE' AND NEW.meter='intelligence.research');
    IF NOT is_research THEN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END IF;
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Research commitment cannot be deleted' USING ERRCODE='55000'; END IF;
    IF ROW(NEW.reservation_id,NEW.workspace_id,NEW.meter,NEW.requested,NEW.approved_growth)
      IS DISTINCT FROM ROW(OLD.reservation_id,OLD.workspace_id,OLD.meter,OLD.requested,OLD.approved_growth)
    THEN RAISE EXCEPTION 'Research commitment identity is immutable' USING ERRCODE='55000'; END IF;
  ELSIF TG_TABLE_NAME='billing_pilot_reservations' THEN
    is_research:=EXISTS(SELECT 1 FROM public.billing_pilot_reservation_lines WHERE reservation_id=OLD.id AND meter='intelligence.research')
      OR EXISTS(SELECT 1 FROM public.intelligence_pilot_research_operations WHERE reservation_id=OLD.id);
    IF NOT is_research THEN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END IF;
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Research reservation cannot be deleted' USING ERRCODE='55000'; END IF;
    IF (to_jsonb(NEW)-ARRAY['state','version','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','version','updated_at'])
    THEN RAISE EXCEPTION 'Research reservation identity is immutable' USING ERRCODE='55000'; END IF;
  ELSIF TG_TABLE_NAME='billing_pilot_usage' AND OLD.meter='intelligence.research' AND TG_OP='DELETE' THEN
    RAISE EXCEPTION 'Research quota cannot be deleted' USING ERRCODE='55000';
  END IF;
  RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER research_line_identity BEFORE UPDATE OR DELETE ON public.billing_pilot_reservation_lines
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_billing_identity();
--> statement-breakpoint
CREATE TRIGGER research_reservation_identity BEFORE UPDATE OR DELETE ON public.billing_pilot_reservations
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_billing_identity();
--> statement-breakpoint
CREATE TRIGGER research_usage_identity BEFORE DELETE ON public.billing_pilot_usage
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_billing_identity();

--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_guard_billing_truncate()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM public.billing_pilot_usage WHERE meter='intelligence.research')
    OR EXISTS(SELECT 1 FROM public.intelligence_pilot_research_operations)
  THEN RAISE EXCEPTION 'Research accounting history cannot be truncated' USING ERRCODE='55000'; END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER research_lines_no_truncate BEFORE TRUNCATE ON public.billing_pilot_reservation_lines
FOR EACH STATEMENT EXECUTE FUNCTION public.intelligence_research_guard_billing_truncate();
--> statement-breakpoint
CREATE TRIGGER research_reservations_no_truncate BEFORE TRUNCATE ON public.billing_pilot_reservations
FOR EACH STATEMENT EXECUTE FUNCTION public.intelligence_research_guard_billing_truncate();
--> statement-breakpoint
CREATE TRIGGER research_usage_no_truncate BEFORE TRUNCATE ON public.billing_pilot_usage
FOR EACH STATEMENT EXECUTE FUNCTION public.intelligence_research_guard_billing_truncate();


--> statement-breakpoint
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

--> statement-breakpoint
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
--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_check_acceptance_birth()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.intelligence_research_assert_acceptance_birth(NEW.workspace_id,NEW.job_id);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER research_acceptance_birth AFTER INSERT ON public.intelligence_pilot_research_operations
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_check_acceptance_birth();

--> statement-breakpoint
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
--> statement-breakpoint
CREATE TRIGGER research_audit_identity BEFORE UPDATE OR DELETE ON public.identity_audit_events
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_audit_identity();

--> statement-breakpoint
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
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER research_audit_commit AFTER INSERT OR UPDATE ON public.identity_audit_events
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_check_audit_family();
--> statement-breakpoint
CREATE TRIGGER research_audits_no_truncate BEFORE TRUNCATE ON public.identity_audit_events
FOR EACH STATEMENT EXECUTE FUNCTION public.intelligence_research_guard_billing_truncate();


-- Full COMMIT guard wraps the same producer-only proof used before settlement.
--> statement-breakpoint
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


-- Only newly inserted facts are checked for current usability. Later erasure
-- cannot undo the already committed fact of delivery.
--> statement-breakpoint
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
--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_check_delivery_birth()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.intelligence_research_assert_delivery_birth(NEW.workspace_id,NEW.delivery_id);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER research_delivery_birth AFTER INSERT ON public.intelligence_research_deliveries
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_check_delivery_birth();

-- Owning-batch membership is historical identity. Mutable batch counts/outcome
-- can change while children arrive, but a batch cannot be reassigned afterwards.
--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_guard_batch_binding()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.workspace_id,NEW.id,NEW.job_id) IS DISTINCT FROM ROW(OLD.workspace_id,OLD.id,OLD.job_id)
    AND EXISTS(SELECT 1 FROM public.intelligence_research_deliveries WHERE workspace_id=OLD.workspace_id AND batch_id=OLD.id)
  THEN RAISE EXCEPTION 'Delivered research batch ownership is immutable' USING ERRCODE='55000'; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER research_batch_binding BEFORE UPDATE ON public.intelligence_research_batches
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_batch_binding();


-- A dispatch authorization must commit before any provider call. Checking only
-- INSERT preserves the original commitment after later revocation/lease expiry.
--> statement-breakpoint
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
--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_check_authorization_birth()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.intelligence_research_assert_authorization_birth(NEW.workspace_id,NEW.job_id,NEW.child_ordinal);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER research_authorization_birth AFTER INSERT ON public.intelligence_research_authorizations
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_check_authorization_birth();


-- Transaction identity is server-derived and immutable with its proof row.
--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_guard_birth_transaction()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.creation_transaction_id IS DISTINCT FROM txid_current() THEN
    RAISE EXCEPTION 'Research birth transaction identity differs' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER research_operation_birth_transaction BEFORE INSERT ON public.intelligence_pilot_research_operations
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_birth_transaction();
--> statement-breakpoint
CREATE TRIGGER research_authorization_birth_transaction BEFORE INSERT ON public.intelligence_research_authorizations
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_birth_transaction();
--> statement-breakpoint
CREATE TRIGGER research_delivery_birth_transaction BEFORE INSERT ON public.intelligence_research_deliveries
FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_guard_birth_transaction();

-- SET CONSTRAINTS may flush an INSERT event before the transaction ends. Every
-- subsequent relevant mutation therefore rechecks this transaction's births.
-- Older deliveries are excluded, so their legitimate erasure remains legal.
--> statement-breakpoint
CREATE FUNCTION public.intelligence_research_recheck_transaction_births()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE data jsonb; workspaces uuid[]; target_workspace uuid; row_fact record;
BEGIN
  workspaces:=ARRAY[]::uuid[];
  IF TG_OP<>'INSERT' THEN
    data:=to_jsonb(OLD);
    workspaces:=array_append(workspaces,(data->>(CASE WHEN TG_TABLE_NAME='identity_workspaces' THEN 'id' ELSE 'workspace_id' END))::uuid);
  END IF;
  IF TG_OP<>'DELETE' THEN
    data:=to_jsonb(NEW);
    workspaces:=array_append(workspaces,(data->>(CASE WHEN TG_TABLE_NAME='identity_workspaces' THEN 'id' ELSE 'workspace_id' END))::uuid);
  END IF;
  FOR target_workspace IN SELECT DISTINCT v FROM unnest(workspaces) v WHERE v IS NOT NULL ORDER BY v LOOP
    FOR row_fact IN SELECT job_id FROM public.intelligence_pilot_research_operations WHERE workspace_id=target_workspace AND creation_transaction_id=txid_current() ORDER BY job_id LOOP
      PERFORM public.intelligence_research_assert_acceptance_birth(target_workspace,row_fact.job_id);
    END LOOP;
    FOR row_fact IN SELECT job_id,child_ordinal FROM public.intelligence_research_authorizations WHERE workspace_id=target_workspace AND creation_transaction_id=txid_current() ORDER BY job_id,child_ordinal LOOP
      PERFORM public.intelligence_research_assert_authorization_birth(target_workspace,row_fact.job_id,row_fact.child_ordinal);
    END LOOP;
    FOR row_fact IN SELECT delivery_id FROM public.intelligence_research_deliveries WHERE workspace_id=target_workspace AND creation_transaction_id=txid_current() ORDER BY job_id,child_ordinal,delivery_id LOOP
      PERFORM public.intelligence_research_assert_delivery_birth(target_workspace,row_fact.delivery_id);
    END LOOP;
  END LOOP;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'identity_workspaces','identity_memberships','billing_pilot_grants',
    'intelligence_research_jobs','intelligence_pilot_research_operations',
    'intelligence_competitors','intelligence_mutation_receipts',
    'intelligence_evidence','intelligence_evidence_revisions','intelligence_research_batches',
    'billing_pilot_reservations','billing_pilot_reservation_lines'
  ] LOOP
    EXECUTE format('CREATE CONSTRAINT TRIGGER research_transaction_births AFTER UPDATE OR DELETE ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_recheck_transaction_births()',table_name);
  END LOOP;
END;
$$;
-- A finality INSERT can invalidate an authorization inserted earlier in this
-- same transaction even when no job/manifest/line UPDATE follows it.
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER research_finality_transaction_births AFTER INSERT ON public.intelligence_research_finalities
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.intelligence_research_recheck_transaction_births();
