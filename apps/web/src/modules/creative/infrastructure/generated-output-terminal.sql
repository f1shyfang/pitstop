-- Creative-owned additive schema for durable generated-output settlement proof.
-- Root mirrors this file into the next canonical Drizzle migration.
ALTER TABLE creative_jobs
  ADD COLUMN claim_fence bigint NOT NULL DEFAULT 0 CHECK (claim_fence >= 0);
ALTER TABLE creative_jobs ADD CONSTRAINT creative_jobs_lease_pair_check
  CHECK ((lease_token IS NULL) = (lease_until IS NULL));
ALTER TABLE creative_media ALTER COLUMN quota_ledger_family TYPE varchar(16);
ALTER TABLE creative_media DROP CONSTRAINT creative_media_quota_ledger_family_check;
ALTER TABLE creative_media ADD CONSTRAINT creative_media_quota_ledger_family_check
  CHECK (quota_ledger_family IS NULL OR quota_ledger_family IN ('legacy','pilot','generated'));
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
ALTER TABLE creative_media ADD CONSTRAINT creative_media_generated_output_check
  CHECK (context <> 'generated_output' OR
    (source_job_id IS NOT NULL AND reservation_id IS NOT NULL AND
      ((quota_state='committed' AND status='ready') OR (quota_state='deleted' AND status='archived'))));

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
CREATE TRIGGER creative_jobs_claim_fence_guard
  BEFORE UPDATE OF lease_token,claim_fence ON creative_jobs
  FOR EACH ROW EXECUTE FUNCTION public.creative_jobs_claim_fence_guard();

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
CREATE INDEX creative_generation_receipts_job_type_idx
  ON creative_generation_receipts(workspace_id, job_id, receipt_type, created_at);
CREATE UNIQUE INDEX creative_generation_receipts_attempt_event_uq
  ON creative_generation_receipts(workspace_id, job_id, receipt_type, attempt_key)
  WHERE attempt_key IS NOT NULL;
CREATE UNIQUE INDEX creative_generation_receipts_dispatch_exclusion_uq
  ON creative_generation_receipts(workspace_id, job_id, receipt_type)
  WHERE receipt_type IN ('dispatch_intent','never_dispatched');

CREATE FUNCTION public.creative_generation_receipts_reject_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Creative generation receipts are append-only' USING ERRCODE='55000';
END;
$$;
CREATE TRIGGER creative_generation_receipts_immutable
  BEFORE UPDATE OR DELETE ON creative_generation_receipts
  FOR EACH ROW EXECUTE FUNCTION public.creative_generation_receipts_reject_mutation();
CREATE TRIGGER creative_generation_receipts_no_truncate
  BEFORE TRUNCATE ON creative_generation_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION public.creative_generation_receipts_reject_mutation();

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
CREATE TRIGGER creative_generation_receipts_claim_guard
  BEFORE INSERT ON creative_generation_receipts
  FOR EACH ROW EXECUTE FUNCTION public.creative_generation_receipts_claim_guard();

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
CREATE TRIGGER creative_generation_receipts_effect_guard
  BEFORE INSERT ON creative_generation_receipts
  FOR EACH ROW EXECUTE FUNCTION public.creative_generation_receipts_effect_guard();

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
CREATE TRIGGER creative_generation_terminal_proof_guard
  BEFORE INSERT ON creative_generation_receipts
  FOR EACH ROW EXECUTE FUNCTION public.creative_generation_terminal_proof_guard();
