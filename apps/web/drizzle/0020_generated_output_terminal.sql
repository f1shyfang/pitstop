-- Fenced Creative receipts and job-bound capacity/credit terminal settlement.

ALTER TABLE creative_jobs
  ADD COLUMN claim_fence bigint NOT NULL DEFAULT 0 CHECK (claim_fence >= 0);
--> statement-breakpoint
ALTER TABLE creative_jobs ADD CONSTRAINT creative_jobs_lease_pair_check
  CHECK ((lease_token IS NULL) = (lease_until IS NULL));
--> statement-breakpoint
ALTER TABLE creative_media ALTER COLUMN quota_ledger_family TYPE varchar(16);
--> statement-breakpoint
ALTER TABLE creative_media DROP CONSTRAINT creative_media_quota_ledger_family_check;
--> statement-breakpoint
ALTER TABLE creative_media ADD CONSTRAINT creative_media_quota_ledger_family_check
  CHECK (quota_ledger_family IS NULL OR quota_ledger_family IN ('legacy','pilot','generated'));
--> statement-breakpoint
DO $$
DECLARE matching_constraints text[];
BEGIN
  SELECT array_agg(conname) INTO matching_constraints
    FROM pg_constraint
   WHERE conrelid='creative_media'::regclass
     AND contype='c'
     AND pg_get_constraintdef(oid) ILIKE '%generated_output%'
     AND pg_get_constraintdef(oid) ILIKE '%source_job_id%'
     AND pg_get_constraintdef(oid) ILIKE '%reservation_id%'
     AND pg_get_constraintdef(oid) ILIKE '%quota_state%'
     AND pg_get_constraintdef(oid) ILIKE '%committed%';
  IF COALESCE(array_length(matching_constraints,1),0) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one Creative generated-output media constraint; found %',
      COALESCE(array_length(matching_constraints,1),0);
  END IF;
  EXECUTE format('ALTER TABLE creative_media DROP CONSTRAINT %I', matching_constraints[1]);
END;
$$;
--> statement-breakpoint
ALTER TABLE creative_media ADD CONSTRAINT creative_media_generated_output_check
  CHECK (context <> 'generated_output' OR
    (source_job_id IS NOT NULL AND reservation_id IS NOT NULL AND
      ((quota_state='committed' AND status='ready') OR (quota_state='deleted' AND status='archived'))));
--> statement-breakpoint
CREATE FUNCTION public.creative_jobs_claim_fence_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.claim_fence < OLD.claim_fence OR
     (NEW.lease_token IS DISTINCT FROM OLD.lease_token AND NEW.lease_token IS NOT NULL
       AND NEW.claim_fence <> OLD.claim_fence + 1) OR
     (NEW.lease_token IS NOT DISTINCT FROM OLD.lease_token AND NEW.claim_fence <> OLD.claim_fence) THEN
    RAISE EXCEPTION 'Creative job claim fence must advance exactly once per claim' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER creative_jobs_claim_fence_guard
  BEFORE UPDATE OF lease_token,claim_fence ON creative_jobs
  FOR EACH ROW EXECUTE FUNCTION public.creative_jobs_claim_fence_guard();
--> statement-breakpoint
CREATE TABLE creative_generation_receipts (
  id uuid CONSTRAINT creative_generation_receipts_pkey PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  job_id uuid NOT NULL,
  receipt_type varchar(32) NOT NULL CONSTRAINT creative_generation_receipts_type_check CHECK (receipt_type IN (
    'dispatch_intent', 'provider_observation', 'never_dispatched',
    'output_rejected',
    'output_put_intent', 'output_put_confirmed', 'output_put_failed', 'output_put_unknown',
    'output_delete_intent', 'output_delete_confirmed', 'terminal_proof'
  )),
  attempt_key varchar(220),
  claim_fence bigint NOT NULL CONSTRAINT creative_generation_receipts_fence_check CHECK (claim_fence > 0),
  claim_token uuid NOT NULL,
  receipt_sequence bigserial NOT NULL CONSTRAINT creative_generation_receipts_receipt_sequence_key UNIQUE,
  provider_key varchar(80),
  provider_client_ref text,
  provider_external_id text,
  object_key text,
  object_version text,
  provider_request_id varchar(200),
  payload jsonb NOT NULL CONSTRAINT creative_generation_receipts_payload_check CHECK (jsonb_typeof(payload) = 'object'),
  receipt_hash varchar(64) NOT NULL CONSTRAINT creative_generation_receipts_hash_check CHECK (receipt_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT creative_generation_receipts_workspace_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT creative_generation_receipts_scope_id_uq UNIQUE (workspace_id, job_id, id),
  CONSTRAINT creative_generation_receipts_job_fk FOREIGN KEY (workspace_id, job_id)
    REFERENCES creative_jobs(workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT creative_generation_receipts_never_dispatched_check CHECK (receipt_type <> 'never_dispatched' OR
    (provider_key IS NULL AND provider_client_ref IS NULL AND provider_external_id IS NULL AND attempt_key IS NULL)),
  CONSTRAINT creative_generation_receipts_attempt_check CHECK (receipt_type NOT IN ('output_rejected','output_put_intent','output_put_confirmed','output_put_failed','output_put_unknown',
      'output_delete_intent','output_delete_confirmed','provider_observation') OR
    (attempt_key IS NOT NULL AND length(attempt_key) BETWEEN 1 AND 220)),
  CONSTRAINT creative_generation_receipts_provider_observation_check CHECK (receipt_type <> 'provider_observation' OR
    (provider_key IS NOT NULL AND provider_client_ref IS NOT NULL AND provider_external_id IS NOT NULL)),
  CONSTRAINT creative_generation_receipts_output_rejected_check CHECK (receipt_type <> 'output_rejected' OR
    (provider_key IS NOT NULL AND provider_client_ref IS NOT NULL AND provider_external_id IS NOT NULL AND attempt_key IS NOT NULL)),
  CONSTRAINT creative_generation_receipts_terminal_attempt_check CHECK (receipt_type <> 'terminal_proof' OR attempt_key IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX creative_generation_receipts_job_type_idx
  ON creative_generation_receipts(workspace_id, job_id, receipt_type, created_at);
--> statement-breakpoint
CREATE UNIQUE INDEX creative_generation_receipts_attempt_event_uq
  ON creative_generation_receipts(workspace_id, job_id, receipt_type, attempt_key)
  WHERE attempt_key IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX creative_generation_receipts_dispatch_exclusion_uq
  ON creative_generation_receipts(workspace_id, job_id, receipt_type)
  WHERE receipt_type IN ('dispatch_intent','never_dispatched');
--> statement-breakpoint
CREATE FUNCTION public.creative_generation_receipts_reject_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Creative generation receipts are append-only' USING ERRCODE='55000';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER creative_generation_receipts_immutable
  BEFORE UPDATE OR DELETE ON creative_generation_receipts
  FOR EACH ROW EXECUTE FUNCTION public.creative_generation_receipts_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER creative_generation_receipts_no_truncate
  BEFORE TRUNCATE ON creative_generation_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION public.creative_generation_receipts_reject_mutation();
--> statement-breakpoint
CREATE FUNCTION public.creative_generation_receipts_claim_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE job creative_jobs%ROWTYPE;
BEGIN
  SELECT * INTO job FROM creative_jobs WHERE workspace_id=NEW.workspace_id AND id=NEW.job_id FOR UPDATE;
  IF job.id IS NULL OR job.claim_fence IS DISTINCT FROM NEW.claim_fence OR
     job.lease_token IS DISTINCT FROM NEW.claim_token OR job.lease_until IS NULL OR
     (job.lease_until > clock_timestamp()) IS NOT TRUE THEN
    RAISE EXCEPTION 'Creative generation receipt has a stale claim' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER creative_generation_receipts_claim_guard
  BEFORE INSERT ON creative_generation_receipts
  FOR EACH ROW EXECUTE FUNCTION public.creative_generation_receipts_claim_guard();
--> statement-breakpoint
CREATE FUNCTION public.creative_generation_receipts_effect_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE job creative_jobs%ROWTYPE;
BEGIN
  SELECT * INTO job FROM creative_jobs WHERE workspace_id=NEW.workspace_id AND id=NEW.job_id FOR UPDATE;
  IF NEW.receipt_type IN ('dispatch_intent','provider_observation','output_rejected','output_put_intent',
      'output_put_confirmed','output_put_failed','output_put_unknown') AND EXISTS (
      SELECT 1 FROM creative_generation_receipts r WHERE r.workspace_id=NEW.workspace_id AND r.job_id=NEW.job_id
        AND r.receipt_type='never_dispatched'
  ) THEN
    RAISE EXCEPTION 'Creative dispatch exclusion forbids later provider effects' USING ERRCODE='23514';
  END IF;
  IF NEW.receipt_type='never_dispatched' AND (
      job.provider_key IS NOT NULL OR job.provider_external_id IS NOT NULL OR
      EXISTS (SELECT 1 FROM creative_generation_receipts r WHERE r.workspace_id=NEW.workspace_id
        AND r.job_id=NEW.job_id AND r.receipt_type IN ('dispatch_intent','provider_observation','output_rejected','output_put_intent',
          'output_put_confirmed','output_put_failed','output_put_unknown'))
  ) THEN
    RAISE EXCEPTION 'Creative job has persisted dispatch evidence' USING ERRCODE='23514';
  END IF;
  IF NEW.receipt_type='dispatch_intent' AND EXISTS (
      SELECT 1 FROM creative_generation_receipts r WHERE r.workspace_id=NEW.workspace_id
        AND r.job_id=NEW.job_id AND r.receipt_type IN ('dispatch_intent','provider_observation','output_rejected','output_put_intent',
          'output_put_confirmed','output_put_failed','output_put_unknown')
  ) THEN
    RAISE EXCEPTION 'Creative job already has a durable dispatch intent' USING ERRCODE='23514';
  END IF;
  IF NEW.receipt_type IN ('dispatch_intent','output_rejected','output_put_intent','output_put_confirmed',
      'output_put_failed','output_put_unknown') AND job.settlement_state IN ('captured','released') THEN
    RAISE EXCEPTION 'Creative financial terminal state forbids new dispatch or PUT effects' USING ERRCODE='23514';
  END IF;
  IF NEW.receipt_type='dispatch_intent' AND job.settlement_state <> 'reserved' THEN
    RAISE EXCEPTION 'Creative dispatch requires held credit' USING ERRCODE='23514';
  END IF;
  IF NEW.receipt_type='output_put_intent' AND (
      job.output_quota_state <> 'reserved' OR NOT EXISTS (
        SELECT 1 FROM creative_generation_receipts r WHERE r.workspace_id=NEW.workspace_id
          AND r.job_id=NEW.job_id AND r.receipt_type='dispatch_intent') OR EXISTS (
        SELECT 1 FROM creative_generation_receipts r WHERE r.workspace_id=NEW.workspace_id
          AND r.job_id=NEW.job_id AND r.receipt_type='output_rejected') OR EXISTS (
        SELECT 1 FROM creative_generation_receipts i WHERE i.workspace_id=NEW.workspace_id
          AND i.job_id=NEW.job_id AND i.receipt_type='output_put_intent' AND NOT EXISTS (
            SELECT 1 FROM creative_generation_receipts o WHERE o.workspace_id=i.workspace_id
              AND o.job_id=i.job_id AND o.attempt_key=i.attempt_key
              AND o.receipt_type IN ('output_put_confirmed','output_put_failed'))) OR EXISTS (
        SELECT 1 FROM creative_generation_receipts p WHERE p.workspace_id=NEW.workspace_id
          AND p.job_id=NEW.job_id AND p.receipt_type='provider_observation'
          AND p.payload->>'authenticated'='true' AND (
            p.payload->>'status' IN ('failed','canceled') OR
            (p.payload->>'status'='succeeded' AND p.payload->>'outputCount'='0')))
  ) THEN
    RAISE EXCEPTION 'Creative PUT requires dispatch, held capacity, and no unresolved prior write' USING ERRCODE='23514';
  END IF;
  IF NEW.receipt_type='provider_observation' AND (
      COALESCE(NEW.payload->>'outputCount','') !~ '^[0-9]{1,6}$' OR
      (NEW.payload->>'outputCount')::integer > 100000 OR
      NEW.payload->>'authenticated' IS DISTINCT FROM 'true') THEN
    RAISE EXCEPTION 'Creative provider observation is missing bounded authenticated facts' USING ERRCODE='23514';
  END IF;
  IF NEW.receipt_type='output_rejected' AND (
      NEW.payload->>'workspaceId' IS DISTINCT FROM NEW.workspace_id::text OR
      NEW.payload->>'jobId' IS DISTINCT FROM NEW.job_id::text OR
      NEW.payload->>'actorId' IS DISTINCT FROM job.actor_id::text OR
      NEW.payload->>'inputHash' IS DISTINCT FROM job.input_hash OR
      NEW.payload->>'operation' IS DISTINCT FROM job.operation OR
      NEW.payload->>'providerObservationReceiptId' IS NULL OR
      NEW.payload->>'reasonCode' NOT IN ('OUTPUT_COUNT_INVALID','OUTPUT_URL_INVALID','OUTPUT_TOO_LARGE',
        'OUTPUT_MIME_UNSUPPORTED','OUTPUT_VERIFICATION_FAILED','OUTPUT_DIMENSIONS_INVALID',
        'OUTPUT_DURATION_INVALID','OUTPUT_STORAGE_REJECTED') OR
      NEW.payload->>'outputCount' IS NULL OR
      NOT EXISTS (SELECT 1 FROM creative_generation_receipts p WHERE p.workspace_id=NEW.workspace_id
        AND p.job_id=NEW.job_id AND p.id::text=NEW.payload->>'providerObservationReceiptId'
        AND p.receipt_type='provider_observation' AND p.provider_key=NEW.provider_key
        AND p.provider_client_ref=NEW.provider_client_ref AND p.provider_external_id=NEW.provider_external_id
        AND p.payload->>'status'='succeeded' AND p.payload->>'authenticated'='true'
        AND p.payload->>'actorId'=job.actor_id::text
        AND p.payload->>'inputHash'=job.input_hash
        AND p.payload->>'workspaceId'=NEW.workspace_id::text
        AND p.payload->>'jobId'=NEW.job_id::text
        AND p.payload->>'operation'=job.operation
        AND p.payload->>'modelVersion'=(SELECT q.capability_version FROM creative_quotes q
          WHERE q.workspace_id=job.workspace_id AND q.id=job.quote_id)
        AND p.payload->>'modelVersion'=NEW.payload->>'modelVersion'
        AND p.payload->>'outputCount'=NEW.payload->>'outputCount') OR
      EXISTS (SELECT 1 FROM creative_generation_receipts r WHERE r.workspace_id=NEW.workspace_id
        AND r.job_id=NEW.job_id AND r.receipt_type='output_rejected') OR
      EXISTS (SELECT 1 FROM creative_generation_receipts i WHERE i.workspace_id=NEW.workspace_id
        AND i.job_id=NEW.job_id AND i.receipt_type='output_put_intent' AND NOT EXISTS (
          SELECT 1 FROM creative_generation_receipts o WHERE o.workspace_id=i.workspace_id
            AND o.job_id=i.job_id AND o.attempt_key=i.attempt_key
            AND o.receipt_type IN ('output_put_confirmed','output_put_failed'))) OR
      EXISTS (SELECT 1 FROM creative_generation_receipts c WHERE c.workspace_id=NEW.workspace_id
        AND c.job_id=NEW.job_id AND c.receipt_type='output_put_confirmed'
        AND NOT EXISTS (SELECT 1 FROM creative_generation_receipts d WHERE d.workspace_id=c.workspace_id
          AND d.job_id=c.job_id AND d.receipt_type='output_delete_confirmed'
          AND d.attempt_key=c.attempt_key AND d.object_key=c.object_key AND d.object_version=c.object_version))
  ) THEN
    RAISE EXCEPTION 'Creative rejected output lacks authenticated successful provider evidence' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER creative_generation_receipts_effect_guard
  BEFORE INSERT ON creative_generation_receipts
  FOR EACH ROW EXECUTE FUNCTION public.creative_generation_receipts_effect_guard();
--> statement-breakpoint
CREATE FUNCTION public.creative_generation_terminal_proof_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  source_ids jsonb;
  source_hashes jsonb;
  source_id text;
  source_hash text;
  source_count integer;
  idx integer;
  dispatch creative_generation_receipts%ROWTYPE;
  provider creative_generation_receipts%ROWTYPE;
  rejection creative_generation_receipts%ROWTYPE;
  output_receipt creative_generation_receipts%ROWTYPE;
  exclusion creative_generation_receipts%ROWTYPE;
  deleted_count integer;
  expected_deletions integer;
  source_job creative_jobs%ROWTYPE;
  write_row creative_generation_receipts%ROWTYPE;
  definitive_row creative_generation_receipts%ROWTYPE;
  unknown_row creative_generation_receipts%ROWTYPE;
  source_quote creative_quotes%ROWTYPE;
  prev_sequence bigint := 0;
  current_sequence bigint;
  complete_source_count integer;
BEGIN
  IF NEW.receipt_type <> 'terminal_proof' THEN RETURN NEW; END IF;
  SELECT * INTO source_job FROM creative_jobs
    WHERE workspace_id=NEW.workspace_id AND id=NEW.job_id FOR UPDATE;
  SELECT * INTO source_quote FROM creative_quotes
    WHERE workspace_id=source_job.workspace_id AND id=source_job.quote_id;
  IF source_job.id IS NULL OR NEW.payload->>'billingOperationId' IS DISTINCT FROM source_job.reservation_id
     OR NEW.payload->>'outputReservationId' IS DISTINCT FROM source_job.output_quota_reservation_id
     OR NEW.payload->>'actorId' IS DISTINCT FROM source_job.actor_id::text
     OR NEW.payload->>'inputHash' IS DISTINCT FROM source_job.input_hash
     OR source_quote.id IS NULL OR source_quote.capability_version IS NULL
     OR length(source_quote.capability_version)=0 THEN
    RAISE EXCEPTION 'Creative terminal aggregate differs from its locked job identity' USING ERRCODE='23514';
  END IF;
  source_ids := NEW.payload->'sourceReceiptIds';
  source_hashes := NEW.payload->'sourceReceiptHashes';
  IF jsonb_typeof(source_ids) IS DISTINCT FROM 'array' OR jsonb_typeof(source_hashes) IS DISTINCT FROM 'array'
     OR jsonb_array_length(source_ids) = 0
     OR jsonb_array_length(source_ids) <> jsonb_array_length(source_hashes)
     OR NEW.payload->>'workspaceId' <> NEW.workspace_id::text
     OR NEW.payload->>'jobId' <> NEW.job_id::text
     OR NEW.claim_fence < 1 THEN
    RAISE EXCEPTION 'Creative terminal aggregate is missing aligned source evidence' USING ERRCODE='23514';
  END IF;
  source_count := jsonb_array_length(source_ids);
  IF (SELECT count(*) FROM jsonb_array_elements_text(source_ids)) <>
       (SELECT count(DISTINCT value) FROM jsonb_array_elements_text(source_ids)) THEN
    RAISE EXCEPTION 'Creative terminal aggregate repeats source receipt IDs' USING ERRCODE='23514';
  END IF;
  FOR idx IN 0..source_count-1 LOOP
    source_id := source_ids->>idx;
    source_hash := source_hashes->>idx;
    IF source_id IS NULL OR source_hash IS NULL OR source_hash !~ '^[0-9a-f]{64}$' OR NOT EXISTS (
      SELECT 1 FROM creative_generation_receipts r
       WHERE r.workspace_id=NEW.workspace_id AND r.job_id=NEW.job_id AND r.id::text=source_id
         AND r.receipt_type <> 'terminal_proof' AND r.receipt_hash=source_hash
         AND r.claim_fence <= NEW.claim_fence
         AND r.payload->>'workspaceId'=NEW.payload->>'workspaceId'
         AND r.payload->>'jobId'=NEW.payload->>'jobId'
         AND r.payload->>'actorId'=NEW.payload->>'actorId'
         AND r.payload->>'inputHash'=NEW.payload->>'inputHash'
         AND r.payload->>'operation'=NEW.payload->>'operation'
    ) THEN
      RAISE EXCEPTION 'Creative terminal aggregate source reference is invalid' USING ERRCODE='23514';
    END IF;
    SELECT r.receipt_sequence INTO current_sequence FROM creative_generation_receipts r
      WHERE r.workspace_id=NEW.workspace_id AND r.job_id=NEW.job_id AND r.id::text=source_id;
    IF current_sequence <= prev_sequence THEN
      RAISE EXCEPTION 'Creative terminal aggregate source list is not receipt-sequence ordered' USING ERRCODE='23514';
    END IF;
    prev_sequence := current_sequence;
  END LOOP;
  SELECT count(*) INTO complete_source_count FROM creative_generation_receipts r
    WHERE r.workspace_id=NEW.workspace_id AND r.job_id=NEW.job_id AND r.receipt_type <> 'terminal_proof';
  IF source_count <> complete_source_count THEN
    RAISE EXCEPTION 'Creative terminal aggregate omits persisted source evidence' USING ERRCODE='23514';
  END IF;
  IF NEW.payload->>'billingOperationId' IS NULL OR NEW.payload->>'outputReservationId' IS NULL
     OR NEW.payload->>'actorId' IS NULL OR NEW.payload->>'inputHash' IS NULL
     OR NEW.payload->>'operation' IS NULL THEN
    RAISE EXCEPTION 'Creative terminal aggregate identity is incomplete' USING ERRCODE='23514';
  END IF;
  IF NEW.payload->>'dispatchReceiptId' IS NOT NULL THEN
    SELECT * INTO dispatch FROM creative_generation_receipts r
      WHERE r.workspace_id=NEW.workspace_id AND r.job_id=NEW.job_id
        AND r.id::text=NEW.payload->>'dispatchReceiptId' AND r.receipt_type='dispatch_intent'
        AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(source_ids) s(id) WHERE s.id=r.id::text);
    IF dispatch.id IS NULL OR dispatch.provider_key IS DISTINCT FROM NEW.payload->>'providerKey'
       OR dispatch.provider_client_ref IS DISTINCT FROM source_job.provider_client_ref
       OR dispatch.provider_client_ref IS DISTINCT FROM NEW.payload->>'clientReference'
       OR dispatch.provider_client_ref IS DISTINCT FROM dispatch.payload->>'clientReference'
       OR dispatch.provider_key IS DISTINCT FROM source_job.provider_key
       OR dispatch.payload->>'model' IS DISTINCT FROM source_job.input_snapshot->>'model'
       OR dispatch.payload->>'modelVersion' IS DISTINCT FROM source_quote.capability_version
       OR dispatch.payload->>'actorId' IS DISTINCT FROM NEW.payload->>'actorId'
       OR dispatch.payload->>'inputHash' IS DISTINCT FROM NEW.payload->>'inputHash'
       OR dispatch.payload->>'operation' IS DISTINCT FROM NEW.payload->>'operation'
       OR dispatch.payload->>'modelVersion' IS DISTINCT FROM NEW.payload->>'modelVersion' THEN
      RAISE EXCEPTION 'Creative terminal aggregate dispatch binding is invalid' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.payload->>'providerReceiptId' IS NOT NULL THEN
    SELECT * INTO provider FROM creative_generation_receipts r
      WHERE r.workspace_id=NEW.workspace_id AND r.job_id=NEW.job_id
        AND r.id::text=NEW.payload->>'providerReceiptId' AND r.receipt_type='provider_observation'
        AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(source_ids) s(id) WHERE s.id=r.id::text);
    IF dispatch.id IS NULL OR provider.id IS NULL
       OR provider.attempt_key IS NULL OR provider.provider_key IS DISTINCT FROM dispatch.provider_key
       OR provider.provider_client_ref IS DISTINCT FROM dispatch.provider_client_ref
       OR provider.provider_external_id IS DISTINCT FROM source_job.provider_external_id
       OR provider.payload->>'modelVersion' IS DISTINCT FROM dispatch.payload->>'modelVersion'
       OR provider.payload->>'modelVersion' IS DISTINCT FROM source_quote.capability_version
       OR provider.payload->>'authenticated' IS DISTINCT FROM 'true'
       OR provider.payload->>'status' NOT IN ('succeeded','failed','canceled')
       OR EXISTS (SELECT 1 FROM creative_generation_receipts later
          WHERE later.workspace_id=provider.workspace_id AND later.job_id=provider.job_id
            AND later.receipt_type='provider_observation'
            AND later.receipt_sequence>provider.receipt_sequence)
       OR provider.payload->>'actorId' IS DISTINCT FROM NEW.payload->>'actorId'
       OR provider.payload->>'inputHash' IS DISTINCT FROM NEW.payload->>'inputHash'
       OR provider.payload->>'operation' IS DISTINCT FROM NEW.payload->>'operation' THEN
      RAISE EXCEPTION 'Creative terminal aggregate provider binding is invalid' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.payload->>'outputReceiptId' IS NOT NULL THEN
    SELECT * INTO output_receipt FROM creative_generation_receipts r
      WHERE r.workspace_id=NEW.workspace_id AND r.job_id=NEW.job_id
        AND r.id::text=NEW.payload->>'outputReceiptId' AND r.receipt_type='output_put_confirmed'
        AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(source_ids) s(id) WHERE s.id=r.id::text);
    IF output_receipt.id IS NULL OR output_receipt.object_key IS DISTINCT FROM NEW.payload#>>'{object,objectKey}'
       OR output_receipt.object_version IS DISTINCT FROM NEW.payload#>>'{object,objectVersion}'
       OR output_receipt.payload->>'assetId' IS DISTINCT FROM NEW.payload#>>'{object,assetId}'
       OR output_receipt.payload->>'checksumSha256' IS DISTINCT FROM NEW.payload#>>'{object,checksumSha256}'
       OR output_receipt.payload->>'byteSize' IS DISTINCT FROM NEW.payload#>>'{object,byteSize}'
       OR output_receipt.id::text IS DISTINCT FROM NEW.payload#>>'{object,writeReceiptId}'
       OR NOT EXISTS (SELECT 1 FROM creative_generation_receipts wi
          WHERE wi.workspace_id=output_receipt.workspace_id AND wi.job_id=output_receipt.job_id
            AND wi.receipt_type='output_put_intent' AND wi.attempt_key=output_receipt.attempt_key
            AND wi.id::text=output_receipt.payload->>'intentReceiptId'
            AND wi.object_key=output_receipt.object_key
            AND wi.payload->>'writeAttemptKey'=wi.attempt_key
            AND wi.payload->>'objectKey'=wi.object_key
            AND wi.payload->>'assetId'=output_receipt.payload->>'assetId'
            AND wi.payload->>'checksumSha256'=output_receipt.payload->>'checksumSha256'
            AND wi.payload->>'byteSize'=output_receipt.payload->>'byteSize') THEN
      RAISE EXCEPTION 'Creative terminal aggregate output binding is invalid' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.payload->>'outputRejectedReceiptId' IS NOT NULL THEN
    SELECT * INTO rejection FROM creative_generation_receipts r
      WHERE r.workspace_id=NEW.workspace_id AND r.job_id=NEW.job_id
        AND r.id::text=NEW.payload->>'outputRejectedReceiptId' AND r.receipt_type='output_rejected'
        AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(source_ids) s(id) WHERE s.id=r.id::text);
    IF rejection.id IS NULL OR provider.id IS NULL
       OR rejection.provider_key IS DISTINCT FROM provider.provider_key
       OR rejection.provider_client_ref IS DISTINCT FROM provider.provider_client_ref
       OR rejection.provider_external_id IS DISTINCT FROM provider.provider_external_id
       OR rejection.payload->>'providerObservationReceiptId' IS DISTINCT FROM provider.id::text
       OR rejection.payload->>'modelVersion' IS DISTINCT FROM provider.payload->>'modelVersion'
       OR rejection.payload->>'outputCount' IS DISTINCT FROM provider.payload->>'outputCount'
       OR provider.payload->>'status' IS DISTINCT FROM 'succeeded'
       OR rejection.payload->>'reasonCode' NOT IN ('OUTPUT_COUNT_INVALID','OUTPUT_URL_INVALID','OUTPUT_TOO_LARGE',
          'OUTPUT_MIME_UNSUPPORTED','OUTPUT_VERIFICATION_FAILED','OUTPUT_DIMENSIONS_INVALID',
          'OUTPUT_DURATION_INVALID','OUTPUT_STORAGE_REJECTED') THEN
      RAISE EXCEPTION 'Creative output rejection aggregate binding is invalid' USING ERRCODE='23514';
    END IF;
  END IF;
  FOR write_row IN SELECT * FROM creative_generation_receipts r
    WHERE r.workspace_id=NEW.workspace_id AND r.job_id=NEW.job_id AND r.receipt_type='output_put_intent'
  LOOP
    SELECT * INTO definitive_row FROM creative_generation_receipts r
      WHERE r.workspace_id=write_row.workspace_id AND r.job_id=write_row.job_id
        AND r.attempt_key=write_row.attempt_key AND r.receipt_type IN ('output_put_confirmed','output_put_failed')
      ORDER BY r.receipt_sequence DESC LIMIT 1;
    IF definitive_row.id IS NULL OR NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(source_ids) s(id) WHERE s.id=write_row.id::text
    ) OR NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(source_ids) s(id) WHERE s.id=definitive_row.id::text
    ) OR definitive_row.payload->>'intentReceiptId' IS DISTINCT FROM write_row.id::text THEN
      RAISE EXCEPTION 'Creative aggregate includes an unresolved or unlinked PUT attempt' USING ERRCODE='23514';
    END IF;
    FOR unknown_row IN SELECT * FROM creative_generation_receipts r
      WHERE r.workspace_id=write_row.workspace_id AND r.job_id=write_row.job_id
        AND r.attempt_key=write_row.attempt_key AND r.receipt_type='output_put_unknown'
    LOOP
      IF NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(source_ids) s(id) WHERE s.id=unknown_row.id::text
      ) OR NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(COALESCE(definitive_row.payload->'resolvesReceiptIds','[]'::jsonb)) resolved(id)
          WHERE resolved.id=unknown_row.id::text
      ) OR definitive_row.receipt_sequence <= unknown_row.receipt_sequence THEN
        RAISE EXCEPTION 'Creative aggregate leaves historical unknown PUT evidence unresolved' USING ERRCODE='23514';
      END IF;
    END LOOP;
    IF definitive_row.receipt_type='output_put_confirmed' AND
       (definitive_row.object_key IS DISTINCT FROM write_row.object_key
        OR definitive_row.object_version IS NULL
        OR definitive_row.payload->>'assetId' IS DISTINCT FROM write_row.payload->>'assetId'
        OR definitive_row.payload->>'checksumSha256' IS DISTINCT FROM write_row.payload->>'checksumSha256'
        OR definitive_row.payload->>'byteSize' IS DISTINCT FROM write_row.payload->>'byteSize') THEN
      RAISE EXCEPTION 'Creative confirmed PUT differs from exact intent facts' USING ERRCODE='23514';
    END IF;
    IF definitive_row.receipt_type='output_put_failed' AND
       (definitive_row.payload->>'definitiveFailure' IS DISTINCT FROM 'true'
        OR definitive_row.payload->>'outcome' IS DISTINCT FROM 'failed') THEN
      RAISE EXCEPTION 'Creative failed PUT is not definitive no-write evidence' USING ERRCODE='23514';
    END IF;
  END LOOP;
  IF NEW.payload->>'kind'='never_dispatched' THEN
    SELECT * INTO exclusion FROM creative_generation_receipts r
      WHERE r.workspace_id=NEW.workspace_id AND r.job_id=NEW.job_id
        AND r.id::text=NEW.payload->>'dispatchExclusionReceiptId' AND r.receipt_type='never_dispatched'
        AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(source_ids) s(id) WHERE s.id=r.id::text);
    IF exclusion.id IS NULL OR NEW.payload->>'outcome' <> 'released'
       OR source_job.settlement_state NOT IN ('release_pending','reconciling','released')
       OR source_job.output_quota_state NOT IN ('reserved','release_pending','unknown','released')
       OR dispatch.id IS NOT NULL OR provider.id IS NOT NULL OR output_receipt.id IS NOT NULL
       OR EXISTS (SELECT 1 FROM creative_generation_receipts r WHERE r.workspace_id=NEW.workspace_id
          AND r.job_id=NEW.job_id AND r.receipt_type IN ('dispatch_intent','provider_observation','output_rejected','output_put_intent',
            'output_put_confirmed','output_put_failed','output_put_unknown')) THEN
      RAISE EXCEPTION 'Creative no-dispatch aggregate contradicts persisted effects' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.payload->>'kind' IN ('captured_output','terminal_no_output','deleted_output') THEN
    IF dispatch.id IS NULL OR provider.id IS NULL THEN
      RAISE EXCEPTION 'Creative terminal aggregate requires causal dispatch and provider evidence' USING ERRCODE='23514';
    END IF;
    IF NEW.payload->>'kind'='captured_output' AND
       (NEW.payload->>'outcome' <> 'captured' OR provider.payload->>'status' <> 'succeeded'
        OR output_receipt.id IS NULL OR NEW.payload->'object' IS NULL OR NEW.payload->>'outputReceiptId' IS NULL) THEN
      RAISE EXCEPTION 'Creative capture aggregate requires provider success and exact output' USING ERRCODE='23514';
    END IF;
    IF NEW.payload->>'kind'='captured_output' AND (
       (SELECT count(*) FROM creative_generation_receipts r WHERE r.workspace_id=NEW.workspace_id
          AND r.job_id=NEW.job_id AND r.receipt_type='output_put_confirmed') <> 1
       OR source_job.execution_state <> 'output_verified'
       OR source_job.settlement_state NOT IN ('capture_pending','reconciling','captured')
       OR source_job.output_quota_state NOT IN ('reserved','commit_pending','committed')
       OR EXISTS (SELECT 1 FROM creative_generation_receipts d WHERE d.workspace_id=output_receipt.workspace_id
          AND d.job_id=output_receipt.job_id AND d.receipt_type='output_delete_confirmed'
          AND d.attempt_key=output_receipt.attempt_key AND d.object_key=output_receipt.object_key
          AND d.object_version=output_receipt.object_version)
       OR jsonb_array_length(COALESCE(NEW.payload->'deletionReceiptIds','[]'::jsonb)) <> 0
    ) THEN
      RAISE EXCEPTION 'Creative capture aggregate must have one surviving object' USING ERRCODE='23514';
    END IF;
    IF NEW.payload->>'kind'='terminal_no_output' AND
       (NEW.payload->>'outcome' <> 'released' OR output_receipt.id IS NOT NULL
        OR provider.payload->>'status' NOT IN ('succeeded','failed','canceled')
        OR (provider.payload->>'status'='succeeded'
          AND COALESCE((provider.payload->>'outputCount')::integer,0)>0
          AND rejection.id IS NULL AND NOT EXISTS (
            SELECT 1 FROM creative_generation_receipts r WHERE r.workspace_id=NEW.workspace_id
              AND r.job_id=NEW.job_id AND r.receipt_type='output_put_confirmed'))
        OR source_job.settlement_state NOT IN ('release_pending','reconciling','released')
        OR source_job.output_quota_state NOT IN ('reserved','release_pending','unknown','released')) THEN
      RAISE EXCEPTION 'Creative release aggregate lacks terminal no-output state' USING ERRCODE='23514';
    END IF;
    IF NEW.payload->>'kind'='deleted_output' AND
       (NEW.payload->>'outcome' <> 'storage_deleted' OR output_receipt.id IS NULL
        OR NEW.payload->'object' IS NULL OR provider.payload->>'status' <> 'succeeded') THEN
      RAISE EXCEPTION 'Creative storage deletion aggregate lacks captured output lineage' USING ERRCODE='23514';
    END IF;
    IF NEW.payload->>'kind'='deleted_output' AND (
       source_job.settlement_state <> 'captured'
       OR source_job.output_quota_state NOT IN ('committed','release_pending','released')
       OR jsonb_array_length(COALESCE(source_job.result_manifest->'objects','[]'::jsonb)) <> 1
       OR source_job.result_manifest#>>'{objects,0,assetId}' IS DISTINCT FROM NEW.payload#>>'{object,assetId}'
       OR source_job.result_manifest#>>'{objects,0,objectKey}' IS DISTINCT FROM NEW.payload#>>'{object,objectKey}'
       OR source_job.result_manifest#>>'{objects,0,objectVersion}' IS DISTINCT FROM NEW.payload#>>'{object,objectVersion}'
       OR source_job.result_manifest#>>'{objects,0,checksumSha256}' IS DISTINCT FROM NEW.payload#>>'{object,checksumSha256}'
       OR source_job.result_manifest#>>'{objects,0,byteSize}' IS DISTINCT FROM NEW.payload#>>'{object,byteSize}'
    ) THEN
      RAISE EXCEPTION 'Creative storage deletion differs from the original captured object' USING ERRCODE='23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'Creative terminal aggregate kind is unsupported' USING ERRCODE='23514';
  END IF;
  IF NEW.payload->>'kind' IN ('terminal_no_output','deleted_output') THEN
    expected_deletions := COALESCE(jsonb_array_length(NEW.payload->'deletionReceiptIds'),0);
    IF expected_deletions <> (SELECT count(*) FROM creative_generation_receipts r WHERE r.workspace_id=NEW.workspace_id
        AND r.job_id=NEW.job_id AND r.receipt_type='output_put_confirmed') THEN
      RAISE EXCEPTION 'Creative terminal aggregate must account for every confirmed output version' USING ERRCODE='23514';
    END IF;
    SELECT count(*) INTO deleted_count
      FROM jsonb_array_elements_text(COALESCE(NEW.payload->'deletionReceiptIds','[]'::jsonb)) d(id)
      JOIN creative_generation_receipts del ON del.id::text=d.id AND del.workspace_id=NEW.workspace_id
        AND del.job_id=NEW.job_id AND del.receipt_type='output_delete_confirmed'
        AND del.provider_request_id IS NOT NULL AND del.payload->>'outcome'='deleted'
        AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(source_ids) s(id) WHERE s.id=del.id::text)
      JOIN creative_generation_receipts di ON di.id::text=del.payload->>'deleteIntentReceiptId'
        AND di.workspace_id=del.workspace_id AND di.job_id=del.job_id AND di.receipt_type='output_delete_intent'
        AND di.attempt_key=del.attempt_key AND di.object_key=del.object_key AND di.object_version=del.object_version;
    IF deleted_count <> expected_deletions THEN
      RAISE EXCEPTION 'Creative terminal aggregate deletion refs are invalid' USING ERRCODE='23514';
    END IF;
    IF NEW.payload->>'kind'='terminal_no_output' AND EXISTS (
      SELECT 1 FROM creative_generation_receipts put WHERE put.workspace_id=NEW.workspace_id AND put.job_id=NEW.job_id
        AND put.receipt_type='output_put_confirmed' AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(NEW.payload->'deletionReceiptIds') d(id)
          JOIN creative_generation_receipts del ON del.id::text=d.id AND del.workspace_id=put.workspace_id
            AND del.job_id=put.job_id AND del.receipt_type='output_delete_confirmed'
            AND del.attempt_key=put.attempt_key AND del.object_key=put.object_key AND del.object_version=put.object_version
        )
    ) THEN RAISE EXCEPTION 'Creative no-output aggregate leaves a written version undeleted' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER creative_generation_terminal_proof_guard
  BEFORE INSERT ON creative_generation_receipts
  FOR EACH ROW EXECUTE FUNCTION public.creative_generation_terminal_proof_guard();
--> statement-breakpoint
ALTER TABLE billing_pilot_generated_output_effects
  ADD COLUMN terminal_receipt_id uuid,
  ADD COLUMN terminal_receipt_hash varchar(64),
  ADD COLUMN job_claim_token uuid;
--> statement-breakpoint
ALTER TABLE billing_pilot_generated_output_effects
  DROP CONSTRAINT billing_pilot_generated_output_effects_hold_only_check,
  DROP CONSTRAINT billing_pilot_generated_output_effects_transition_check,
  DROP CONSTRAINT billing_pilot_generated_output_effects_job_fence_check,
  DROP CONSTRAINT billing_pilot_generated_output_effects_binding_check;
--> statement-breakpoint
ALTER TABLE billing_pilot_generated_output_effects
  ADD CONSTRAINT billing_pilot_generated_output_effects_transition_check CHECK (
    (kind='hold' AND before_state IS NULL AND after_state='held' AND actual_bytes IS NULL AND
      object_key IS NULL AND object_version IS NULL AND checksum_sha256 IS NULL AND
      output_effect_id IS NULL AND no_output_effect_id IS NULL AND deletion_effect_id IS NULL AND
      provider_request_id IS NULL AND previous_effect_id IS NULL AND previous_version=0 AND
      terminal_receipt_id IS NULL AND terminal_receipt_hash IS NULL AND job_claim_token IS NULL) OR
    (kind='capture' AND before_state='held' AND after_state='used' AND actual_bytes BETWEEN 1 AND requested_bytes AND
      object_key IS NOT NULL AND object_key<>'' AND object_version IS NOT NULL AND object_version<>'' AND
      checksum_sha256 ~ '^[0-9a-f]{64}$' AND output_effect_id IS NOT NULL AND
      no_output_effect_id IS NULL AND provider_request_id IS NOT NULL AND previous_version>=1 AND
      terminal_receipt_id IS NOT NULL AND terminal_receipt_hash ~ '^[0-9a-f]{64}$' AND job_claim_token IS NOT NULL) OR
    (kind='release_held' AND before_state='held' AND after_state='released' AND actual_bytes IS NULL AND
      no_output_effect_id IS NOT NULL AND output_effect_id IS NULL AND previous_version>=1 AND
      terminal_receipt_id IS NOT NULL AND terminal_receipt_hash ~ '^[0-9a-f]{64}$' AND job_claim_token IS NOT NULL) OR
    (kind='release_used' AND before_state='used' AND after_state='released' AND actual_bytes BETWEEN 1 AND requested_bytes AND
      object_key IS NOT NULL AND object_key<>'' AND object_version IS NOT NULL AND object_version<>'' AND
      checksum_sha256 ~ '^[0-9a-f]{64}$' AND deletion_effect_id IS NOT NULL AND
      output_effect_id IS NOT NULL AND no_output_effect_id IS NULL AND previous_version>=2 AND
      terminal_receipt_id IS NOT NULL AND terminal_receipt_hash ~ '^[0-9a-f]{64}$' AND job_claim_token IS NOT NULL)
  ),
  ADD CONSTRAINT billing_pilot_generated_output_effects_job_fence_check CHECK (
    (kind='hold' AND job_fence=0 AND previous_version=0) OR
    (kind<>'hold' AND job_fence BETWEEN 1 AND 9000000000000000 AND previous_version>=1)
  ),
  ADD CONSTRAINT billing_pilot_generated_output_effects_binding_check CHECK (
    input_hash ~ '^[0-9a-f]{64}$' AND binding_hash ~ '^[0-9a-f]{64}$' AND result_hash ~ '^[0-9a-f]{64}$' AND
    ((operation IN ('image','persona_base') AND requested_bytes=10485760) OR
     (operation='video' AND requested_bytes=52428800)) AND
    (checksum_sha256 IS NULL OR checksum_sha256 ~ '^[0-9a-f]{64}$') AND
    kind IN ('hold','capture','release_held','release_used')
  );
--> statement-breakpoint
ALTER TABLE billing_pilot_generated_output_effects
  DROP CONSTRAINT billing_pilot_generated_output_effects_kind_uq;
--> statement-breakpoint
ALTER TABLE billing_pilot_generated_output_effects
  ADD CONSTRAINT billing_pilot_generated_output_effects_kind_uq
  UNIQUE(allocation_id,kind);
--> statement-breakpoint
ALTER TABLE billing_pilot_generated_output_effects
  ADD CONSTRAINT billing_pilot_generated_output_terminal_receipt_fk
  FOREIGN KEY(workspace_id,job_id,terminal_receipt_id)
  REFERENCES creative_generation_receipts(workspace_id,job_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE billing_pilot_generated_output_effects
  ADD CONSTRAINT billing_pilot_generated_output_source_receipt_fk
  FOREIGN KEY(workspace_id,job_id,output_effect_id)
  REFERENCES creative_generation_receipts(workspace_id,job_id,id) ON DELETE RESTRICT,
  ADD CONSTRAINT billing_pilot_generated_output_no_output_receipt_fk
  FOREIGN KEY(workspace_id,job_id,no_output_effect_id)
  REFERENCES creative_generation_receipts(workspace_id,job_id,id) ON DELETE RESTRICT,
  ADD CONSTRAINT billing_pilot_generated_output_delete_receipt_fk
  FOREIGN KEY(workspace_id,job_id,deletion_effect_id)
  REFERENCES creative_generation_receipts(workspace_id,job_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
CREATE FUNCTION public.billing_pilot_generated_output_terminal_receipt_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE receipt_row creative_generation_receipts%ROWTYPE;
  job_row creative_jobs%ROWTYPE;
  source_row creative_generation_receipts%ROWTYPE;
  dispatch_row creative_generation_receipts%ROWTYPE;
  provider_row creative_generation_receipts%ROWTYPE;
  rejection_row creative_generation_receipts%ROWTYPE;
  output_row creative_generation_receipts%ROWTYPE;
  put_intent_row creative_generation_receipts%ROWTYPE;
  delete_row creative_generation_receipts%ROWTYPE;
  source_item record;
  source_count integer;
  unique_source_count integer;
  previous_source_sequence bigint := 0;
  confirmed_count integer;
  deleted_count integer;
  expected_bytes bigint;
  expected_kind text;
  expected_outcome text;
BEGIN
  IF NEW.kind='hold' THEN
    IF NEW.terminal_receipt_id IS NOT NULL OR NEW.terminal_receipt_hash IS NOT NULL THEN
      RAISE EXCEPTION 'generated-output hold cannot reference terminal evidence' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO receipt_row FROM creative_generation_receipts
   WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id AND id=NEW.terminal_receipt_id;
  SELECT * INTO job_row FROM creative_jobs WHERE workspace_id=NEW.workspace_id AND id=NEW.job_id FOR UPDATE;
  expected_kind := CASE NEW.kind
    WHEN 'capture' THEN 'captured_output'
    WHEN 'release_used' THEN 'deleted_output'
    ELSE NULL
  END;
  expected_outcome := CASE NEW.kind
    WHEN 'capture' THEN 'captured' WHEN 'release_used' THEN 'storage_deleted' ELSE 'released' END;
  IF receipt_row.id IS NULL OR receipt_row.receipt_type IS DISTINCT FROM 'terminal_proof' OR
     receipt_row.receipt_hash IS DISTINCT FROM NEW.terminal_receipt_hash OR
     receipt_row.claim_fence<1 OR receipt_row.claim_fence>NEW.job_fence OR
     job_row.id IS NULL OR job_row.claim_fence IS DISTINCT FROM NEW.job_fence OR
     job_row.lease_token IS NULL OR NEW.job_claim_token IS DISTINCT FROM job_row.lease_token OR job_row.lease_until IS NULL OR
     (job_row.lease_until>clock_timestamp()) IS NOT TRUE OR
     receipt_row.payload->>'billingOperationId' IS DISTINCT FROM job_row.reservation_id OR
     receipt_row.payload->>'workspaceId' IS DISTINCT FROM NEW.workspace_id::text OR
     receipt_row.payload->>'jobId' IS DISTINCT FROM NEW.job_id::text OR
     receipt_row.payload->>'actorId' IS DISTINCT FROM NEW.actor_id::text OR
     receipt_row.payload->>'inputHash' IS DISTINCT FROM NEW.input_hash OR
     receipt_row.payload->>'operation' IS DISTINCT FROM NEW.operation OR
     receipt_row.payload->>'outputReservationId' IS DISTINCT FROM NEW.reservation_id::text OR
     receipt_row.payload->>'outcome' IS DISTINCT FROM expected_outcome OR
     (expected_kind IS NOT NULL AND receipt_row.payload->>'kind' IS DISTINCT FROM expected_kind) OR
     (NEW.kind='release_held' AND (receipt_row.payload->>'kind' IS NULL OR
       receipt_row.payload->>'kind' NOT IN ('never_dispatched','terminal_no_output'))) OR
     jsonb_typeof(receipt_row.payload->'sourceReceiptIds') IS DISTINCT FROM 'array' OR
     jsonb_typeof(receipt_row.payload->'sourceReceiptHashes') IS DISTINCT FROM 'array' OR
     jsonb_typeof(receipt_row.payload->'deletionReceiptIds') IS DISTINCT FROM 'array' OR
     jsonb_array_length(receipt_row.payload->'sourceReceiptIds') IS DISTINCT FROM jsonb_array_length(receipt_row.payload->'sourceReceiptHashes') THEN
    RAISE EXCEPTION 'generated-output terminal effect lacks its verified aggregate receipt' USING ERRCODE='23514';
  END IF;
  SELECT count(*) INTO source_count FROM creative_generation_receipts
   WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id AND receipt_type<>'terminal_proof';
  SELECT count(DISTINCT value) INTO unique_source_count
    FROM jsonb_array_elements_text(receipt_row.payload->'sourceReceiptIds');
  IF source_count<>jsonb_array_length(receipt_row.payload->'sourceReceiptIds') OR
     unique_source_count<>source_count THEN
    RAISE EXCEPTION 'generated-output terminal aggregate omits or duplicates source receipts' USING ERRCODE='23514';
  END IF;
  FOR source_item IN
    SELECT value,ordinality FROM jsonb_array_elements_text(receipt_row.payload->'sourceReceiptIds') WITH ORDINALITY
  LOOP
    SELECT * INTO source_row FROM creative_generation_receipts
     WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id AND id=(source_item.value)::uuid;
    IF source_row.id IS NULL OR source_row.receipt_type='terminal_proof' OR
       source_row.receipt_sequence<=previous_source_sequence OR
       source_row.claim_fence>receipt_row.claim_fence OR
       source_row.receipt_hash IS DISTINCT FROM receipt_row.payload->'sourceReceiptHashes'->>((source_item.ordinality-1)::integer) THEN
      RAISE EXCEPTION 'generated-output terminal aggregate source hash or scope changed' USING ERRCODE='23514';
    END IF;
    previous_source_sequence:=source_row.receipt_sequence;
  END LOOP;

  IF receipt_row.payload->>'kind'='never_dispatched' THEN
    SELECT * INTO source_row FROM creative_generation_receipts
     WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id
       AND id=(receipt_row.payload->>'dispatchExclusionReceiptId')::uuid;
    IF source_row.id IS NULL OR source_row.receipt_type<>'never_dispatched' OR
       NEW.provider_request_id IS NOT NULL OR
       receipt_row.payload->'dispatchReceiptId' IS DISTINCT FROM 'null'::jsonb OR
       receipt_row.payload->'providerReceiptId' IS DISTINCT FROM 'null'::jsonb OR
       receipt_row.payload->'outputReceiptId' IS DISTINCT FROM 'null'::jsonb OR
       NEW.no_output_effect_id IS DISTINCT FROM source_row.id OR EXISTS(
         SELECT 1 FROM creative_generation_receipts r
         WHERE r.workspace_id=NEW.workspace_id AND r.job_id=NEW.job_id
           AND r.receipt_type IN ('dispatch_intent','provider_observation','output_rejected','output_put_intent',
             'output_put_confirmed','output_put_failed','output_put_unknown')
       ) THEN
      RAISE EXCEPTION 'never-dispatched aggregate has provider/output identity' USING ERRCODE='23514';
    END IF;
  ELSE
    SELECT * INTO dispatch_row FROM creative_generation_receipts
     WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id
       AND id=(receipt_row.payload->>'dispatchReceiptId')::uuid;
    IF dispatch_row.id IS NULL OR dispatch_row.receipt_type<>'dispatch_intent' OR
       dispatch_row.payload->>'actorId' IS DISTINCT FROM NEW.actor_id::text OR
       dispatch_row.payload->>'inputHash' IS DISTINCT FROM NEW.input_hash OR
       dispatch_row.payload->>'operation' IS DISTINCT FROM NEW.operation OR
       dispatch_row.provider_client_ref IS DISTINCT FROM job_row.provider_client_ref THEN
      RAISE EXCEPTION 'generated-output aggregate is missing its bound dispatch intent' USING ERRCODE='23514';
    END IF;
    SELECT * INTO provider_row FROM creative_generation_receipts
     WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id
       AND id=(receipt_row.payload->>'providerReceiptId')::uuid;
    IF provider_row.id IS NULL OR provider_row.receipt_type<>'provider_observation' OR
       provider_row.provider_key IS DISTINCT FROM dispatch_row.provider_key OR
       provider_row.provider_client_ref IS DISTINCT FROM dispatch_row.provider_client_ref OR
       provider_row.provider_external_id IS NULL OR
       provider_row.provider_external_id IS DISTINCT FROM job_row.provider_external_id OR
       provider_row.payload->>'authenticated' IS DISTINCT FROM 'true' OR
       provider_row.payload->>'actorId' IS DISTINCT FROM NEW.actor_id::text OR
       provider_row.payload->>'inputHash' IS DISTINCT FROM NEW.input_hash OR
       provider_row.payload->>'operation' IS DISTINCT FROM NEW.operation OR
       provider_row.provider_external_id IS DISTINCT FROM NEW.provider_request_id THEN
      RAISE EXCEPTION 'generated-output aggregate is missing its bound provider observation' USING ERRCODE='23514';
    END IF;
    IF receipt_row.payload->>'kind'='terminal_no_output' AND
       (NEW.no_output_effect_id IS DISTINCT FROM NEW.terminal_receipt_id OR
        NEW.provider_request_id IS NULL) THEN
      RAISE EXCEPTION 'terminal no-output effect does not reference its aggregate/provider proof' USING ERRCODE='23514';
    END IF;
    IF receipt_row.payload->>'outputRejectedReceiptId' IS NOT NULL THEN
      SELECT * INTO rejection_row FROM creative_generation_receipts
       WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id
         AND id=(receipt_row.payload->>'outputRejectedReceiptId')::uuid;
      IF rejection_row.id IS NULL OR rejection_row.receipt_type<>'output_rejected' OR
         rejection_row.provider_key IS DISTINCT FROM provider_row.provider_key OR
         rejection_row.provider_client_ref IS DISTINCT FROM provider_row.provider_client_ref OR
         rejection_row.provider_external_id IS DISTINCT FROM provider_row.provider_external_id OR
         rejection_row.payload->>'providerObservationReceiptId' IS DISTINCT FROM provider_row.id::text OR
         rejection_row.payload->>'modelVersion' IS DISTINCT FROM provider_row.payload->>'modelVersion' OR
         rejection_row.payload->>'outputCount' IS DISTINCT FROM provider_row.payload->>'outputCount' OR
         rejection_row.payload->>'reasonCode' NOT IN ('OUTPUT_COUNT_INVALID','OUTPUT_URL_INVALID','OUTPUT_TOO_LARGE',
           'OUTPUT_MIME_UNSUPPORTED','OUTPUT_VERIFICATION_FAILED','OUTPUT_DIMENSIONS_INVALID',
           'OUTPUT_DURATION_INVALID','OUTPUT_STORAGE_REJECTED') OR NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements_text(receipt_row.payload->'sourceReceiptIds') s(id)
            WHERE s.id=rejection_row.id::text) THEN
        RAISE EXCEPTION 'generated-output rejected receipt is not causally bound to provider success' USING ERRCODE='23514';
      END IF;
    END IF;
  END IF;

  SELECT count(*) INTO confirmed_count FROM creative_generation_receipts
   WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id AND receipt_type='output_put_confirmed';
  IF EXISTS(
    SELECT 1 FROM creative_generation_receipts i
    WHERE i.workspace_id=NEW.workspace_id AND i.job_id=NEW.job_id AND i.receipt_type='output_put_intent'
      AND NOT EXISTS(
        SELECT 1 FROM creative_generation_receipts r
        WHERE r.workspace_id=i.workspace_id AND r.job_id=i.job_id AND r.attempt_key=i.attempt_key
          AND r.receipt_type IN ('output_put_confirmed','output_put_failed')
          AND r.payload->>'intentReceiptId'=i.id::text
      )
  ) THEN
    RAISE EXCEPTION 'generated-output aggregate has an unresolved immutable PUT attempt' USING ERRCODE='23514';
  END IF;
  IF EXISTS(
    SELECT 1 FROM creative_generation_receipts u
    WHERE u.workspace_id=NEW.workspace_id AND u.job_id=NEW.job_id AND u.receipt_type='output_put_unknown'
      AND NOT EXISTS(
        SELECT 1 FROM creative_generation_receipts r
        WHERE r.workspace_id=u.workspace_id AND r.job_id=u.job_id AND r.attempt_key=u.attempt_key
          AND r.receipt_type IN ('output_put_confirmed','output_put_failed')
          AND r.payload->'resolvesReceiptIds' ? u.id::text
      )
  ) THEN
    RAISE EXCEPTION 'generated-output aggregate has an unresolved unknown PUT receipt' USING ERRCODE='23514';
  END IF;
  IF EXISTS(
    SELECT 1 FROM creative_generation_receipts i
    WHERE i.workspace_id=NEW.workspace_id AND i.job_id=NEW.job_id AND i.receipt_type='output_delete_intent'
      AND NOT EXISTS(
        SELECT 1 FROM creative_generation_receipts r
        WHERE r.workspace_id=i.workspace_id AND r.job_id=i.job_id AND r.attempt_key=i.attempt_key
          AND r.receipt_type='output_delete_confirmed'
          AND r.payload->>'deleteIntentReceiptId'=i.id::text
          AND r.object_key=i.object_key AND r.object_version=i.object_version
      )
  ) THEN
    RAISE EXCEPTION 'generated-output aggregate has an unresolved exact-version delete' USING ERRCODE='23514';
  END IF;
  SELECT count(*) INTO deleted_count FROM jsonb_array_elements_text(receipt_row.payload->'deletionReceiptIds');
  IF NEW.kind='capture' THEN
    IF confirmed_count<>1 OR deleted_count<>0 OR
       receipt_row.payload->>'outputReceiptId' IS DISTINCT FROM NEW.output_effect_id::text OR
       provider_row.payload->>'status' IS DISTINCT FROM 'succeeded' THEN
      RAISE EXCEPTION 'capture requires exactly one live successful generated object' USING ERRCODE='23514';
    END IF;
    SELECT * INTO output_row FROM creative_generation_receipts
     WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id AND id=NEW.output_effect_id;
    IF output_row.id IS NULL OR output_row.receipt_type<>'output_put_confirmed' OR
       output_row.object_key IS DISTINCT FROM NEW.object_key OR
       output_row.object_version IS DISTINCT FROM NEW.object_version OR
       output_row.payload->>'checksumSha256' IS DISTINCT FROM NEW.checksum_sha256 OR
       output_row.payload->>'assetId' IS DISTINCT FROM receipt_row.payload->'object'->>'assetId' OR
       output_row.payload->>'byteSize' IS DISTINCT FROM NEW.actual_bytes::text OR
       output_row.payload->>'writeAttemptKey' IS DISTINCT FROM output_row.attempt_key THEN
      RAISE EXCEPTION 'capture object differs from its immutable confirmed PUT receipt' USING ERRCODE='23514';
    END IF;
    SELECT * INTO put_intent_row FROM creative_generation_receipts
     WHERE workspace_id=output_row.workspace_id AND job_id=output_row.job_id
       AND id=(output_row.payload->>'intentReceiptId')::uuid;
    IF put_intent_row.id IS NULL OR put_intent_row.receipt_type<>'output_put_intent' OR
       put_intent_row.attempt_key IS DISTINCT FROM output_row.attempt_key OR
       put_intent_row.object_key IS DISTINCT FROM output_row.object_key OR
       put_intent_row.payload->>'actorId' IS DISTINCT FROM NEW.actor_id::text OR
       put_intent_row.payload->>'inputHash' IS DISTINCT FROM NEW.input_hash OR
       put_intent_row.payload->>'operation' IS DISTINCT FROM NEW.operation OR
       NEW.object_key IS DISTINCT FROM receipt_row.payload->'object'->>'objectKey' OR
       NEW.object_version IS DISTINCT FROM receipt_row.payload->'object'->>'objectVersion' OR
       NEW.checksum_sha256 IS DISTINCT FROM receipt_row.payload->'object'->>'checksumSha256' OR
       NEW.actual_bytes IS DISTINCT FROM (receipt_row.payload->'object'->>'byteSize')::bigint THEN
      RAISE EXCEPTION 'capture output PUT intent does not bind to the original job/object' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.kind='release_used' THEN
    IF confirmed_count<>1 OR deleted_count<>1 OR
       receipt_row.payload->>'outputReceiptId' IS DISTINCT FROM NEW.output_effect_id::text OR
       provider_row.payload->>'status' IS DISTINCT FROM 'succeeded' THEN
      RAISE EXCEPTION 'used-byte release requires the original captured output and exact delete' USING ERRCODE='23514';
    END IF;
    SELECT * INTO output_row FROM creative_generation_receipts
     WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id AND id=NEW.output_effect_id;
    SELECT * INTO delete_row FROM creative_generation_receipts
     WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id
       AND id=(receipt_row.payload->'deletionReceiptIds'->>0)::uuid;
    IF job_row.settlement_state IS DISTINCT FROM 'captured' OR
       output_row.id IS NULL OR output_row.receipt_type<>'output_put_confirmed' OR
       delete_row.id IS NULL OR delete_row.receipt_type<>'output_delete_confirmed' OR
       delete_row.attempt_key IS DISTINCT FROM output_row.attempt_key OR
       delete_row.object_key IS DISTINCT FROM output_row.object_key OR
       delete_row.object_version IS DISTINCT FROM output_row.object_version OR
       delete_row.provider_request_id IS NULL OR
       output_row.object_key IS DISTINCT FROM NEW.object_key OR
       output_row.object_version IS DISTINCT FROM NEW.object_version OR
       output_row.payload->>'checksumSha256' IS DISTINCT FROM NEW.checksum_sha256 OR
       output_row.payload->>'byteSize' IS DISTINCT FROM NEW.actual_bytes::text OR
       delete_row.id IS DISTINCT FROM NEW.deletion_effect_id THEN
      RAISE EXCEPTION 'used-byte release does not prove exact immutable-version deletion' USING ERRCODE='23514';
    END IF;
  ELSE
    IF confirmed_count<>deleted_count THEN
      RAISE EXCEPTION 'held-byte release requires deletion of every successful generated object' USING ERRCODE='23514';
    END IF;
    IF deleted_count>0 AND NEW.deletion_effect_id IS NULL THEN
      RAISE EXCEPTION 'held-byte release lacks its output deletion receipt projection' USING ERRCODE='23514';
    END IF;
    IF EXISTS (
      SELECT 1 FROM creative_generation_receipts o
      WHERE o.workspace_id=NEW.workspace_id AND o.job_id=NEW.job_id
        AND o.receipt_type='output_put_confirmed'
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(receipt_row.payload->'deletionReceiptIds') d(id)
          JOIN creative_generation_receipts r ON r.workspace_id=NEW.workspace_id
            AND r.job_id=NEW.job_id AND r.id=d.id::uuid
          WHERE r.receipt_type='output_delete_confirmed'
            AND r.attempt_key=o.attempt_key AND r.object_key=o.object_key
            AND r.object_version=o.object_version
        )
    ) THEN
      RAISE EXCEPTION 'held-byte release omits a successful immutable output version' USING ERRCODE='23514';
    END IF;
    FOR source_item IN
      SELECT value,ordinality FROM jsonb_array_elements_text(receipt_row.payload->'deletionReceiptIds') WITH ORDINALITY
    LOOP
      SELECT * INTO delete_row FROM creative_generation_receipts
       WHERE workspace_id=NEW.workspace_id AND job_id=NEW.job_id AND id=(source_item.value)::uuid;
      IF delete_row.id IS NULL OR delete_row.receipt_type<>'output_delete_confirmed' OR
         delete_row.provider_request_id IS NULL OR NOT EXISTS (
           SELECT 1 FROM creative_generation_receipts o
           WHERE o.workspace_id=delete_row.workspace_id AND o.job_id=delete_row.job_id
             AND o.receipt_type='output_put_confirmed' AND o.attempt_key=delete_row.attempt_key
             AND o.object_key=delete_row.object_key AND o.object_version=delete_row.object_version
         ) THEN
        RAISE EXCEPTION 'held-byte release deletion receipt has no exact successful PUT lineage' USING ERRCODE='23514';
      END IF;
    END LOOP;
    IF receipt_row.payload->>'kind'='terminal_no_output' AND (
      provider_row.payload->>'status' IN ('failed','canceled') OR
      (provider_row.payload->>'status'='succeeded' AND (
        (COALESCE((provider_row.payload->>'outputCount')::integer,0)=0 AND confirmed_count=0) OR
        rejection_row.id IS NOT NULL OR
        (confirmed_count>0 AND confirmed_count=deleted_count)))
    ) IS NOT TRUE THEN
      RAISE EXCEPTION 'terminal no-output release lacks authenticated terminal provider outcome' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER billing_pilot_generated_output_terminal_receipt_guard
  BEFORE INSERT ON billing_pilot_generated_output_effects
  FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_generated_output_terminal_receipt_guard();
--> statement-breakpoint
ALTER TABLE billing_pilot_generated_output_allocations
  DROP CONSTRAINT billing_pilot_generated_output_allocations_hold_only_check,
  ADD CONSTRAINT billing_pilot_generated_output_allocations_terminal_state_check CHECK (
    (state='held' AND actual_bytes IS NULL) OR
    (state='used' AND actual_bytes BETWEEN 1 AND requested_bytes) OR
    (state='released' AND (actual_bytes IS NULL OR actual_bytes BETWEEN 1 AND requested_bytes))
  );
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.billing_pilot_generated_output_guard_allocation()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE effect_row billing_pilot_generated_output_effects%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' OR
     (to_jsonb(NEW)-ARRAY['state','actual_bytes','current_effect_id','version']) IS DISTINCT FROM
     (to_jsonb(OLD)-ARRAY['state','actual_bytes','current_effect_id','version']) OR
     NEW.version<>OLD.version+1 OR NEW.current_effect_id IS NULL THEN
    RAISE EXCEPTION 'generated-output allocation identity is immutable' USING ERRCODE='55000';
  END IF;
  SELECT * INTO effect_row FROM billing_pilot_generated_output_effects
   WHERE id=NEW.current_effect_id AND allocation_id=NEW.id;
  IF NOT FOUND OR effect_row.previous_version<>OLD.version OR
     effect_row.previous_effect_id IS DISTINCT FROM OLD.current_effect_id OR
     (OLD.current_effect_id IS NULL AND
       (effect_row.kind<>'hold' OR effect_row.before_state IS NOT NULL OR OLD.version<>0 OR
        OLD.state<>'held' OR NEW.state<>'held')) OR
     (OLD.current_effect_id IS NOT NULL AND
       (effect_row.before_state IS DISTINCT FROM OLD.state OR effect_row.after_state IS DISTINCT FROM NEW.state)) OR
     (OLD.state='held' AND NEW.state='used' AND
       (effect_row.kind<>'capture' OR effect_row.actual_bytes IS DISTINCT FROM NEW.actual_bytes)) OR
     (OLD.state='held' AND NEW.state='released' AND
       (effect_row.kind<>'release_held' OR NEW.actual_bytes IS NOT NULL)) OR
     (OLD.state='used' AND NEW.state='released' AND
       (effect_row.kind<>'release_used' OR effect_row.actual_bytes IS DISTINCT FROM OLD.actual_bytes OR NEW.actual_bytes IS DISTINCT FROM OLD.actual_bytes)) OR
     (OLD.state<>'held' AND NOT (OLD.state='used' AND NEW.state='released')) THEN
    RAISE EXCEPTION 'generated-output allocation transition lacks its exact terminal effect' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.billing_pilot_generated_output_job_projection_complete()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE job_row creative_jobs%ROWTYPE;
  allocation_row billing_pilot_generated_output_allocations%ROWTYPE;
  expected_quota_state text;
BEGIN
  SELECT * INTO job_row FROM creative_jobs WHERE workspace_id=NEW.workspace_id AND id=NEW.id;
  SELECT * INTO allocation_row FROM billing_pilot_generated_output_allocations
   WHERE workspace_id=NEW.workspace_id AND job_id=NEW.id;
  IF allocation_row.id IS NULL THEN
    IF job_row.output_quota_state IS DISTINCT FROM 'none' OR
       job_row.output_quota_reservation_id IS NOT NULL OR
       job_row.output_quota_key IS NOT NULL OR job_row.output_quota_bytes IS NOT NULL THEN
      RAISE EXCEPTION 'Creative job has generated-output quota binding without Pilot allocation' USING ERRCODE='23514';
    END IF;
    RETURN NULL;
  END IF;
  expected_quota_state := CASE allocation_row.state
    WHEN 'held' THEN 'reserved'
    WHEN 'used' THEN 'committed'
    WHEN 'released' THEN 'released'
    ELSE NULL
  END;
  IF job_row.actor_id IS DISTINCT FROM allocation_row.actor_id OR
     job_row.input_hash IS DISTINCT FROM allocation_row.input_hash OR
     job_row.operation IS DISTINCT FROM allocation_row.operation OR
     job_row.output_quota_state IS DISTINCT FROM expected_quota_state OR
     job_row.output_quota_reservation_id IS DISTINCT FROM allocation_row.reservation_id::text OR
     job_row.output_quota_key IS DISTINCT FROM 'creative:pilot-output:'||job_row.id::text OR
     job_row.output_quota_bytes IS DISTINCT FROM allocation_row.requested_bytes THEN
    RAISE EXCEPTION 'Creative job projection does not match its held generated-output allocation' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.billing_pilot_generated_output_projection_complete()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allocation_row billing_pilot_generated_output_allocations%ROWTYPE;
  line_row billing_pilot_reservation_lines%ROWTYPE;
  reservation_row billing_pilot_reservations%ROWTYPE;
  job_row creative_jobs%ROWTYPE;
  effect_row billing_pilot_generated_output_effects%ROWTYPE;
  used_total bigint; held_total bigint; committed_bytes bigint; held_bytes bigint;
  expected_job_state text;
BEGIN
  SELECT * INTO allocation_row FROM billing_pilot_generated_output_allocations WHERE id=NEW.id;
  SELECT * INTO reservation_row FROM billing_pilot_reservations
   WHERE id=allocation_row.reservation_id AND workspace_id=allocation_row.workspace_id AND grant_id=allocation_row.grant_id;
  SELECT * INTO job_row FROM creative_jobs WHERE workspace_id=allocation_row.workspace_id AND id=allocation_row.job_id;
  SELECT * INTO line_row FROM billing_pilot_reservation_lines
   WHERE reservation_id=allocation_row.reservation_id AND workspace_id=allocation_row.workspace_id AND meter='storage.bytes';
  SELECT * INTO effect_row FROM billing_pilot_generated_output_effects
   WHERE id=allocation_row.current_effect_id AND allocation_id=allocation_row.id;
  expected_job_state := CASE allocation_row.state
    WHEN 'held' THEN 'reserved' WHEN 'used' THEN 'committed' WHEN 'released' THEN 'released' ELSE NULL END;
  IF reservation_row.id IS NULL OR reservation_row.producer IS DISTINCT FROM 'creative' OR
     reservation_row.job_or_resource_id IS DISTINCT FROM allocation_row.job_id::text OR
     reservation_row.idempotency_key IS DISTINCT FROM 'creative:pilot-output:'||allocation_row.job_id::text OR
     reservation_row.intent_hash IS DISTINCT FROM allocation_row.binding_hash OR
     reservation_row.intent_json->>'actorId' IS DISTINCT FROM allocation_row.actor_id::text OR
     reservation_row.intent_json->>'inputHash' IS DISTINCT FROM allocation_row.input_hash OR
     reservation_row.intent_json->>'operation' IS DISTINCT FROM allocation_row.operation OR
     reservation_row.intent_json->>'outputCount' IS DISTINCT FROM '1' OR
     reservation_row.intent_json->>'requestedBytes' IS DISTINCT FROM allocation_row.requested_bytes::text OR
     job_row.id IS NULL OR job_row.actor_id<>allocation_row.actor_id OR
     job_row.input_hash<>allocation_row.input_hash OR job_row.operation<>allocation_row.operation OR
     job_row.output_quota_reservation_id IS DISTINCT FROM allocation_row.reservation_id::text OR
     job_row.output_quota_key IS DISTINCT FROM 'creative:pilot-output:'||allocation_row.job_id::text OR
     job_row.output_quota_bytes IS DISTINCT FROM allocation_row.requested_bytes OR
     job_row.output_quota_state IS DISTINCT FROM expected_job_state OR
     effect_row.id IS NULL OR effect_row.after_state<>allocation_row.state OR
     effect_row.requested_bytes<>allocation_row.requested_bytes OR effect_row.binding_hash<>allocation_row.binding_hash OR
     line_row.reservation_id IS NULL OR line_row.requested<>allocation_row.requested_bytes OR
     line_row.approved_growth<>0 OR
     ((allocation_row.state='held' AND line_row.resource_id IS NOT NULL) OR
      (allocation_row.state<>'held' AND line_row.resource_id IS DISTINCT FROM allocation_row.job_id::text)) OR
     (allocation_row.state='held' AND (line_row.held<>allocation_row.requested_bytes OR line_row.committed<>0 OR line_row.released<>0)) OR
     (allocation_row.state='used' AND (line_row.held<>0 OR line_row.committed<>allocation_row.actual_bytes OR line_row.released<>allocation_row.requested_bytes-allocation_row.actual_bytes)) OR
     (allocation_row.state='released' AND (line_row.held<>0 OR line_row.committed<>0 OR line_row.released<>allocation_row.requested_bytes)) THEN
    RAISE EXCEPTION 'generated-output allocation does not conserve its reservation line' USING ERRCODE='23514';
  END IF;
  SELECT coalesce(sum(g.quantity) FILTER(WHERE g.state='used'),0),
         coalesce(sum(g.quantity) FILTER(WHERE g.state='held'),0)
    INTO used_total,held_total
    FROM billing_pilot_resource_allocations a
    JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation
   WHERE a.workspace_id=allocation_row.workspace_id AND a.grant_id=allocation_row.grant_id AND a.meter='storage.bytes';
  SELECT coalesce(sum(actual_bytes) FILTER(WHERE state='used'),0),
         coalesce(sum(requested_bytes) FILTER(WHERE state='held'),0)
    INTO committed_bytes,held_bytes FROM billing_pilot_generated_output_allocations
   WHERE workspace_id=allocation_row.workspace_id AND grant_id=allocation_row.grant_id;
  used_total:=used_total+committed_bytes; held_total:=held_total+held_bytes;
  IF NOT EXISTS(SELECT 1 FROM billing_pilot_usage
    WHERE workspace_id=allocation_row.workspace_id AND grant_id=allocation_row.grant_id
      AND meter='storage.bytes' AND totals_state='verified' AND used=used_total AND held=held_total) THEN
    RAISE EXCEPTION 'generated-output capacity differs from shared Pilot storage.bytes usage' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.creative_generated_output_visibility_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target_workspace uuid;
  target_job uuid;
  media_row creative_media%ROWTYPE;
  job_row creative_jobs%ROWTYPE;
  allocation_row billing_pilot_generated_output_allocations%ROWTYPE;
  credit_row billing_operations%ROWTYPE;
  quote_row creative_quotes%ROWTYPE;
  object_row jsonb;
BEGIN
  IF TG_TABLE_NAME='creative_media' THEN
    target_workspace := NEW.workspace_id;
    target_job := NEW.source_job_id;
  ELSIF TG_TABLE_NAME='creative_jobs' THEN
    target_workspace := NEW.workspace_id;
    target_job := NEW.id;
  ELSE
    target_workspace := NEW.workspace_id;
    target_job := NEW.job_id;
  END IF;
  IF target_job IS NULL THEN RETURN NULL; END IF;
  FOR media_row IN SELECT * FROM creative_media
    WHERE workspace_id=target_workspace AND source_job_id=target_job
      AND quota_ledger_family='generated'
  LOOP
    SELECT * INTO job_row FROM creative_jobs
      WHERE workspace_id=target_workspace AND id=target_job;
    SELECT * INTO allocation_row FROM billing_pilot_generated_output_allocations
      WHERE workspace_id=target_workspace AND job_id=target_job;
    SELECT * INTO credit_row FROM billing_operations WHERE id::text=job_row.reservation_id;
    SELECT * INTO quote_row FROM creative_quotes WHERE id=job_row.quote_id;
    IF job_row.id IS NULL OR allocation_row.id IS NULL OR credit_row.id IS NULL OR
       media_row.context IS DISTINCT FROM 'generated_output' OR
       media_row.created_by IS DISTINCT FROM job_row.actor_id OR
       media_row.reservation_id IS DISTINCT FROM allocation_row.reservation_id::text OR
       job_row.output_quota_reservation_id IS DISTINCT FROM allocation_row.reservation_id::text OR
       allocation_row.actor_id IS DISTINCT FROM job_row.actor_id OR
       allocation_row.input_hash IS DISTINCT FROM job_row.input_hash OR
       allocation_row.operation IS DISTINCT FROM job_row.operation OR
       credit_row.workspace_id IS DISTINCT FROM target_workspace::text OR
       credit_row.actor_id IS DISTINCT FROM job_row.actor_id::text OR
       credit_row.state IS DISTINCT FROM 'captured' OR
       job_row.settlement_state IS DISTINCT FROM 'captured' OR
       job_row.execution_state IS DISTINCT FROM 'output_verified' OR
       credit_row.action IS DISTINCT FROM (CASE WHEN job_row.operation='video' THEN 'creative.video' ELSE 'creative.static' END) OR
       quote_row.id IS NULL OR quote_row.workspace_id IS DISTINCT FROM target_workspace OR
       quote_row.actor_id IS DISTINCT FROM job_row.actor_id OR
       quote_row.operation IS DISTINCT FROM job_row.operation OR
       quote_row.input_hash IS DISTINCT FROM job_row.input_hash OR
       quote_row.consumed_by_job_id IS DISTINCT FROM job_row.id OR
       quote_row.billing_quote_id IS DISTINCT FROM credit_row.quote_id::text OR
       quote_row.approved_at IS NULL THEN
      RAISE EXCEPTION 'Generated output visibility lacks original settled credit and job bindings' USING ERRCODE='23514';
    END IF;
    IF jsonb_typeof(job_row.result_manifest->'objects') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'Generated output has no immutable one-object manifest' USING ERRCODE='23514';
    END IF;
    IF jsonb_array_length(job_row.result_manifest->'objects')<>1 THEN
      RAISE EXCEPTION 'Generated output has no immutable one-object manifest' USING ERRCODE='23514';
    END IF;
    object_row := job_row.result_manifest->'objects'->0;
    IF object_row->>'assetId' IS DISTINCT FROM media_row.id::text OR
       object_row->>'sourceJobId' IS DISTINCT FROM job_row.id::text OR
       object_row->>'reservationId' IS DISTINCT FROM allocation_row.reservation_id::text OR
       object_row->>'objectKey' IS DISTINCT FROM media_row.object_key OR
       object_row->>'objectVersion' IS DISTINCT FROM media_row.storage_version OR
       object_row->>'checksumSha256' IS DISTINCT FROM media_row.checksum_sha256 OR
       object_row->>'byteSize' IS DISTINCT FROM media_row.byte_size::text OR
       object_row->>'mime' IS DISTINCT FROM media_row.mime OR
       allocation_row.actual_bytes IS DISTINCT FROM media_row.byte_size THEN
      RAISE EXCEPTION 'Generated output differs from its immutable accounted object' USING ERRCODE='23514';
    END IF;
    IF media_row.status='ready' THEN
      IF allocation_row.state IS DISTINCT FROM 'used' OR
         job_row.output_quota_state IS DISTINCT FROM 'committed' OR
         media_row.quota_state IS DISTINCT FROM 'committed' OR
         media_row.upload_state IS DISTINCT FROM 'complete' OR
         NOT EXISTS (SELECT 1 FROM billing_pilot_generated_output_effects e
           JOIN creative_generation_receipts r
             ON r.workspace_id=e.workspace_id AND r.job_id=e.job_id AND r.id=e.output_effect_id
           WHERE e.id=allocation_row.current_effect_id AND e.allocation_id=allocation_row.id
             AND e.kind='capture' AND e.object_key=media_row.object_key
             AND e.object_version=media_row.storage_version AND e.checksum_sha256=media_row.checksum_sha256
             AND e.actual_bytes=media_row.byte_size AND e.terminal_receipt_id IS NOT NULL
             AND r.receipt_type='output_put_confirmed' AND r.payload->>'assetId'=media_row.id::text
             AND r.object_key=media_row.object_key AND r.object_version=media_row.storage_version
             AND r.payload->>'checksumSha256'=media_row.checksum_sha256
             AND r.payload->>'byteSize'=media_row.byte_size::text) THEN
        RAISE EXCEPTION 'Ready generated output requires committed byte capacity' USING ERRCODE='23514';
      END IF;
    ELSIF media_row.status='archived' THEN
      IF allocation_row.state IS DISTINCT FROM 'released' OR
         job_row.output_quota_state IS DISTINCT FROM 'released' OR
         media_row.quota_state IS DISTINCT FROM 'deleted' OR
         NOT EXISTS (SELECT 1 FROM billing_pilot_generated_output_effects e
           WHERE e.id=allocation_row.current_effect_id AND e.allocation_id=allocation_row.id
             AND e.kind='release_used' AND e.object_key=media_row.object_key
             AND e.object_version=media_row.storage_version AND e.checksum_sha256=media_row.checksum_sha256
             AND e.actual_bytes=media_row.byte_size AND e.terminal_receipt_id IS NOT NULL) THEN
        RAISE EXCEPTION 'Archived generated output requires its exact version deletion effect' USING ERRCODE='23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'Generated output has an unsupported visibility projection' USING ERRCODE='23514';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER creative_generated_output_media_visibility
  AFTER INSERT OR UPDATE ON creative_media DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.creative_generated_output_visibility_guard();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER creative_generated_output_job_visibility
  AFTER UPDATE ON creative_jobs DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.creative_generated_output_visibility_guard();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER creative_generated_output_allocation_visibility
  AFTER INSERT OR UPDATE ON billing_pilot_generated_output_allocations DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.creative_generated_output_visibility_guard();
