-- Install Pilot Creative admission and terminal settlement together.
ALTER TABLE creative_quotes ADD COLUMN generation_funding_protocol text;
ALTER TABLE creative_quotes ADD COLUMN pilot_grant_id uuid;
ALTER TABLE creative_quotes ADD COLUMN pilot_policy_version varchar(80);
ALTER TABLE creative_quotes ADD COLUMN pilot_policy_hash varchar(64);
ALTER TABLE creative_quotes ADD CONSTRAINT creative_quotes_pilot_funding_ck CHECK (((
  generation_funding_protocol IS NULL AND pilot_grant_id IS NULL AND pilot_policy_version IS NULL AND pilot_policy_hash IS NULL
) OR (
  generation_funding_protocol='pilot_creative_v1' AND billing_quote_id IS NULL AND pilot_grant_id IS NOT NULL
  AND pilot_policy_version='mvp-free-pilot-v1' AND pilot_policy_hash ~ '^[a-f0-9]{64}$'
  AND operation IN ('image','persona_base','video') AND capability_version IS NOT NULL AND length(capability_version)>0
)) IS TRUE);
ALTER TABLE creative_quotes ADD CONSTRAINT creative_quotes_pilot_grant_fk
  FOREIGN KEY(pilot_grant_id,workspace_id,pilot_policy_version,pilot_policy_hash)
  REFERENCES billing_pilot_grants(id,workspace_id,policy_version,policy_hash) ON DELETE RESTRICT;
ALTER TABLE creative_jobs ADD COLUMN pilot_action_operation_id uuid;

CREATE TABLE billing_pilot_creative_operations (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  job_id uuid NOT NULL,
  quote_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  grant_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  protocol text NOT NULL CHECK(protocol='pilot_creative_v1'),
  action text NOT NULL CHECK(action IN ('creative.static','creative.video')),
  units bigint NOT NULL CHECK(units=1),
  input_hash varchar(64) NOT NULL CHECK(input_hash ~ '^[a-f0-9]{64}$'),
  capability_version text NOT NULL CHECK(length(capability_version)>0),
  policy_version varchar(80) NOT NULL CHECK(policy_version='mvp-free-pilot-v1'),
  policy_hash varchar(64) NOT NULL CHECK(policy_hash ~ '^[a-f0-9]{64}$'),
  intent_hash varchar(64) NOT NULL CHECK(intent_hash ~ '^[a-f0-9]{64}$'),
  audit_id uuid NOT NULL REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  creation_transaction_id bigint NOT NULL DEFAULT txid_current(),
  UNIQUE(workspace_id,id), UNIQUE(workspace_id,job_id,id), UNIQUE(workspace_id,job_id), UNIQUE(workspace_id,quote_id), UNIQUE(reservation_id),
  FOREIGN KEY(workspace_id,job_id) REFERENCES creative_jobs(workspace_id,id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY(workspace_id,quote_id) REFERENCES creative_quotes(workspace_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(grant_id,workspace_id,policy_version,policy_hash) REFERENCES billing_pilot_grants(id,workspace_id,policy_version,policy_hash) ON DELETE RESTRICT,
  FOREIGN KEY(reservation_id,workspace_id,grant_id) REFERENCES billing_pilot_reservations(id,workspace_id,grant_id) ON DELETE RESTRICT
);
ALTER TABLE creative_jobs ADD CONSTRAINT creative_jobs_pilot_action_fk
  FOREIGN KEY(workspace_id,id,pilot_action_operation_id) REFERENCES billing_pilot_creative_operations(workspace_id,job_id,id)
  ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

CREATE FUNCTION billing_pilot_creative_assert_admission(w uuid,a uuid,jid uuid,qid uuid,aid uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS (
 SELECT 1 FROM creative_jobs j
 JOIN creative_quotes q ON q.workspace_id=j.workspace_id AND q.id=j.quote_id
 JOIN billing_pilot_grants g ON g.workspace_id=q.workspace_id AND g.id=q.pilot_grant_id
 JOIN identity_memberships m ON m.workspace_id=j.workspace_id AND m.user_id=j.actor_id
 JOIN identity_audit_events audit ON audit.id=aid AND audit.workspace_id=j.workspace_id
 WHERE j.workspace_id=w AND j.id=jid AND q.id=qid AND j.actor_id=a AND q.actor_id=a
 AND q.generation_funding_protocol='pilot_creative_v1' AND q.billing_quote_id IS NULL AND j.reservation_id IS NULL
 AND g.state='active' AND g.policy_version=q.pilot_policy_version AND g.policy_hash=q.pilot_policy_hash
 AND g.policy_version='mvp-free-pilot-v1'
 AND j.operation=q.operation AND j.operation IN ('image','persona_base','video') AND j.input_hash=q.input_hash
 AND j.input_snapshot=q.input_snapshot AND q.capability_version IS NOT NULL AND length(q.capability_version)>0
 AND q.consumed_by_job_id=j.id AND q.approved_at IS NOT NULL AND q.approved_at>=q.created_at
 AND q.approved_at<=clock_timestamp() AND q.approved_at<q.expires_at
 AND j.execution_state='queued' AND j.settlement_state='reserved' AND j.claim_fence=0
 AND j.provider_key IS NULL AND j.provider_external_id IS NULL AND j.lease_token IS NULL
 AND j.provider_client_ref='creative:'||j.id::text
 AND audit.actor_user_id=a AND audit.actor_kind='user' AND audit.action='creative.job.approved'
 AND audit.target_type='job' AND audit.target_id=j.id::text AND audit.metadata='{}'::jsonb
 )
$$;

CREATE FUNCTION billing_pilot_creative_assert_bound(w uuid,op uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS (
 SELECT 1 FROM billing_pilot_creative_operations o
 JOIN creative_jobs j ON j.workspace_id=o.workspace_id AND j.id=o.job_id
 JOIN creative_quotes q ON q.workspace_id=o.workspace_id AND q.id=o.quote_id
 JOIN billing_pilot_generated_output_allocations bytes ON bytes.workspace_id=o.workspace_id AND bytes.job_id=o.job_id
   AND bytes.actor_id=o.actor_id AND bytes.input_hash=o.input_hash AND bytes.operation=j.operation
   AND bytes.reservation_id::text=j.output_quota_reservation_id
 JOIN billing_pilot_grants g ON g.id=o.grant_id AND g.workspace_id=o.workspace_id
 JOIN billing_pilot_reservations r ON r.id=o.reservation_id AND r.workspace_id=o.workspace_id AND r.grant_id=o.grant_id
 JOIN billing_pilot_reservation_lines l ON l.reservation_id=r.id AND l.workspace_id=o.workspace_id AND l.meter=o.action
 JOIN identity_audit_events audit ON audit.id=o.audit_id AND audit.workspace_id=o.workspace_id
 WHERE o.workspace_id=w AND o.id=op AND o.protocol='pilot_creative_v1'
 AND j.pilot_action_operation_id=o.id AND j.quote_id=o.quote_id AND j.actor_id=o.actor_id AND j.reservation_id IS NULL
 AND q.generation_funding_protocol=o.protocol AND q.billing_quote_id IS NULL AND q.actor_id=o.actor_id
 AND q.consumed_by_job_id=j.id AND q.approved_at IS NOT NULL AND q.pilot_grant_id=o.grant_id
 AND q.pilot_policy_version=o.policy_version AND q.pilot_policy_hash=o.policy_hash
 AND j.operation=q.operation AND o.action=CASE WHEN j.operation='video' THEN 'creative.video' ELSE 'creative.static' END
 AND j.operation IN ('image','persona_base','video') AND j.input_hash=o.input_hash AND q.input_hash=o.input_hash
 AND j.input_snapshot=q.input_snapshot AND q.capability_version=o.capability_version
 AND g.policy_version=o.policy_version AND g.policy_hash=o.policy_hash
 AND r.producer='creative' AND r.operation_id=o.id AND r.job_or_resource_id=j.id::text
 AND r.policy_hash=o.policy_hash AND r.intent_hash=o.intent_hash
 AND r.intent_json=jsonb_build_object('protocol',o.protocol,'workspaceId',w::text,'actorId',o.actor_id::text,
   'operationId',o.id::text,'jobId',j.id::text,'quoteId',q.id::text,'inputHash',o.input_hash,
   'capabilityVersion',o.capability_version,'action',o.action,'auditId',o.audit_id::text)
 AND l.requested=1 AND o.units=1 AND (SELECT count(*) FROM billing_pilot_reservation_lines x WHERE x.reservation_id=r.id)=1
 AND audit.actor_user_id=o.actor_id AND audit.actor_kind='user' AND audit.action='creative.job.approved'
 AND audit.target_type='job' AND audit.target_id=j.id::text AND audit.metadata='{}'::jsonb
 )
$$;

CREATE FUNCTION billing_pilot_creative_settlement_family_hash(action text,producer_version bigint,receipt_id uuid,receipt_hash text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT encode(digest(convert_to(
  '[{"evidenceRevision":'||to_jsonb(receipt_id::text)::text||',"meter":'||to_jsonb(action)::text||
  ',"producerVersion":'||producer_version::text||',"resultHash":'||to_jsonb(receipt_hash)::text||'}]',
  'UTF8'),'sha256'),'hex')
$$;

CREATE FUNCTION billing_pilot_creative_assert_projection(w uuid,oid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM billing_pilot_creative_operations o
 JOIN creative_jobs j ON j.workspace_id=o.workspace_id AND j.id=o.job_id
 JOIN billing_pilot_reservations r ON r.id=o.reservation_id AND r.workspace_id=o.workspace_id
 JOIN billing_pilot_reservation_lines l ON l.reservation_id=r.id AND l.meter=o.action
 JOIN billing_pilot_generated_output_allocations bytes ON bytes.workspace_id=o.workspace_id AND bytes.job_id=o.job_id
 WHERE o.workspace_id=w AND o.id=oid AND billing_pilot_creative_assert_bound(w,oid)
 AND l.approved_growth=0 AND (
  (r.state='held' AND l.held=1 AND l.committed=0 AND l.released=0 AND l.producer_version=0 AND bytes.state='held' AND j.output_quota_state='reserved'
   AND j.settlement_state IN ('reserved','capture_pending','release_pending','reconciling')
   AND NOT EXISTS(SELECT 1 FROM creative_media m WHERE m.workspace_id=w AND m.source_job_id=j.id AND m.quota_ledger_family='generated'))
  OR ((r.state='captured' AND l.committed=1 AND l.held=0 AND l.released=0 AND j.settlement_state='captured'
    AND j.execution_state='output_verified' AND bytes.state IN ('used','released')
    AND (SELECT count(*) FROM creative_media m WHERE m.workspace_id=w AND m.source_job_id=j.id AND m.quota_ledger_family='generated')=1)
   OR (r.state='released' AND l.released=1 AND l.committed=0 AND l.held=0 AND j.settlement_state='released'
    AND j.execution_state IN ('failed_definitive','cancelled_confirmed') AND bytes.state='released' AND j.output_quota_state='released'
    AND NOT EXISTS(SELECT 1 FROM creative_media m WHERE m.workspace_id=w AND m.source_job_id=j.id AND m.quota_ledger_family='generated')))
   AND EXISTS(SELECT 1 FROM creative_generation_receipts t JOIN billing_pilot_settlement_evidence e
    ON e.reservation_id=r.id AND e.workspace_id=w AND e.producer='creative' AND e.producer_operation_id=o.id
     AND e.evidence_revision=t.id::text AND e.result_hash=billing_pilot_creative_settlement_family_hash(o.action,t.receipt_sequence,t.id,t.receipt_hash)
    WHERE t.workspace_id=w AND t.job_id=j.id AND t.receipt_type='terminal_proof'
     AND t.id::text=l.evidence_revision AND t.id::text=l.evidence_id AND t.receipt_hash=l.result_hash
     AND l.resource_id=j.id::text AND l.producer_version=t.receipt_sequence
     AND t.payload->>'authority'='creative_generated_output_receipt_v2' AND NOT(t.payload?'billingOperationId')
     AND t.payload->'pilotFunding'=jsonb_build_object('protocol',o.protocol,'operationId',o.id::text,'reservationId',r.id::text,
      'quoteId',o.quote_id::text,'grantId',o.grant_id::text,'action',o.action,'policyVersion',o.policy_version,'policyHash',o.policy_hash)
     AND ((r.state='captured' AND e.outcome='capture' AND t.payload->>'kind'='captured_output' AND t.payload->>'outcome'='captured')
      OR (r.state='released' AND e.outcome='release' AND t.payload->>'kind' IN ('never_dispatched','terminal_no_output') AND t.payload->>'outcome'='released')))
 ))
$$;

CREATE FUNCTION billing_pilot_creative_operation_birth() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 NEW.created_at:=clock_timestamp(); NEW.creation_transaction_id:=txid_current();
 IF NOT billing_pilot_creative_assert_admission(NEW.workspace_id,NEW.actor_id,NEW.job_id,NEW.quote_id,NEW.audit_id)
 OR NOT EXISTS(SELECT 1 FROM billing_pilot_reservations r JOIN billing_pilot_reservation_lines l ON l.reservation_id=r.id
 WHERE r.id=NEW.reservation_id AND r.workspace_id=NEW.workspace_id AND r.grant_id=NEW.grant_id
 AND r.producer='creative' AND r.operation_id=NEW.id AND r.state='held' AND l.meter=NEW.action
 AND l.requested=1 AND l.held=1 AND l.committed=0 AND l.released=0 AND l.producer_version=0) THEN
 RAISE EXCEPTION 'Original Pilot Creative admission proof unavailable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER billing_pilot_creative_operation_birth_guard BEFORE INSERT ON billing_pilot_creative_operations
 FOR EACH ROW EXECUTE FUNCTION billing_pilot_creative_operation_birth();

CREATE FUNCTION billing_pilot_creative_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Pilot Creative original binding is immutable' USING ERRCODE='23514'; END $$;
CREATE TRIGGER billing_pilot_creative_immutable_rows BEFORE UPDATE OR DELETE ON billing_pilot_creative_operations
 FOR EACH ROW EXECUTE FUNCTION billing_pilot_creative_immutable();
CREATE TRIGGER billing_pilot_creative_immutable_truncate BEFORE TRUNCATE ON billing_pilot_creative_operations
 FOR EACH STATEMENT EXECUTE FUNCTION billing_pilot_creative_immutable();

CREATE FUNCTION creative_quote_pilot_funding_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND ROW(NEW.generation_funding_protocol,NEW.pilot_grant_id,NEW.pilot_policy_version,NEW.pilot_policy_hash)
 IS DISTINCT FROM ROW(OLD.generation_funding_protocol,OLD.pilot_grant_id,OLD.pilot_policy_version,OLD.pilot_policy_hash) THEN
 RAISE EXCEPTION 'Original Creative quote funding cannot change' USING ERRCODE='23514'; END IF;
 IF NEW.generation_funding_protocol='pilot_creative_v1' AND NOT EXISTS(
 SELECT 1 FROM billing_pilot_grants g JOIN identity_memberships m ON m.workspace_id=g.workspace_id
 WHERE g.id=NEW.pilot_grant_id AND g.workspace_id=NEW.workspace_id AND g.policy_version=NEW.pilot_policy_version
 AND g.policy_hash=NEW.pilot_policy_hash AND g.state='active' AND m.user_id=NEW.actor_id) THEN
 RAISE EXCEPTION 'Current Pilot quote admission is unavailable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER creative_quote_pilot_funding BEFORE INSERT OR UPDATE ON creative_quotes
 FOR EACH ROW EXECUTE FUNCTION creative_quote_pilot_funding_guard();

CREATE FUNCTION billing_pilot_creative_complete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE w uuid; jid uuid; q creative_quotes%ROWTYPE; j creative_jobs%ROWTYPE;
 op billing_pilot_creative_operations%ROWTYPE; r billing_pilot_reservations%ROWTYPE; l billing_pilot_reservation_lines%ROWTYPE;
 bytes billing_pilot_generated_output_allocations%ROWTYPE;
BEGIN
 IF TG_TABLE_NAME='creative_quotes' THEN w:=NEW.workspace_id; jid:=NEW.consumed_by_job_id;
 ELSIF TG_TABLE_NAME='creative_jobs' THEN w:=NEW.workspace_id; jid:=NEW.id;
 ELSE w:=NEW.workspace_id; jid:=NEW.job_id; END IF;
 IF jid IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO j FROM creative_jobs WHERE workspace_id=w AND id=jid;
 SELECT * INTO q FROM creative_quotes WHERE workspace_id=w AND id=j.quote_id;
 IF q.generation_funding_protocol IS NULL AND j.pilot_action_operation_id IS NULL THEN RETURN NULL; END IF;
 IF q.generation_funding_protocol='pilot_creative_v1' AND j.settlement_state NOT IN ('reserved','capture_pending','captured','release_pending','released','reconciling') THEN RAISE EXCEPTION 'Pilot actions cannot use legacy credit reservation states' USING ERRCODE='23514'; END IF;
 IF q.generation_funding_protocol IS DISTINCT FROM 'pilot_creative_v1' OR j.pilot_action_operation_id IS NULL
 OR NOT EXISTS(SELECT 1 FROM billing_pilot_creative_operations o WHERE o.workspace_id=w AND o.id=j.pilot_action_operation_id AND o.job_id=jid AND o.quote_id=j.quote_id)
 OR NOT billing_pilot_creative_assert_bound(w,j.pilot_action_operation_id) THEN
 RAISE EXCEPTION 'Pilot action/job/quote original binding incomplete' USING ERRCODE='23514'; END IF;
 IF NOT billing_pilot_creative_assert_projection(w,j.pilot_action_operation_id) THEN
  RAISE EXCEPTION 'Pilot action/bytes/job visibility projection is incomplete' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER billing_pilot_creative_action_complete AFTER INSERT ON billing_pilot_creative_operations
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing_pilot_creative_complete();
CREATE CONSTRAINT TRIGGER creative_job_pilot_action_complete AFTER INSERT OR UPDATE ON creative_jobs
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing_pilot_creative_complete();
CREATE CONSTRAINT TRIGGER creative_quote_pilot_action_complete AFTER INSERT OR UPDATE ON creative_quotes
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing_pilot_creative_complete();

CREATE FUNCTION billing_pilot_creative_reservation_complete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE rid uuid; action_family boolean;
BEGIN
 IF TG_TABLE_NAME='billing_pilot_reservations' THEN rid:=NEW.id;
 ELSE rid:=CASE WHEN TG_OP='DELETE' THEN OLD.reservation_id ELSE NEW.reservation_id END; END IF;
 SELECT EXISTS(SELECT 1 FROM billing_pilot_reservations r JOIN billing_pilot_reservation_lines l ON l.reservation_id=r.id
  WHERE r.id=rid AND r.producer='creative' AND l.meter IN ('creative.static','creative.video'))
  OR EXISTS(SELECT 1 FROM billing_pilot_creative_operations o WHERE o.reservation_id=rid)
  INTO action_family;
 IF TG_TABLE_NAME='billing_pilot_reservation_lines' THEN
  IF TG_OP='DELETE' THEN
   IF OLD.meter IN ('creative.static','creative.video') THEN action_family:=true; END IF;
  END IF;
 END IF;
 IF action_family AND NOT EXISTS(SELECT 1 FROM billing_pilot_creative_operations o
  WHERE o.reservation_id=rid AND billing_pilot_creative_assert_bound(o.workspace_id,o.id)
    AND billing_pilot_creative_assert_projection(o.workspace_id,o.id)) THEN
  RAISE EXCEPTION 'Creative action reservation lacks its genuine producer binding' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER billing_pilot_creative_reservation_complete AFTER INSERT OR UPDATE ON billing_pilot_reservations
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing_pilot_creative_reservation_complete();
CREATE CONSTRAINT TRIGGER billing_pilot_creative_line_complete AFTER INSERT OR UPDATE OR DELETE ON billing_pilot_reservation_lines
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing_pilot_creative_reservation_complete();

--> statement-breakpoint

-- Terminal settlement and output visibility follow the admission foundation.
CREATE FUNCTION creative_pilot_json_canonical(v jsonb) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT CASE jsonb_typeof(v)
 WHEN 'object' THEN '{'||coalesce((SELECT string_agg(to_jsonb(key)::text||':'||creative_pilot_json_canonical(value),',' ORDER BY key COLLATE "C") FROM jsonb_each(v)),'')||'}'
 WHEN 'array' THEN '['||coalesce((SELECT string_agg(creative_pilot_json_canonical(value),',' ORDER BY ordinal) FROM jsonb_array_elements(v) WITH ORDINALITY a(value,ordinal)),'')||']'
 ELSE v::text END
$$;
CREATE FUNCTION billing_pilot_creative_funding_matches(w uuid,jid uuid,p jsonb) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM billing_pilot_creative_operations o
 JOIN creative_jobs j ON j.workspace_id=o.workspace_id AND j.id=o.job_id
 JOIN creative_quotes q ON q.workspace_id=o.workspace_id AND q.id=o.quote_id
 WHERE o.workspace_id=w AND o.job_id=jid AND j.pilot_action_operation_id=o.id
 AND q.generation_funding_protocol='pilot_creative_v1' AND j.reservation_id IS NULL AND q.billing_quote_id IS NULL
 AND billing_pilot_creative_assert_bound(w,o.id)
 AND p->>'authority'='creative_generated_output_receipt_v2' AND NOT (p ? 'billingOperationId')
 AND p->'pilotFunding'=jsonb_build_object('protocol',o.protocol,'operationId',o.id::text,
  'reservationId',o.reservation_id::text,'quoteId',o.quote_id::text,'grantId',o.grant_id::text,
  'action',o.action,'policyVersion',o.policy_version,'policyHash',o.policy_hash))
$$;

CREATE FUNCTION creative_pilot_generation_terminal_validate(n creative_generation_receipts) RETURNS void LANGUAGE plpgsql AS $$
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
  IF n.receipt_type <> 'terminal_proof' THEN RETURN; END IF;
  SELECT * INTO source_job FROM creative_jobs
    WHERE workspace_id=n.workspace_id AND id=n.job_id FOR UPDATE;
  SELECT * INTO source_quote FROM creative_quotes
    WHERE workspace_id=source_job.workspace_id AND id=source_job.quote_id;
  IF source_job.id IS NULL OR NOT billing_pilot_creative_funding_matches(n.workspace_id,n.job_id,n.payload)
     OR n.payload->>'outputReservationId' IS DISTINCT FROM source_job.output_quota_reservation_id
     OR n.payload->>'actorId' IS DISTINCT FROM source_job.actor_id::text
     OR n.payload->>'inputHash' IS DISTINCT FROM source_job.input_hash
     OR source_quote.id IS NULL OR source_quote.capability_version IS NULL
     OR length(source_quote.capability_version)=0 THEN
    RAISE EXCEPTION 'Creative terminal aggregate differs from its locked job identity' USING ERRCODE='23514';
  END IF;
  IF n.receipt_hash IS DISTINCT FROM encode(digest(convert_to(creative_pilot_json_canonical(n.payload),'UTF8'),'sha256'),'hex') THEN RAISE EXCEPTION 'Pilot aggregate hash differs from exact payload' USING ERRCODE='23514'; END IF;
  source_ids := n.payload->'sourceReceiptIds';
  source_hashes := n.payload->'sourceReceiptHashes';
  IF jsonb_typeof(source_ids) IS DISTINCT FROM 'array' OR jsonb_typeof(source_hashes) IS DISTINCT FROM 'array'
     OR jsonb_array_length(source_ids) = 0
     OR jsonb_array_length(source_ids) <> jsonb_array_length(source_hashes)
     OR n.payload->>'workspaceId' <> n.workspace_id::text
     OR n.payload->>'jobId' <> n.job_id::text
     OR n.claim_fence < 1 THEN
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
       WHERE r.workspace_id=n.workspace_id AND r.job_id=n.job_id AND r.id::text=source_id
         AND r.receipt_type <> 'terminal_proof' AND r.receipt_hash=source_hash
         AND r.claim_fence <= n.claim_fence
         AND r.payload->>'workspaceId'=n.payload->>'workspaceId'
         AND r.payload->>'jobId'=n.payload->>'jobId'
         AND r.payload->>'actorId'=n.payload->>'actorId'
         AND r.payload->>'inputHash'=n.payload->>'inputHash'
         AND r.payload->>'operation'=n.payload->>'operation'
    ) THEN
      RAISE EXCEPTION 'Creative terminal aggregate source reference is invalid' USING ERRCODE='23514';
    END IF;
    SELECT r.receipt_sequence INTO current_sequence FROM creative_generation_receipts r
      WHERE r.workspace_id=n.workspace_id AND r.job_id=n.job_id AND r.id::text=source_id;
    IF current_sequence <= prev_sequence THEN
      RAISE EXCEPTION 'Creative terminal aggregate source list is not receipt-sequence ordered' USING ERRCODE='23514';
    END IF;
    prev_sequence := current_sequence;
  END LOOP;
  SELECT count(*) INTO complete_source_count FROM creative_generation_receipts r
    WHERE r.workspace_id=n.workspace_id AND r.job_id=n.job_id AND r.receipt_type <> 'terminal_proof';
  IF source_count <> complete_source_count THEN
    RAISE EXCEPTION 'Creative terminal aggregate omits persisted source evidence' USING ERRCODE='23514';
  END IF;
  IF n.payload->>'outputReservationId' IS NULL
     OR n.payload->>'actorId' IS NULL OR n.payload->>'inputHash' IS NULL
     OR n.payload->>'operation' IS NULL THEN
    RAISE EXCEPTION 'Creative terminal aggregate identity is incomplete' USING ERRCODE='23514';
  END IF;
  IF n.payload->>'dispatchReceiptId' IS NOT NULL THEN
    SELECT * INTO dispatch FROM creative_generation_receipts r
      WHERE r.workspace_id=n.workspace_id AND r.job_id=n.job_id
        AND r.id::text=n.payload->>'dispatchReceiptId' AND r.receipt_type='dispatch_intent'
        AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(source_ids) s(id) WHERE s.id=r.id::text);
    IF dispatch.id IS NULL OR dispatch.provider_key IS DISTINCT FROM n.payload->>'providerKey'
       OR dispatch.provider_client_ref IS DISTINCT FROM source_job.provider_client_ref
       OR dispatch.provider_client_ref IS DISTINCT FROM n.payload->>'clientReference'
       OR dispatch.provider_client_ref IS DISTINCT FROM dispatch.payload->>'clientReference'
       OR dispatch.provider_key IS DISTINCT FROM source_job.provider_key
       OR dispatch.payload->>'model' IS DISTINCT FROM source_job.input_snapshot->>'model'
       OR dispatch.payload->>'modelVersion' IS DISTINCT FROM source_quote.capability_version
       OR dispatch.payload->>'actorId' IS DISTINCT FROM n.payload->>'actorId'
       OR dispatch.payload->>'inputHash' IS DISTINCT FROM n.payload->>'inputHash'
       OR dispatch.payload->>'operation' IS DISTINCT FROM n.payload->>'operation'
       OR dispatch.payload->>'modelVersion' IS DISTINCT FROM n.payload->>'modelVersion' THEN
      RAISE EXCEPTION 'Creative terminal aggregate dispatch binding is invalid' USING ERRCODE='23514';
    END IF;
  END IF;
  IF n.payload->>'providerReceiptId' IS NOT NULL THEN
    SELECT * INTO provider FROM creative_generation_receipts r
      WHERE r.workspace_id=n.workspace_id AND r.job_id=n.job_id
        AND r.id::text=n.payload->>'providerReceiptId' AND r.receipt_type='provider_observation'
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
       OR provider.payload->>'actorId' IS DISTINCT FROM n.payload->>'actorId'
       OR provider.payload->>'inputHash' IS DISTINCT FROM n.payload->>'inputHash'
       OR provider.payload->>'operation' IS DISTINCT FROM n.payload->>'operation' THEN
      RAISE EXCEPTION 'Creative terminal aggregate provider binding is invalid' USING ERRCODE='23514';
    END IF;
  END IF;
  IF n.payload->>'outputReceiptId' IS NOT NULL THEN
    SELECT * INTO output_receipt FROM creative_generation_receipts r
      WHERE r.workspace_id=n.workspace_id AND r.job_id=n.job_id
        AND r.id::text=n.payload->>'outputReceiptId' AND r.receipt_type='output_put_confirmed'
        AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(source_ids) s(id) WHERE s.id=r.id::text);
    IF output_receipt.id IS NULL OR output_receipt.object_key IS DISTINCT FROM n.payload#>>'{object,objectKey}'
       OR output_receipt.object_version IS DISTINCT FROM n.payload#>>'{object,objectVersion}'
       OR output_receipt.payload->>'assetId' IS DISTINCT FROM n.payload#>>'{object,assetId}'
       OR output_receipt.payload->>'checksumSha256' IS DISTINCT FROM n.payload#>>'{object,checksumSha256}'
       OR output_receipt.payload->>'byteSize' IS DISTINCT FROM n.payload#>>'{object,byteSize}'
       OR output_receipt.id::text IS DISTINCT FROM n.payload#>>'{object,writeReceiptId}'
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
  IF n.payload->>'outputRejectedReceiptId' IS NOT NULL THEN
    SELECT * INTO rejection FROM creative_generation_receipts r
      WHERE r.workspace_id=n.workspace_id AND r.job_id=n.job_id
        AND r.id::text=n.payload->>'outputRejectedReceiptId' AND r.receipt_type='output_rejected'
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
    WHERE r.workspace_id=n.workspace_id AND r.job_id=n.job_id AND r.receipt_type='output_put_intent'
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
  IF n.payload->>'kind'='never_dispatched' THEN
    SELECT * INTO exclusion FROM creative_generation_receipts r
      WHERE r.workspace_id=n.workspace_id AND r.job_id=n.job_id
        AND r.id::text=n.payload->>'dispatchExclusionReceiptId' AND r.receipt_type='never_dispatched'
        AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(source_ids) s(id) WHERE s.id=r.id::text);
    IF exclusion.id IS NULL OR n.payload->>'outcome' <> 'released'
       OR source_job.settlement_state NOT IN ('release_pending','reconciling','released')
       OR source_job.output_quota_state NOT IN ('reserved','release_pending','unknown','released')
       OR dispatch.id IS NOT NULL OR provider.id IS NOT NULL OR output_receipt.id IS NOT NULL
       OR EXISTS (SELECT 1 FROM creative_generation_receipts r WHERE r.workspace_id=n.workspace_id
          AND r.job_id=n.job_id AND r.receipt_type IN ('dispatch_intent','provider_observation','output_rejected','output_put_intent',
            'output_put_confirmed','output_put_failed','output_put_unknown')) THEN
      RAISE EXCEPTION 'Creative no-dispatch aggregate contradicts persisted effects' USING ERRCODE='23514';
    END IF;
  ELSIF n.payload->>'kind' IN ('captured_output','terminal_no_output','deleted_output') THEN
    IF dispatch.id IS NULL OR provider.id IS NULL THEN
      RAISE EXCEPTION 'Creative terminal aggregate requires causal dispatch and provider evidence' USING ERRCODE='23514';
    END IF;
    IF n.payload->>'kind'='captured_output' AND
       (n.payload->>'outcome' <> 'captured' OR provider.payload->>'status' <> 'succeeded'
        OR output_receipt.id IS NULL OR n.payload->'object' IS NULL OR n.payload->>'outputReceiptId' IS NULL) THEN
      RAISE EXCEPTION 'Creative capture aggregate requires provider success and exact output' USING ERRCODE='23514';
    END IF;
    IF n.payload->>'kind'='captured_output' AND (
       (SELECT count(*) FROM creative_generation_receipts r WHERE r.workspace_id=n.workspace_id
          AND r.job_id=n.job_id AND r.receipt_type='output_put_confirmed') <> 1
       OR source_job.execution_state <> 'output_verified'
       OR source_job.settlement_state NOT IN ('capture_pending','reconciling','captured')
       OR source_job.output_quota_state NOT IN ('reserved','commit_pending','committed')
       OR EXISTS (SELECT 1 FROM creative_generation_receipts d WHERE d.workspace_id=output_receipt.workspace_id
          AND d.job_id=output_receipt.job_id AND d.receipt_type='output_delete_confirmed'
          AND d.attempt_key=output_receipt.attempt_key AND d.object_key=output_receipt.object_key
          AND d.object_version=output_receipt.object_version)
       OR jsonb_array_length(COALESCE(n.payload->'deletionReceiptIds','[]'::jsonb)) <> 0
    ) THEN
      RAISE EXCEPTION 'Creative capture aggregate must have one surviving object' USING ERRCODE='23514';
    END IF;
    IF n.payload->>'kind'='terminal_no_output' AND
       (n.payload->>'outcome' <> 'released' OR output_receipt.id IS NOT NULL
        OR provider.payload->>'status' NOT IN ('succeeded','failed','canceled')
        OR (provider.payload->>'status'='succeeded'
          AND COALESCE((provider.payload->>'outputCount')::integer,0)>0
          AND rejection.id IS NULL AND NOT EXISTS (
            SELECT 1 FROM creative_generation_receipts r WHERE r.workspace_id=n.workspace_id
              AND r.job_id=n.job_id AND r.receipt_type='output_put_confirmed'))
        OR source_job.settlement_state NOT IN ('release_pending','reconciling','released')
        OR source_job.output_quota_state NOT IN ('reserved','release_pending','unknown','released')) THEN
      RAISE EXCEPTION 'Creative release aggregate lacks terminal no-output state' USING ERRCODE='23514';
    END IF;
    IF n.payload->>'kind'='deleted_output' AND
       (n.payload->>'outcome' <> 'storage_deleted' OR output_receipt.id IS NULL
        OR n.payload->'object' IS NULL OR provider.payload->>'status' <> 'succeeded') THEN
      RAISE EXCEPTION 'Creative storage deletion aggregate lacks captured output lineage' USING ERRCODE='23514';
    END IF;
    IF n.payload->>'kind'='deleted_output' AND (
       source_job.settlement_state <> 'captured'
       OR source_job.output_quota_state NOT IN ('committed','release_pending','released')
       OR jsonb_array_length(COALESCE(source_job.result_manifest->'objects','[]'::jsonb)) <> 1
       OR source_job.result_manifest#>>'{objects,0,assetId}' IS DISTINCT FROM n.payload#>>'{object,assetId}'
       OR source_job.result_manifest#>>'{objects,0,objectKey}' IS DISTINCT FROM n.payload#>>'{object,objectKey}'
       OR source_job.result_manifest#>>'{objects,0,objectVersion}' IS DISTINCT FROM n.payload#>>'{object,objectVersion}'
       OR source_job.result_manifest#>>'{objects,0,checksumSha256}' IS DISTINCT FROM n.payload#>>'{object,checksumSha256}'
       OR source_job.result_manifest#>>'{objects,0,byteSize}' IS DISTINCT FROM n.payload#>>'{object,byteSize}'
    ) THEN
      RAISE EXCEPTION 'Creative storage deletion differs from the original captured object' USING ERRCODE='23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'Creative terminal aggregate kind is unsupported' USING ERRCODE='23514';
  END IF;
  IF n.payload->>'kind' IN ('terminal_no_output','deleted_output') THEN
    expected_deletions := COALESCE(jsonb_array_length(n.payload->'deletionReceiptIds'),0);
    IF expected_deletions <> (SELECT count(*) FROM creative_generation_receipts r WHERE r.workspace_id=n.workspace_id
        AND r.job_id=n.job_id AND r.receipt_type='output_put_confirmed') THEN
      RAISE EXCEPTION 'Creative terminal aggregate must account for every confirmed output version' USING ERRCODE='23514';
    END IF;
    SELECT count(*) INTO deleted_count
      FROM jsonb_array_elements_text(COALESCE(n.payload->'deletionReceiptIds','[]'::jsonb)) d(id)
      JOIN creative_generation_receipts del ON del.id::text=d.id AND del.workspace_id=n.workspace_id
        AND del.job_id=n.job_id AND del.receipt_type='output_delete_confirmed'
        AND del.provider_request_id IS NOT NULL AND del.payload->>'outcome'='deleted'
        AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(source_ids) s(id) WHERE s.id=del.id::text)
      JOIN creative_generation_receipts di ON di.id::text=del.payload->>'deleteIntentReceiptId'
        AND di.workspace_id=del.workspace_id AND di.job_id=del.job_id AND di.receipt_type='output_delete_intent'
        AND di.attempt_key=del.attempt_key AND di.object_key=del.object_key AND di.object_version=del.object_version;
    IF deleted_count <> expected_deletions THEN
      RAISE EXCEPTION 'Creative terminal aggregate deletion refs are invalid' USING ERRCODE='23514';
    END IF;
    IF n.payload->>'kind'='terminal_no_output' AND EXISTS (
      SELECT 1 FROM creative_generation_receipts put WHERE put.workspace_id=n.workspace_id AND put.job_id=n.job_id
        AND put.receipt_type='output_put_confirmed' AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(n.payload->'deletionReceiptIds') d(id)
          JOIN creative_generation_receipts del ON del.id::text=d.id AND del.workspace_id=put.workspace_id
            AND del.job_id=put.job_id AND del.receipt_type='output_delete_confirmed'
            AND del.attempt_key=put.attempt_key AND del.object_key=put.object_key AND del.object_version=put.object_version
        )
    ) THEN RAISE EXCEPTION 'Creative no-output aggregate leaves a written version undeleted' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN;
END;
$$;

CREATE OR REPLACE FUNCTION public.creative_generation_terminal_proof_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF NEW.receipt_type='terminal_proof' AND EXISTS(SELECT 1 FROM creative_jobs j JOIN creative_quotes q ON q.workspace_id=j.workspace_id AND q.id=j.quote_id WHERE j.workspace_id=NEW.workspace_id AND j.id=NEW.job_id AND q.generation_funding_protocol='pilot_creative_v1') THEN
    PERFORM creative_pilot_generation_terminal_validate(NEW); RETURN NEW;
  END IF;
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

CREATE FUNCTION creative_pilot_generated_storage_terminal_validate(n billing_pilot_generated_output_effects) RETURNS void LANGUAGE plpgsql AS $$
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
  IF n.kind='hold' THEN
    IF n.terminal_receipt_id IS NOT NULL OR n.terminal_receipt_hash IS NOT NULL THEN
      RAISE EXCEPTION 'generated-output hold cannot reference terminal evidence' USING ERRCODE='23514';
    END IF;
    RETURN;
  END IF;
  SELECT * INTO receipt_row FROM creative_generation_receipts
   WHERE workspace_id=n.workspace_id AND job_id=n.job_id AND id=n.terminal_receipt_id;
  SELECT * INTO job_row FROM creative_jobs WHERE workspace_id=n.workspace_id AND id=n.job_id FOR UPDATE;
  expected_kind := CASE n.kind
    WHEN 'capture' THEN 'captured_output'
    WHEN 'release_used' THEN 'deleted_output'
    ELSE NULL
  END;
  expected_outcome := CASE n.kind
    WHEN 'capture' THEN 'captured' WHEN 'release_used' THEN 'storage_deleted' ELSE 'released' END;
  IF receipt_row.id IS NULL OR receipt_row.receipt_type IS DISTINCT FROM 'terminal_proof' OR
     receipt_row.receipt_hash IS DISTINCT FROM n.terminal_receipt_hash OR
     receipt_row.claim_fence<1 OR receipt_row.claim_fence>n.job_fence OR
     job_row.id IS NULL OR job_row.claim_fence IS DISTINCT FROM n.job_fence OR
     job_row.lease_token IS NULL OR n.job_claim_token IS DISTINCT FROM job_row.lease_token OR job_row.lease_until IS NULL OR
     (job_row.lease_until>clock_timestamp()) IS NOT TRUE OR
     NOT billing_pilot_creative_funding_matches(n.workspace_id,n.job_id,receipt_row.payload) OR
     receipt_row.payload->>'workspaceId' IS DISTINCT FROM n.workspace_id::text OR
     receipt_row.payload->>'jobId' IS DISTINCT FROM n.job_id::text OR
     receipt_row.payload->>'actorId' IS DISTINCT FROM n.actor_id::text OR
     receipt_row.payload->>'inputHash' IS DISTINCT FROM n.input_hash OR
     receipt_row.payload->>'operation' IS DISTINCT FROM n.operation OR
     receipt_row.payload->>'outputReservationId' IS DISTINCT FROM n.reservation_id::text OR
     receipt_row.payload->>'outcome' IS DISTINCT FROM expected_outcome OR
     (expected_kind IS NOT NULL AND receipt_row.payload->>'kind' IS DISTINCT FROM expected_kind) OR
     (n.kind='release_held' AND (receipt_row.payload->>'kind' IS NULL OR
       receipt_row.payload->>'kind' NOT IN ('never_dispatched','terminal_no_output'))) OR
     jsonb_typeof(receipt_row.payload->'sourceReceiptIds') IS DISTINCT FROM 'array' OR
     jsonb_typeof(receipt_row.payload->'sourceReceiptHashes') IS DISTINCT FROM 'array' OR
     jsonb_typeof(receipt_row.payload->'deletionReceiptIds') IS DISTINCT FROM 'array' OR
     jsonb_array_length(receipt_row.payload->'sourceReceiptIds') IS DISTINCT FROM jsonb_array_length(receipt_row.payload->'sourceReceiptHashes') THEN
    RAISE EXCEPTION 'generated-output terminal effect lacks its verified aggregate receipt' USING ERRCODE='23514';
  END IF;
  SELECT count(*) INTO source_count FROM creative_generation_receipts
   WHERE workspace_id=n.workspace_id AND job_id=n.job_id AND receipt_type<>'terminal_proof';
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
     WHERE workspace_id=n.workspace_id AND job_id=n.job_id AND id=(source_item.value)::uuid;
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
     WHERE workspace_id=n.workspace_id AND job_id=n.job_id
       AND id=(receipt_row.payload->>'dispatchExclusionReceiptId')::uuid;
    IF source_row.id IS NULL OR source_row.receipt_type<>'never_dispatched' OR
       n.provider_request_id IS NOT NULL OR
       receipt_row.payload->'dispatchReceiptId' IS DISTINCT FROM 'null'::jsonb OR
       receipt_row.payload->'providerReceiptId' IS DISTINCT FROM 'null'::jsonb OR
       receipt_row.payload->'outputReceiptId' IS DISTINCT FROM 'null'::jsonb OR
       n.no_output_effect_id IS DISTINCT FROM source_row.id OR EXISTS(
         SELECT 1 FROM creative_generation_receipts r
         WHERE r.workspace_id=n.workspace_id AND r.job_id=n.job_id
           AND r.receipt_type IN ('dispatch_intent','provider_observation','output_rejected','output_put_intent',
             'output_put_confirmed','output_put_failed','output_put_unknown')
       ) THEN
      RAISE EXCEPTION 'never-dispatched aggregate has provider/output identity' USING ERRCODE='23514';
    END IF;
  ELSE
    SELECT * INTO dispatch_row FROM creative_generation_receipts
     WHERE workspace_id=n.workspace_id AND job_id=n.job_id
       AND id=(receipt_row.payload->>'dispatchReceiptId')::uuid;
    IF dispatch_row.id IS NULL OR dispatch_row.receipt_type<>'dispatch_intent' OR
       dispatch_row.payload->>'actorId' IS DISTINCT FROM n.actor_id::text OR
       dispatch_row.payload->>'inputHash' IS DISTINCT FROM n.input_hash OR
       dispatch_row.payload->>'operation' IS DISTINCT FROM n.operation OR
       dispatch_row.provider_client_ref IS DISTINCT FROM job_row.provider_client_ref THEN
      RAISE EXCEPTION 'generated-output aggregate is missing its bound dispatch intent' USING ERRCODE='23514';
    END IF;
    SELECT * INTO provider_row FROM creative_generation_receipts
     WHERE workspace_id=n.workspace_id AND job_id=n.job_id
       AND id=(receipt_row.payload->>'providerReceiptId')::uuid;
    IF provider_row.id IS NULL OR provider_row.receipt_type<>'provider_observation' OR
       provider_row.provider_key IS DISTINCT FROM dispatch_row.provider_key OR
       provider_row.provider_client_ref IS DISTINCT FROM dispatch_row.provider_client_ref OR
       provider_row.provider_external_id IS NULL OR
       provider_row.provider_external_id IS DISTINCT FROM job_row.provider_external_id OR
       provider_row.payload->>'authenticated' IS DISTINCT FROM 'true' OR
       provider_row.payload->>'actorId' IS DISTINCT FROM n.actor_id::text OR
       provider_row.payload->>'inputHash' IS DISTINCT FROM n.input_hash OR
       provider_row.payload->>'operation' IS DISTINCT FROM n.operation OR
       provider_row.provider_external_id IS DISTINCT FROM n.provider_request_id THEN
      RAISE EXCEPTION 'generated-output aggregate is missing its bound provider observation' USING ERRCODE='23514';
    END IF;
    IF receipt_row.payload->>'kind'='terminal_no_output' AND
       (n.no_output_effect_id IS DISTINCT FROM n.terminal_receipt_id OR
        n.provider_request_id IS NULL) THEN
      RAISE EXCEPTION 'terminal no-output effect does not reference its aggregate/provider proof' USING ERRCODE='23514';
    END IF;
    IF receipt_row.payload->>'outputRejectedReceiptId' IS NOT NULL THEN
      SELECT * INTO rejection_row FROM creative_generation_receipts
       WHERE workspace_id=n.workspace_id AND job_id=n.job_id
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
   WHERE workspace_id=n.workspace_id AND job_id=n.job_id AND receipt_type='output_put_confirmed';
  IF EXISTS(
    SELECT 1 FROM creative_generation_receipts i
    WHERE i.workspace_id=n.workspace_id AND i.job_id=n.job_id AND i.receipt_type='output_put_intent'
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
    WHERE u.workspace_id=n.workspace_id AND u.job_id=n.job_id AND u.receipt_type='output_put_unknown'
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
    WHERE i.workspace_id=n.workspace_id AND i.job_id=n.job_id AND i.receipt_type='output_delete_intent'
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
  IF n.kind='capture' THEN
    IF confirmed_count<>1 OR deleted_count<>0 OR
       receipt_row.payload->>'outputReceiptId' IS DISTINCT FROM n.output_effect_id::text OR
       provider_row.payload->>'status' IS DISTINCT FROM 'succeeded' THEN
      RAISE EXCEPTION 'capture requires exactly one live successful generated object' USING ERRCODE='23514';
    END IF;
    SELECT * INTO output_row FROM creative_generation_receipts
     WHERE workspace_id=n.workspace_id AND job_id=n.job_id AND id=n.output_effect_id;
    IF output_row.id IS NULL OR output_row.receipt_type<>'output_put_confirmed' OR
       output_row.object_key IS DISTINCT FROM n.object_key OR
       output_row.object_version IS DISTINCT FROM n.object_version OR
       output_row.payload->>'checksumSha256' IS DISTINCT FROM n.checksum_sha256 OR
       output_row.payload->>'assetId' IS DISTINCT FROM receipt_row.payload->'object'->>'assetId' OR
       output_row.payload->>'byteSize' IS DISTINCT FROM n.actual_bytes::text OR
       output_row.payload->>'writeAttemptKey' IS DISTINCT FROM output_row.attempt_key THEN
      RAISE EXCEPTION 'capture object differs from its immutable confirmed PUT receipt' USING ERRCODE='23514';
    END IF;
    SELECT * INTO put_intent_row FROM creative_generation_receipts
     WHERE workspace_id=output_row.workspace_id AND job_id=output_row.job_id
       AND id=(output_row.payload->>'intentReceiptId')::uuid;
    IF put_intent_row.id IS NULL OR put_intent_row.receipt_type<>'output_put_intent' OR
       put_intent_row.attempt_key IS DISTINCT FROM output_row.attempt_key OR
       put_intent_row.object_key IS DISTINCT FROM output_row.object_key OR
       put_intent_row.payload->>'actorId' IS DISTINCT FROM n.actor_id::text OR
       put_intent_row.payload->>'inputHash' IS DISTINCT FROM n.input_hash OR
       put_intent_row.payload->>'operation' IS DISTINCT FROM n.operation OR
       n.object_key IS DISTINCT FROM receipt_row.payload->'object'->>'objectKey' OR
       n.object_version IS DISTINCT FROM receipt_row.payload->'object'->>'objectVersion' OR
       n.checksum_sha256 IS DISTINCT FROM receipt_row.payload->'object'->>'checksumSha256' OR
       n.actual_bytes IS DISTINCT FROM (receipt_row.payload->'object'->>'byteSize')::bigint THEN
      RAISE EXCEPTION 'capture output PUT intent does not bind to the original job/object' USING ERRCODE='23514';
    END IF;
  ELSIF n.kind='release_used' THEN
    IF confirmed_count<>1 OR deleted_count<>1 OR
       receipt_row.payload->>'outputReceiptId' IS DISTINCT FROM n.output_effect_id::text OR
       provider_row.payload->>'status' IS DISTINCT FROM 'succeeded' THEN
      RAISE EXCEPTION 'used-byte release requires the original captured output and exact delete' USING ERRCODE='23514';
    END IF;
    SELECT * INTO output_row FROM creative_generation_receipts
     WHERE workspace_id=n.workspace_id AND job_id=n.job_id AND id=n.output_effect_id;
    SELECT * INTO delete_row FROM creative_generation_receipts
     WHERE workspace_id=n.workspace_id AND job_id=n.job_id
       AND id=(receipt_row.payload->'deletionReceiptIds'->>0)::uuid;
    IF job_row.settlement_state IS DISTINCT FROM 'captured' OR
       output_row.id IS NULL OR output_row.receipt_type<>'output_put_confirmed' OR
       delete_row.id IS NULL OR delete_row.receipt_type<>'output_delete_confirmed' OR
       delete_row.attempt_key IS DISTINCT FROM output_row.attempt_key OR
       delete_row.object_key IS DISTINCT FROM output_row.object_key OR
       delete_row.object_version IS DISTINCT FROM output_row.object_version OR
       delete_row.provider_request_id IS NULL OR
       output_row.object_key IS DISTINCT FROM n.object_key OR
       output_row.object_version IS DISTINCT FROM n.object_version OR
       output_row.payload->>'checksumSha256' IS DISTINCT FROM n.checksum_sha256 OR
       output_row.payload->>'byteSize' IS DISTINCT FROM n.actual_bytes::text OR
       delete_row.id IS DISTINCT FROM n.deletion_effect_id THEN
      RAISE EXCEPTION 'used-byte release does not prove exact immutable-version deletion' USING ERRCODE='23514';
    END IF;
  ELSE
    IF confirmed_count<>deleted_count THEN
      RAISE EXCEPTION 'held-byte release requires deletion of every successful generated object' USING ERRCODE='23514';
    END IF;
    IF deleted_count>0 AND n.deletion_effect_id IS NULL THEN
      RAISE EXCEPTION 'held-byte release lacks its output deletion receipt projection' USING ERRCODE='23514';
    END IF;
    IF EXISTS (
      SELECT 1 FROM creative_generation_receipts o
      WHERE o.workspace_id=n.workspace_id AND o.job_id=n.job_id
        AND o.receipt_type='output_put_confirmed'
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(receipt_row.payload->'deletionReceiptIds') d(id)
          JOIN creative_generation_receipts r ON r.workspace_id=n.workspace_id
            AND r.job_id=n.job_id AND r.id=d.id::uuid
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
       WHERE workspace_id=n.workspace_id AND job_id=n.job_id AND id=(source_item.value)::uuid;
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
  RETURN;
END;
$$;

CREATE OR REPLACE FUNCTION public.billing_pilot_generated_output_terminal_receipt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF NEW.kind<>'hold' AND EXISTS(SELECT 1 FROM creative_jobs j JOIN creative_quotes q ON q.workspace_id=j.workspace_id AND q.id=j.quote_id WHERE j.workspace_id=NEW.workspace_id AND j.id=NEW.job_id AND q.generation_funding_protocol='pilot_creative_v1') THEN
    PERFORM creative_pilot_generated_storage_terminal_validate(NEW); RETURN NEW;
  END IF;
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

CREATE FUNCTION creative_pilot_generated_visibility_validate(w uuid,jid uuid) RETURNS void LANGUAGE plpgsql AS $$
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
  RETURN;
END;
$$;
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

CREATE FUNCTION billing_pilot_creative_settlement_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE original billing_pilot_creative_operations%ROWTYPE; terminal creative_generation_receipts%ROWTYPE; j creative_jobs%ROWTYPE;
 expected_outcome text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM billing_pilot_reservations r JOIN billing_pilot_reservation_lines l ON l.reservation_id=r.id
  WHERE r.id=NEW.reservation_id AND r.producer='creative' AND l.meter IN ('creative.static','creative.video')) THEN RETURN NEW; END IF;
 SELECT * INTO original FROM billing_pilot_creative_operations WHERE reservation_id=NEW.reservation_id AND workspace_id=NEW.workspace_id;
 SELECT * INTO terminal FROM creative_generation_receipts WHERE workspace_id=NEW.workspace_id AND job_id=original.job_id AND id::text=NEW.evidence_revision AND receipt_type='terminal_proof';
 SELECT * INTO j FROM creative_jobs WHERE workspace_id=NEW.workspace_id AND id=original.job_id FOR UPDATE;
 IF original.id IS NULL OR NOT billing_pilot_creative_assert_bound(NEW.workspace_id,original.id)
 OR NEW.producer IS DISTINCT FROM 'creative' OR NEW.producer_operation_id IS DISTINCT FROM original.id
 OR terminal.id IS NULL OR NEW.result_hash IS DISTINCT FROM billing_pilot_creative_settlement_family_hash(original.action,terminal.receipt_sequence,terminal.id,terminal.receipt_hash)
 OR NOT billing_pilot_creative_funding_matches(NEW.workspace_id,original.job_id,terminal.payload)
 OR j.lease_token IS NULL OR (j.lease_until>clock_timestamp()) IS NOT TRUE OR j.claim_fence<terminal.claim_fence
 THEN RAISE EXCEPTION 'Pilot Creative settlement lacks original live producer proof' USING ERRCODE='23514'; END IF;
 PERFORM creative_pilot_generation_terminal_validate(terminal);
 expected_outcome:=CASE WHEN terminal.payload->>'kind'='captured_output' AND terminal.payload->>'outcome'='captured' THEN 'capture'
  WHEN terminal.payload->>'kind' IN ('never_dispatched','terminal_no_output') AND terminal.payload->>'outcome'='released' THEN 'release' ELSE NULL END;
 IF expected_outcome IS NULL OR NEW.outcome IS DISTINCT FROM expected_outcome THEN
  RAISE EXCEPTION 'Pilot lifetime action cannot settle from unknown or deleted output' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER billing_pilot_creative_settlement_evidence BEFORE INSERT ON billing_pilot_settlement_evidence
 FOR EACH ROW EXECUTE FUNCTION billing_pilot_creative_settlement_evidence_guard();
