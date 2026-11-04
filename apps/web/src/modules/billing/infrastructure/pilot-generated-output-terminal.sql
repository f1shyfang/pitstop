-- Additive terminal settlement for the generated-output extension.
-- This fixture is not the canonical migration. Root integrates the reviewed SQL
-- into the newly allocated migration after the immutable 0019 hold migration.

ALTER TABLE billing_pilot_generated_output_effects
  ADD COLUMN terminal_receipt_id uuid,
  ADD COLUMN terminal_receipt_hash varchar(64),
  ADD COLUMN job_claim_token uuid;

ALTER TABLE billing_pilot_generated_output_effects
  DROP CONSTRAINT billing_pilot_generated_output_effects_hold_only_check,
  DROP CONSTRAINT billing_pilot_generated_output_effects_transition_check,
  DROP CONSTRAINT billing_pilot_generated_output_effects_job_fence_check,
  DROP CONSTRAINT billing_pilot_generated_output_effects_binding_check;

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

ALTER TABLE billing_pilot_generated_output_effects
  DROP CONSTRAINT billing_pilot_generated_output_effects_kind_uq;
ALTER TABLE billing_pilot_generated_output_effects
  ADD CONSTRAINT billing_pilot_generated_output_effects_kind_uq
  UNIQUE(allocation_id,kind);

ALTER TABLE billing_pilot_generated_output_effects
  ADD CONSTRAINT billing_pilot_generated_output_terminal_receipt_fk
  FOREIGN KEY(workspace_id,job_id,terminal_receipt_id)
  REFERENCES creative_generation_receipts(workspace_id,job_id,id) ON DELETE RESTRICT;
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
CREATE TRIGGER billing_pilot_generated_output_terminal_receipt_guard
  BEFORE INSERT ON billing_pilot_generated_output_effects
  FOR EACH ROW EXECUTE FUNCTION public.billing_pilot_generated_output_terminal_receipt_guard();

ALTER TABLE billing_pilot_generated_output_allocations
  DROP CONSTRAINT billing_pilot_generated_output_allocations_hold_only_check,
  ADD CONSTRAINT billing_pilot_generated_output_allocations_terminal_state_check CHECK (
    (state='held' AND actual_bytes IS NULL) OR
    (state='used' AND actual_bytes BETWEEN 1 AND requested_bytes) OR
    (state='released' AND (actual_bytes IS NULL OR actual_bytes BETWEEN 1 AND requested_bytes))
  );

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
