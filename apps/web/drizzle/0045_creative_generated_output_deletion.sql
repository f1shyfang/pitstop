-- Explicit captured-output deletion authority. No generation action is refunded.
CREATE TABLE creative_generated_output_deletions (
 id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, media_id uuid NOT NULL,
 source_job_id uuid NOT NULL, source_media_version integer NOT NULL, archived_media_version integer NOT NULL,
 requested_by uuid NOT NULL, idempotency_key text NOT NULL, request_hash varchar(64) NOT NULL,
 capture_receipt_id uuid NOT NULL, audit_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT creative_generated_output_deletions_pkey PRIMARY KEY(id),
 CONSTRAINT creative_output_deletion_workspace_id_uq UNIQUE(workspace_id,id),
 CONSTRAINT creative_output_deletion_media_uq UNIQUE(workspace_id,media_id),
 CONSTRAINT creative_output_deletion_job_uq UNIQUE(workspace_id,source_job_id),
 CONSTRAINT creative_output_deletion_request_uq UNIQUE(workspace_id,idempotency_key),
 CONSTRAINT creative_output_deletion_audit_uq UNIQUE(audit_id),
 CONSTRAINT creative_output_deletion_versions_check CHECK(source_media_version>0 AND source_media_version<2147483646 AND archived_media_version=source_media_version+1),
 CONSTRAINT creative_output_deletion_request_check CHECK(length(btrim(idempotency_key)) BETWEEN 8 AND 200 AND length(idempotency_key)<=200 AND request_hash ~ '^[0-9a-f]{64}$'),
 CONSTRAINT creative_output_deletion_media_fk FOREIGN KEY(workspace_id,media_id) REFERENCES creative_media(workspace_id,id) ON DELETE RESTRICT,
 CONSTRAINT creative_output_deletion_job_fk FOREIGN KEY(workspace_id,source_job_id) REFERENCES creative_jobs(workspace_id,id) ON DELETE RESTRICT,
 CONSTRAINT creative_output_deletion_capture_fk FOREIGN KEY(workspace_id,source_job_id,capture_receipt_id) REFERENCES creative_generation_receipts(workspace_id,job_id,id) ON DELETE RESTRICT,
 CONSTRAINT creative_output_deletion_requester_fk FOREIGN KEY(requested_by) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT creative_output_deletion_audit_fk FOREIGN KEY(audit_id) REFERENCES identity_audit_events(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE FUNCTION public.creative_generated_output_deletion_has_holds(w uuid, mid uuid, mv integer)
RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE refs jsonb; part jsonb; item jsonb; source_id text; source_version text;
BEGIN
 IF EXISTS(SELECT 1 FROM creative_distribution_retentions r WHERE r.workspace_id=w AND r.media_id=mid AND r.media_version=mv AND r.released_at IS NULL)
 OR EXISTS(SELECT 1 FROM publishing_review_retentions r WHERE r.workspace_id=w AND r.media_id=mid AND r.asset_version=mv::text AND r.released_at IS NULL AND r.expires_at>clock_timestamp())
 OR EXISTS(SELECT 1 FROM creative_instagram_copy_retentions r WHERE r.workspace_id=w AND r.media_id=mid AND r.media_version=mv AND r.released_at IS NULL)
 OR EXISTS(SELECT 1 FROM creative_instagram_copy_retentions r JOIN creative_instagram_copy_approvals ap ON ap.workspace_id=r.workspace_id AND ap.id=r.derived_approval_id JOIN creative_instagram_copy_preparations p ON p.workspace_id=ap.workspace_id AND p.id=ap.preparation_id WHERE r.workspace_id=w AND p.source_media_id=mid AND p.source_media_version=mv AND r.released_at IS NULL)
 OR EXISTS(SELECT 1 FROM creative_instagram_copy_preparations p WHERE p.workspace_id=w AND p.source_media_id=mid AND p.source_media_version=mv AND (p.state IN('encoding','uploading','unknown') OR (p.state='ready' AND EXISTS(SELECT 1 FROM creative_media dm WHERE dm.workspace_id=w AND dm.id=p.output_media_id AND dm.status='ready'))))
 OR EXISTS(SELECT 1 FROM brand_media_links b WHERE b.workspace_id=w AND b.asset_id=mid AND b.asset_version=mv::text)
 OR EXISTS(SELECT 1 FROM creative_set_members sm JOIN creative_sets s ON s.workspace_id=sm.workspace_id AND s.id=sm.set_id WHERE sm.workspace_id=w AND sm.media_id=mid AND sm.media_version=mv AND s.archived_at IS NULL)
 OR EXISTS(SELECT 1 FROM creative_personas p WHERE p.workspace_id=w AND p.base_media_id=mid AND p.base_media_version=mv AND p.archived_at IS NULL)
 THEN RETURN true; END IF;
 -- Accepted effects retain their persisted exact sources. Quotes revalidate at approval.
 FOR refs IN SELECT j.input_snapshot->'references' FROM creative_jobs j WHERE j.workspace_id=w
  AND (j.execution_state NOT IN('failed_definitive','cancelled_confirmed','output_verified') OR
       (j.execution_state='output_verified' AND j.settlement_state NOT IN('captured','released')))
 LOOP
  IF refs IS NULL THEN CONTINUE; END IF;
  IF jsonb_typeof(refs) IS DISTINCT FROM 'object' OR
    (refs ? 'media' AND jsonb_typeof(refs->'media') IS DISTINCT FROM 'array') OR
    (refs ? 'sets' AND jsonb_typeof(refs->'sets') IS DISTINCT FROM 'array') OR
    (refs ? 'brand' AND (jsonb_typeof(refs->'brand') IS DISTINCT FROM 'object' OR jsonb_typeof(refs#>'{brand,media,assets}') IS DISTINCT FROM 'array')) THEN RETURN true; END IF;
  FOR part IN SELECT value FROM jsonb_array_elements(COALESCE(refs->'sets','[]'::jsonb)) LOOP
   IF jsonb_typeof(part) IS DISTINCT FROM 'object' OR jsonb_typeof(part->'members') IS DISTINCT FROM 'array' THEN RETURN true; END IF;
  END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(COALESCE(refs->'media','[]'::jsonb))
    UNION ALL SELECT member.value FROM jsonb_array_elements(COALESCE(refs->'sets','[]'::jsonb)) s CROSS JOIN LATERAL jsonb_array_elements(s.value->'members') member
    UNION ALL SELECT value FROM jsonb_array_elements(COALESCE(refs#>'{brand,media,assets}','[]'::jsonb))
  LOOP
   source_id:=COALESCE(item->>'id',item->>'assetId'); source_version:=item->>'version';
   IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR source_id IS NULL OR source_id !~* '^[a-f0-9]{8}-([a-f0-9]{4}-){3}[a-f0-9]{12}$' OR source_version IS NULL OR source_version !~ '^[1-9][0-9]*$' THEN RETURN true; END IF;
   IF source_id=mid::text AND source_version=mv::text THEN RETURN true; END IF;
  END LOOP;
 END LOOP;
 RETURN false;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.creative_generated_output_deletion_is_bound(w uuid, jid uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(
  SELECT 1 FROM creative_generated_output_deletions d
  JOIN creative_media m ON m.workspace_id=d.workspace_id AND m.id=d.media_id AND m.source_job_id=d.source_job_id
  JOIN creative_jobs j ON j.workspace_id=d.workspace_id AND j.id=d.source_job_id
  JOIN creative_quotes q ON q.workspace_id=j.workspace_id AND q.id=j.quote_id
  JOIN billing_pilot_generated_output_allocations a ON a.workspace_id=j.workspace_id AND a.job_id=j.id
  JOIN billing_pilot_generated_output_effects ce ON ce.allocation_id=a.id AND ce.kind='capture' AND ce.terminal_receipt_id=d.capture_receipt_id
  JOIN creative_generation_receipts c ON c.workspace_id=j.workspace_id AND c.job_id=j.id AND c.id=d.capture_receipt_id AND c.receipt_hash=ce.terminal_receipt_hash
  JOIN creative_generation_receipts put ON put.workspace_id=j.workspace_id AND put.job_id=j.id AND put.id=ce.output_effect_id
  JOIN identity_audit_events audit ON audit.id=d.audit_id AND audit.workspace_id=d.workspace_id AND audit.actor_user_id=d.requested_by
  LEFT JOIN billing_pilot_generated_output_effects re ON re.id=a.current_effect_id AND re.allocation_id=a.id AND re.kind='release_used'
  LEFT JOIN creative_generation_receipts deleted ON deleted.workspace_id=j.workspace_id AND deleted.job_id=j.id AND deleted.id=re.terminal_receipt_id AND deleted.receipt_hash=re.terminal_receipt_hash
  LEFT JOIN creative_generation_receipts ack ON ack.workspace_id=j.workspace_id AND ack.job_id=j.id AND ack.id=re.deletion_effect_id
  LEFT JOIN creative_generation_receipts di ON di.workspace_id=j.workspace_id AND di.job_id=j.id AND di.id::text=ack.payload->>'deleteIntentReceiptId'
  WHERE d.workspace_id=w AND d.source_job_id=jid
   AND jsonb_typeof(j.materialization_intents)='object' AND (SELECT count(*) FROM jsonb_object_keys(j.materialization_intents))=1
   AND j.materialization_intents->'0'->>'writeAttemptKey'=put.attempt_key
   AND j.materialization_intents->'0'->>'objectKey'=m.object_key AND j.materialization_intents->'0'->>'objectVersion'=m.storage_version
   AND j.materialization_intents->'0'->>'cleanupState' IN('pending','complete')
   AND m.context='generated_output' AND m.quota_ledger_family='generated' AND m.upload_state='complete'
   AND m.status='archived' AND j.execution_state='output_verified' AND j.settlement_state='captured'
   AND m.created_by=j.actor_id AND m.reservation_id=a.reservation_id::text AND j.output_quota_reservation_id=a.reservation_id::text
   AND a.actor_id=j.actor_id AND a.input_hash=j.input_hash AND a.operation=j.operation AND a.actual_bytes=m.byte_size
   AND q.actor_id=j.actor_id AND q.input_hash=j.input_hash AND q.operation=j.operation AND q.consumed_by_job_id=j.id AND q.approved_at IS NOT NULL
   AND c.receipt_type='terminal_proof' AND c.attempt_key='terminal:captured:captured_output'
   AND c.payload->>'kind'='captured_output' AND c.payload->>'outcome'='captured'
   AND c.payload->>'workspaceId'=w::text AND c.payload->>'jobId'=jid::text AND c.payload->>'actorId'=j.actor_id::text AND c.payload->>'inputHash'=j.input_hash
   AND ce.object_key=m.object_key AND ce.object_version=m.storage_version AND ce.checksum_sha256=m.checksum_sha256 AND ce.actual_bytes=m.byte_size
   AND put.receipt_type='output_put_confirmed' AND put.object_key=m.object_key AND put.object_version=m.storage_version
   AND put.payload->>'assetId'=m.id::text AND put.payload->>'checksumSha256'=m.checksum_sha256 AND put.payload->>'byteSize'=m.byte_size::text
   AND c.payload->>'outputReceiptId'=put.id::text AND c.payload->'object'->>'assetId'=m.id::text
   AND c.payload->'object'->>'objectKey'=m.object_key AND c.payload->'object'->>'objectVersion'=m.storage_version
   AND c.payload->'object'->>'checksumSha256'=m.checksum_sha256 AND c.payload->'object'->>'byteSize'=m.byte_size::text
   AND jsonb_array_length(j.result_manifest->'objects')=1
   AND j.result_manifest->'objects'->0->>'assetId'=m.id::text
   AND j.result_manifest->'objects'->0->>'objectKey'=m.object_key AND j.result_manifest->'objects'->0->>'objectVersion'=m.storage_version
   AND j.result_manifest->'objects'->0->>'checksumSha256'=m.checksum_sha256 AND j.result_manifest->'objects'->0->>'byteSize'=m.byte_size::text
   AND audit.actor_kind='user' AND audit.action='creative.media.deletion_requested' AND audit.target_type='media' AND audit.target_id=m.id::text
   AND ((q.generation_funding_protocol='pilot_creative_v1' AND j.reservation_id IS NULL AND billing_pilot_creative_assert_bound(w,j.pilot_action_operation_id)
      AND EXISTS(SELECT 1 FROM billing_pilot_creative_operations op JOIN billing_pilot_reservations ar ON ar.id=op.reservation_id JOIN billing_pilot_reservation_lines line ON line.reservation_id=ar.id AND line.meter=op.action WHERE op.workspace_id=w AND op.id=j.pilot_action_operation_id AND op.job_id=jid AND ar.state='captured' AND line.committed=1 AND line.held=0 AND line.released=0 AND line.evidence_id=c.id::text AND line.result_hash=c.receipt_hash))
    OR (q.generation_funding_protocol IS NULL AND j.pilot_action_operation_id IS NULL AND EXISTS(SELECT 1 FROM billing_operations op WHERE op.id::text=j.reservation_id AND op.workspace_id=w::text AND op.actor_id=j.actor_id::text AND op.state='captured' AND op.quote_id::text=q.billing_quote_id AND c.payload->>'billingOperationId'=op.id::text)))
   AND ((m.quota_state='committed' AND m.version=d.archived_media_version AND j.output_quota_state='committed' AND a.state='used' AND a.current_effect_id=ce.id)
    OR ((m.quota_state='committed' AND m.version=d.archived_media_version AND j.output_quota_state IN('committed','released') OR m.quota_state='deleted' AND m.version=d.archived_media_version+1 AND j.output_quota_state='released')
      AND a.state='released' AND re.object_key=m.object_key AND re.object_version=m.storage_version AND re.checksum_sha256=m.checksum_sha256 AND re.actual_bytes=m.byte_size
      AND re.output_effect_id=put.id AND deleted.receipt_type='terminal_proof' AND deleted.payload->>'kind'='deleted_output' AND deleted.payload->>'outcome'='storage_deleted'
      AND deleted.payload->>'outputReceiptId'=put.id::text AND deleted.payload->'object'=c.payload->'object'
      AND ack.receipt_type='output_delete_confirmed' AND ack.object_key=m.object_key AND ack.object_version=m.storage_version AND ack.provider_request_id IS NOT NULL AND ack.payload->>'outcome'='deleted'
      AND deleted.payload->'deletionReceiptIds' @> jsonb_build_array(ack.id::text)
      AND di.receipt_type='output_delete_intent' AND di.object_key=m.object_key AND di.object_version=m.storage_version))
 );
$$;
--> statement-breakpoint
CREATE FUNCTION public.creative_generated_output_deletion_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE m creative_media%ROWTYPE; j creative_jobs%ROWTYPE;
BEGIN
 PERFORM 1 FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=NEW.workspace_id AND user_id=NEW.requested_by)
 OR NEW.request_hash IS DISTINCT FROM encode(digest(replace(jsonb_build_array('creative-generated-output-deletion-v1',NEW.workspace_id,NEW.media_id,NEW.source_media_version)::text,', ',','),'sha256'),'hex')
 OR NOT EXISTS(SELECT 1 FROM identity_audit_events a WHERE a.id=NEW.audit_id AND a.workspace_id=NEW.workspace_id AND a.actor_user_id=NEW.requested_by AND a.actor_kind='user' AND a.action='creative.media.deletion_requested' AND a.target_type='media' AND a.target_id=NEW.media_id::text AND a.xmin=pg_current_xact_id()::xid) THEN
  RAISE EXCEPTION 'Deletion requires current member and same-transaction tenant audit' USING ERRCODE='23514'; END IF;
 SELECT * INTO j FROM creative_jobs WHERE workspace_id=NEW.workspace_id AND id=NEW.source_job_id FOR UPDATE;
 SELECT * INTO m FROM creative_media WHERE workspace_id=NEW.workspace_id AND id=NEW.media_id FOR UPDATE;
 IF m.source_job_id IS DISTINCT FROM NEW.source_job_id OR m.version IS DISTINCT FROM NEW.source_media_version OR m.status IS DISTINCT FROM 'ready' OR m.quota_state IS DISTINCT FROM 'committed' OR m.context IS DISTINCT FROM 'generated_output' OR m.quota_ledger_family IS DISTINCT FROM 'generated' OR j.execution_state IS DISTINCT FROM 'output_verified' OR j.settlement_state IS DISTINCT FROM 'captured' OR j.output_quota_state IS DISTINCT FROM 'committed' OR public.creative_generated_output_deletion_has_holds(NEW.workspace_id,NEW.media_id,NEW.source_media_version) THEN
  RAISE EXCEPTION 'Deletion output changed or has a live dependency' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER creative_output_deletion_insert_guard BEFORE INSERT ON creative_generated_output_deletions FOR EACH ROW EXECUTE FUNCTION public.creative_generated_output_deletion_insert_guard();
--> statement-breakpoint
CREATE FUNCTION public.creative_generated_output_deletion_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Captured-output deletion admission is immutable' USING ERRCODE='55000'; END;
$$;
--> statement-breakpoint
CREATE TRIGGER creative_output_deletion_immutable BEFORE UPDATE OR DELETE ON creative_generated_output_deletions FOR EACH ROW EXECUTE FUNCTION public.creative_generated_output_deletion_immutable();
--> statement-breakpoint
CREATE TRIGGER creative_output_deletion_no_truncate BEFORE TRUNCATE ON creative_generated_output_deletions FOR EACH STATEMENT EXECUTE FUNCTION public.creative_generated_output_deletion_immutable();
--> statement-breakpoint
ALTER TABLE creative_media DROP CONSTRAINT creative_media_generated_output_check;
--> statement-breakpoint
ALTER TABLE creative_media ADD CONSTRAINT creative_media_generated_output_check CHECK(context<>'generated_output' OR source_job_id IS NOT NULL AND reservation_id IS NOT NULL AND (quota_state='committed' AND status::text IN('ready','archived') OR quota_state='deleted' AND status='archived'));
--> statement-breakpoint
CREATE FUNCTION public.creative_generated_output_deletion_media_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d creative_generated_output_deletions%ROWTYPE;
BEGIN
 SELECT * INTO d FROM creative_generated_output_deletions WHERE workspace_id=OLD.workspace_id AND media_id=OLD.id;
 IF NOT FOUND THEN
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='DELETE' OR (to_jsonb(NEW)-ARRAY['status','quota_state','version','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','quota_state','version','updated_at'])
 OR NOT (NEW.status='archived' AND ((NEW.quota_state='committed' AND NEW.version=d.archived_media_version AND OLD.quota_state='committed' AND OLD.version IN(d.source_media_version,d.archived_media_version)) OR (NEW.quota_state='deleted' AND NEW.version=d.archived_media_version+1 AND ((OLD.quota_state='committed' AND OLD.version=d.archived_media_version) OR (OLD.quota_state='deleted' AND OLD.version=d.archived_media_version+1))))) THEN
  RAISE EXCEPTION 'Admitted output cannot resurrect or change its captured identity' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER creative_output_deletion_media_guard BEFORE UPDATE OR DELETE ON creative_media FOR EACH ROW EXECUTE FUNCTION public.creative_generated_output_deletion_media_guard();
--> statement-breakpoint
CREATE FUNCTION public.creative_admit_generated_output_deletion(w uuid, actor uuid, mid uuid, expected integer, request_key text, request_digest text, audit uuid)
RETURNS SETOF creative_generated_output_deletions LANGUAGE plpgsql AS $$
DECLARE m creative_media%ROWTYPE; j creative_jobs%ROWTYPE; capture uuid; d creative_generated_output_deletions%ROWTYPE; put creative_generation_receipts%ROWTYPE; paid_account uuid; paid_operation uuid;
BEGIN
 PERFORM 1 FROM identity_workspaces WHERE id=w FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=w AND user_id=actor) THEN RAISE EXCEPTION 'Media not found' USING ERRCODE='CD404'; END IF;
 SELECT * INTO d FROM creative_generated_output_deletions WHERE workspace_id=w AND idempotency_key=request_key;
 IF FOUND THEN
  IF d.requested_by IS DISTINCT FROM actor OR d.media_id IS DISTINCT FROM mid OR d.source_media_version IS DISTINCT FROM expected OR d.request_hash IS DISTINCT FROM request_digest THEN RAISE EXCEPTION 'Deletion replay conflict' USING ERRCODE='CD409'; END IF;
  RETURN NEXT d; RETURN;
 END IF;
 -- Use the same workspace/funding prefix before taking Creative producer locks.
 SELECT op.account_id,op.id INTO paid_account,paid_operation
 FROM creative_media source_media JOIN creative_jobs source_job ON source_job.workspace_id=source_media.workspace_id AND source_job.id=source_media.source_job_id
 JOIN billing_operations op ON op.id::text=source_job.reservation_id AND op.workspace_id=source_job.workspace_id::text AND op.actor_id=source_job.actor_id::text
 WHERE source_media.workspace_id=w AND source_media.id=mid;
 IF paid_account IS NOT NULL THEN
  PERFORM 1 FROM billing_accounts WHERE id=paid_account FOR UPDATE;
  PERFORM 1 FROM billing_operations WHERE id=paid_operation AND account_id=paid_account AND workspace_id=w::text FOR UPDATE;
 END IF;
 PERFORM 1 FROM billing_pilot_grants WHERE workspace_id=w ORDER BY id FOR UPDATE;
 PERFORM 1 FROM billing_pilot_usage WHERE workspace_id=w ORDER BY meter FOR UPDATE;
 SELECT * INTO m FROM creative_media WHERE workspace_id=w AND id=mid;
 IF NOT FOUND THEN RAISE EXCEPTION 'Media not found' USING ERRCODE='CD404'; END IF;
 SELECT * INTO j FROM creative_jobs WHERE workspace_id=w AND id=m.source_job_id FOR UPDATE;
 SELECT * INTO m FROM creative_media WHERE workspace_id=w AND id=mid FOR UPDATE;
 IF j.id IS NULL OR m.version<>expected OR m.status<>'ready' OR m.quota_state<>'committed' OR m.context<>'generated_output' OR m.quota_ledger_family<>'generated' OR j.execution_state<>'output_verified' OR j.settlement_state<>'captured' OR j.output_quota_state<>'committed' OR j.lease_token IS NOT NULL THEN
  RAISE EXCEPTION 'Output changed or still leased' USING ERRCODE='CD409'; END IF;
 IF jsonb_typeof(j.materialization_intents) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(j.materialization_intents))<>1 THEN RAISE EXCEPTION 'Exact single output intent unavailable' USING ERRCODE='CD409'; END IF;
 SELECT e.terminal_receipt_id INTO capture FROM billing_pilot_generated_output_allocations a JOIN billing_pilot_generated_output_effects e ON e.allocation_id=a.id AND e.id=a.current_effect_id AND e.kind='capture' WHERE a.workspace_id=w AND a.job_id=j.id AND a.state='used';
 SELECT r.* INTO put FROM billing_pilot_generated_output_effects e JOIN creative_generation_receipts r ON r.workspace_id=e.workspace_id AND r.job_id=e.job_id AND r.id=e.output_effect_id WHERE e.workspace_id=w AND e.job_id=j.id AND e.kind='capture' AND e.terminal_receipt_id=capture;
 IF capture IS NULL OR put.id IS NULL OR j.materialization_intents->'0'->>'writeAttemptKey' IS DISTINCT FROM put.attempt_key OR j.materialization_intents->'0'->>'objectKey' IS DISTINCT FROM m.object_key OR j.materialization_intents->'0'->>'objectVersion' IS DISTINCT FROM m.storage_version THEN RAISE EXCEPTION 'Original capture intent unavailable' USING ERRCODE='CD409'; END IF;
 INSERT INTO creative_generated_output_deletions(workspace_id,media_id,source_job_id,source_media_version,archived_media_version,requested_by,idempotency_key,request_hash,capture_receipt_id,audit_id)
 VALUES(w,mid,j.id,expected,expected+1,actor,request_key,request_digest,capture,audit) RETURNING * INTO d;
 UPDATE creative_media SET status='archived',version=version+1,updated_at=clock_timestamp() WHERE workspace_id=w AND id=mid;
 UPDATE creative_jobs SET materialization_intents=jsonb_set(materialization_intents,'{0,cleanupState}','"pending"'::jsonb),version=version+1,updated_at=clock_timestamp() WHERE workspace_id=w AND id=j.id;
 INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key) VALUES(w,j.id,'cleanup','creative:'||j.id::text||':output-cleanup');
 IF NOT public.creative_generated_output_deletion_is_bound(w,j.id) THEN RAISE EXCEPTION 'Deletion does not bind original capture' USING ERRCODE='CD409'; END IF;
 RETURN NEXT d;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.creative_generated_output_deletion_validate() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE w uuid; d creative_generated_output_deletions%ROWTYPE; m creative_media%ROWTYPE; a billing_pilot_generated_output_allocations%ROWTYPE; j creative_jobs%ROWTYPE;
BEGIN
 w:=CASE WHEN TG_OP='DELETE' THEN (to_jsonb(OLD)->>'workspace_id')::uuid ELSE (to_jsonb(NEW)->>'workspace_id')::uuid END;
 FOR d IN SELECT * FROM creative_generated_output_deletions WHERE workspace_id=w LOOP
  SELECT * INTO m FROM creative_media WHERE workspace_id=w AND id=d.media_id;
  SELECT * INTO j FROM creative_jobs WHERE workspace_id=w AND id=d.source_job_id;
  SELECT * INTO a FROM billing_pilot_generated_output_allocations WHERE workspace_id=w AND job_id=d.source_job_id;
  IF NOT public.creative_generated_output_deletion_is_bound(w,d.source_job_id)
   OR NOT EXISTS(SELECT 1 FROM creative_outbox o WHERE o.workspace_id=w AND o.job_id=d.source_job_id AND o.kind='cleanup' AND o.operation_key='creative:'||d.source_job_id::text||':output-cleanup')
   OR NOT ((m.status='archived' AND m.quota_state='committed' AND m.version=d.archived_media_version AND a.state='used' AND j.output_quota_state='committed' AND NOT public.creative_generated_output_deletion_has_holds(w,d.media_id,d.source_media_version))
    OR (m.status='archived' AND m.quota_state='deleted' AND m.version=d.archived_media_version+1 AND a.state='released' AND j.output_quota_state='released')) THEN
   RAISE EXCEPTION 'Deletion admission requires its exact final pending or deleted projection' USING ERRCODE='23514'; END IF;
 END LOOP;
 RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER creative_output_deletion_request_complete AFTER INSERT ON creative_generated_output_deletions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.creative_generated_output_deletion_validate();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER creative_output_deletion_media_complete AFTER INSERT OR UPDATE OR DELETE ON creative_media DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.creative_generated_output_deletion_validate();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER creative_output_deletion_job_complete AFTER INSERT OR UPDATE OR DELETE ON creative_jobs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.creative_generated_output_deletion_validate();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER creative_output_deletion_allocation_complete AFTER INSERT OR UPDATE OR DELETE ON billing_pilot_generated_output_allocations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.creative_generated_output_deletion_validate();

--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.creative_pilot_generated_visibility_validate(w uuid,jid uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  target_workspace uuid:=w;
  target_job uuid:=jid;
  media_row creative_media%ROWTYPE;
  job_row creative_jobs%ROWTYPE;
  allocation_row billing_pilot_generated_output_allocations%ROWTYPE;
  action_row billing_pilot_creative_operations%ROWTYPE;
  action_reservation billing_pilot_reservations%ROWTYPE;
  action_line billing_pilot_reservation_lines%ROWTYPE;
  action_terminal creative_generation_receipts%ROWTYPE;
  quote_row creative_quotes%ROWTYPE;
  object_row jsonb;
BEGIN
  IF target_job IS NULL THEN RETURN; END IF;
  FOR media_row IN SELECT * FROM creative_media
    WHERE workspace_id=target_workspace AND source_job_id=target_job
      AND quota_ledger_family='generated'
  LOOP
    SELECT * INTO job_row FROM creative_jobs
      WHERE workspace_id=target_workspace AND id=target_job;
    SELECT * INTO allocation_row FROM billing_pilot_generated_output_allocations
      WHERE workspace_id=target_workspace AND job_id=target_job;
    SELECT * INTO action_row FROM billing_pilot_creative_operations WHERE workspace_id=target_workspace AND job_id=target_job AND id=job_row.pilot_action_operation_id;
    SELECT * INTO action_reservation FROM billing_pilot_reservations WHERE id=action_row.reservation_id;
    SELECT * INTO action_line FROM billing_pilot_reservation_lines WHERE reservation_id=action_row.reservation_id AND meter=action_row.action;
    SELECT * INTO action_terminal FROM creative_generation_receipts WHERE workspace_id=target_workspace AND job_id=target_job AND id::text=action_line.evidence_id AND receipt_type='terminal_proof';
    SELECT * INTO quote_row FROM creative_quotes WHERE id=job_row.quote_id;
    IF job_row.id IS NULL OR allocation_row.id IS NULL OR action_row.id IS NULL OR action_terminal.id IS NULL OR
       media_row.context IS DISTINCT FROM 'generated_output' OR
       media_row.created_by IS DISTINCT FROM job_row.actor_id OR
       media_row.reservation_id IS DISTINCT FROM allocation_row.reservation_id::text OR
       job_row.output_quota_reservation_id IS DISTINCT FROM allocation_row.reservation_id::text OR
       allocation_row.actor_id IS DISTINCT FROM job_row.actor_id OR
       allocation_row.input_hash IS DISTINCT FROM job_row.input_hash OR
       allocation_row.operation IS DISTINCT FROM job_row.operation OR
       job_row.reservation_id IS NOT NULL OR NOT billing_pilot_creative_assert_bound(target_workspace,action_row.id) OR
       action_reservation.state IS DISTINCT FROM 'captured' OR action_line.committed IS DISTINCT FROM 1 OR
       action_line.held IS DISTINCT FROM 0 OR action_line.released IS DISTINCT FROM 0 OR action_line.approved_growth IS DISTINCT FROM 0 OR
       action_line.resource_id IS DISTINCT FROM job_row.id::text OR action_line.evidence_revision IS DISTINCT FROM action_terminal.id::text OR
       action_line.result_hash IS DISTINCT FROM action_terminal.receipt_hash OR
       action_terminal.payload->>'kind' IS DISTINCT FROM 'captured_output' OR action_terminal.payload->>'outcome' IS DISTINCT FROM 'captured' OR
       NOT billing_pilot_creative_funding_matches(target_workspace,target_job,action_terminal.payload) OR
       NOT EXISTS(SELECT 1 FROM billing_pilot_settlement_evidence e WHERE e.reservation_id=action_reservation.id
         AND e.workspace_id=target_workspace AND e.producer='creative' AND e.producer_operation_id=action_row.id
         AND e.evidence_revision=action_terminal.id::text AND e.result_hash=billing_pilot_creative_settlement_family_hash(action_row.action,action_terminal.receipt_sequence,action_terminal.id,action_terminal.receipt_hash) AND e.outcome='capture') OR
       job_row.settlement_state IS DISTINCT FROM 'captured' OR
       job_row.execution_state IS DISTINCT FROM 'output_verified' OR
       action_row.action IS DISTINCT FROM (CASE WHEN job_row.operation='video' THEN 'creative.video' ELSE 'creative.static' END) OR
       quote_row.id IS NULL OR quote_row.workspace_id IS DISTINCT FROM target_workspace OR
       quote_row.actor_id IS DISTINCT FROM job_row.actor_id OR
       quote_row.operation IS DISTINCT FROM job_row.operation OR
       quote_row.input_hash IS DISTINCT FROM job_row.input_hash OR
       quote_row.consumed_by_job_id IS DISTINCT FROM job_row.id OR
       quote_row.billing_quote_id IS NOT NULL OR quote_row.generation_funding_protocol IS DISTINCT FROM 'pilot_creative_v1' OR
       quote_row.approved_at IS NULL THEN
      RAISE EXCEPTION 'Generated output visibility lacks original settled Pilot action and job bindings' USING ERRCODE='23514';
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
    IF media_row.status='ready' OR (media_row.status='archived' AND media_row.quota_state='committed' AND public.creative_generated_output_deletion_is_bound(w,jid)) THEN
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
  RETURN;
END;
$$;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.creative_generated_output_visibility_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF EXISTS(SELECT 1 FROM creative_jobs j JOIN creative_quotes q ON q.workspace_id=j.workspace_id AND q.id=j.quote_id
    WHERE j.workspace_id=NEW.workspace_id AND j.id=CASE WHEN TG_TABLE_NAME='creative_media' THEN (to_jsonb(NEW)->>'source_job_id')::uuid WHEN TG_TABLE_NAME='creative_jobs' THEN NEW.id ELSE (to_jsonb(NEW)->>'job_id')::uuid END
      AND q.generation_funding_protocol='pilot_creative_v1') THEN
    PERFORM creative_pilot_generated_visibility_validate(NEW.workspace_id,CASE WHEN TG_TABLE_NAME='creative_media' THEN (to_jsonb(NEW)->>'source_job_id')::uuid WHEN TG_TABLE_NAME='creative_jobs' THEN NEW.id ELSE (to_jsonb(NEW)->>'job_id')::uuid END);
    RETURN NULL;
  END IF;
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
    IF media_row.status='ready' OR (media_row.status='archived' AND media_row.quota_state='committed' AND public.creative_generated_output_deletion_is_bound(target_workspace,target_job)) THEN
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
