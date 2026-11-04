-- Generated objects become readable only after both original ledgers settle.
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
CREATE CONSTRAINT TRIGGER creative_generated_output_media_visibility
  AFTER INSERT OR UPDATE ON creative_media DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.creative_generated_output_visibility_guard();
CREATE CONSTRAINT TRIGGER creative_generated_output_job_visibility
  AFTER UPDATE ON creative_jobs DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.creative_generated_output_visibility_guard();
CREATE CONSTRAINT TRIGGER creative_generated_output_allocation_visibility
  AFTER INSERT OR UPDATE ON billing_pilot_generated_output_allocations DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.creative_generated_output_visibility_guard();
