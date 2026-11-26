-- Advertising local campaign capacity, bound to the existing Pilot allowance.
-- Reuses the existing ten-campaign meter and allocation tables.
CREATE TABLE advertising_campaign_capacity_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  operation varchar(48) NOT NULL,
  request_key varchar(128) NOT NULL,
  canonical_command text NOT NULL,
  canonical_intent text NOT NULL,
  intent_hash varchar(64) NOT NULL,
  request_digest varchar(64) NOT NULL,
  campaign_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  allocation_id uuid NOT NULL,
  generation bigint NOT NULL,
  meter varchar(80) NOT NULL DEFAULT 'advertising.campaigns',
  capacity_operation_id uuid NOT NULL,
  reservation_id uuid,
  opening_header_id uuid,
  opening_entry_ordinal integer,
  expected_revision bigint,
  expected_intent_generation bigint,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_transaction_id bigint NOT NULL DEFAULT txid_current(),
  CONSTRAINT advertising_capacity_request_scope_uq UNIQUE(workspace_id,id),
  CONSTRAINT advertising_capacity_request_identity_uq UNIQUE(workspace_id,actor_id,operation,request_key),
  CONSTRAINT advertising_capacity_request_resource_fk FOREIGN KEY(workspace_id,campaign_id) REFERENCES advertising_campaigns(workspace_id,id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT advertising_capacity_request_grant_fk FOREIGN KEY(grant_id,workspace_id) REFERENCES billing_pilot_grants(id,workspace_id) ON DELETE RESTRICT,
  CONSTRAINT advertising_capacity_request_allocation_fk FOREIGN KEY(allocation_id,workspace_id,grant_id,meter) REFERENCES billing_pilot_resource_allocations(id,workspace_id,grant_id,meter) ON DELETE RESTRICT,
  CONSTRAINT advertising_capacity_request_generation_fk FOREIGN KEY(allocation_id,generation,workspace_id,grant_id,meter) REFERENCES billing_pilot_allocation_generations(allocation_id,generation,workspace_id,grant_id,meter) ON DELETE RESTRICT,
  CONSTRAINT advertising_capacity_request_meter_ck CHECK ((meter='advertising.campaigns') IS TRUE),
  CONSTRAINT advertising_capacity_request_hash_ck CHECK ((octet_length(canonical_command) BETWEEN 2 AND 32768 AND octet_length(canonical_intent) BETWEEN 2 AND 32768 AND request_digest=encode(digest(convert_to(canonical_command,'UTF8'),'sha256'),'hex') AND intent_hash=encode(digest(convert_to(canonical_intent,'UTF8'),'sha256'),'hex')) IS TRUE),
  CONSTRAINT advertising_capacity_request_key_ck CHECK ((request_key ~ '^[!-~]{16,128}$') IS TRUE),
  CONSTRAINT advertising_capacity_request_operation_ck CHECK (((operation='advertising.campaign.create' AND expected_revision IS NULL AND expected_intent_generation IS NULL) OR (operation='advertising.campaign.archive' AND expected_revision BETWEEN 1 AND 8999999999999999 AND expected_intent_generation BETWEEN 1 AND 8999999999999999)) IS TRUE),
  CONSTRAINT advertising_capacity_request_generation_ck CHECK ((generation BETWEEN 1 AND 9000000000000000) IS TRUE),
  CONSTRAINT advertising_capacity_request_backing_ck CHECK (((reservation_id IS NOT NULL AND opening_header_id IS NULL AND opening_entry_ordinal IS NULL) OR (reservation_id IS NULL AND opening_header_id IS NOT NULL AND opening_entry_ordinal>=0)) IS TRUE)
);

CREATE TABLE advertising_campaign_capacity_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  request_id uuid NOT NULL UNIQUE,
  campaign_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  previous_revision bigint,
  current_revision bigint NOT NULL,
  effect varchar(16) NOT NULL,
  archive_basis jsonb,
  result jsonb NOT NULL,
  result_hash varchar(64) NOT NULL,
  audit_id uuid NOT NULL UNIQUE REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_transaction_id bigint NOT NULL DEFAULT txid_current(),
  CONSTRAINT advertising_capacity_receipt_scope_uq UNIQUE(workspace_id,id),
  CONSTRAINT advertising_capacity_receipt_request_fk FOREIGN KEY(workspace_id,request_id) REFERENCES advertising_campaign_capacity_requests(workspace_id,id) ON DELETE RESTRICT,
  CONSTRAINT advertising_capacity_receipt_campaign_fk FOREIGN KEY(workspace_id,campaign_id) REFERENCES advertising_campaigns(workspace_id,id) ON DELETE RESTRICT,
  CONSTRAINT advertising_capacity_receipt_matrix_ck CHECK (((effect='create' AND previous_revision IS NULL AND current_revision=1 AND archive_basis IS NULL) OR (effect='archive' AND previous_revision BETWEEN 1 AND 8999999999999999 AND current_revision=previous_revision+1 AND jsonb_typeof(archive_basis)='object')) IS TRUE),
  CONSTRAINT advertising_capacity_receipt_result_ck CHECK ((jsonb_typeof(result)='object' AND result->>'id'=campaign_id::text AND (result->>'revision')::bigint=current_revision AND result_hash ~ '^[a-f0-9]{64}$') IS TRUE)
);

ALTER TABLE advertising_campaigns ADD COLUMN capacity_create_request_id uuid, ADD COLUMN capacity_archive_request_id uuid;
ALTER TABLE advertising_campaigns ADD CONSTRAINT advertising_capacity_create_request_fk FOREIGN KEY(workspace_id,capacity_create_request_id) REFERENCES advertising_campaign_capacity_requests(workspace_id,id) ON DELETE RESTRICT;
ALTER TABLE advertising_campaigns ADD CONSTRAINT advertising_capacity_archive_request_fk FOREIGN KEY(workspace_id,capacity_archive_request_id) REFERENCES advertising_campaign_capacity_requests(workspace_id,id) ON DELETE RESTRICT;

CREATE FUNCTION advertising_capacity_preserve_fact() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Advertising capacity request and receipt facts are permanent' USING ERRCODE='55000';
END;
$$;
CREATE TRIGGER advertising_capacity_requests_immutable BEFORE UPDATE OR DELETE ON advertising_campaign_capacity_requests FOR EACH ROW EXECUTE FUNCTION advertising_capacity_preserve_fact();
CREATE TRIGGER advertising_capacity_requests_no_truncate BEFORE TRUNCATE ON advertising_campaign_capacity_requests FOR EACH STATEMENT EXECUTE FUNCTION advertising_capacity_preserve_fact();
CREATE TRIGGER advertising_capacity_receipts_immutable BEFORE UPDATE OR DELETE ON advertising_campaign_capacity_receipts FOR EACH ROW EXECUTE FUNCTION advertising_capacity_preserve_fact();
CREATE TRIGGER advertising_capacity_receipts_no_truncate BEFORE TRUNCATE ON advertising_campaign_capacity_receipts FOR EACH STATEMENT EXECUTE FUNCTION advertising_capacity_preserve_fact();

CREATE INDEX advertising_capacity_requests_campaign_idx ON advertising_campaign_capacity_requests(workspace_id,campaign_id,id);
CREATE INDEX advertising_capacity_receipts_campaign_idx ON advertising_campaign_capacity_receipts(workspace_id,campaign_id,id);
CREATE INDEX advertising_capacity_campaign_create_request_idx ON advertising_campaigns(workspace_id,capacity_create_request_id) WHERE capacity_create_request_id IS NOT NULL;
CREATE INDEX advertising_capacity_campaign_archive_request_idx ON advertising_campaigns(workspace_id,capacity_archive_request_id) WHERE capacity_archive_request_id IS NOT NULL;

-- From this boundary onward a new guarded local identity cannot lose the old
-- operation/step prefix and later masquerade as never dispatched.
CREATE TRIGGER advertising_capacity_operations_preserve BEFORE DELETE ON advertising_operations FOR EACH ROW EXECUTE FUNCTION advertising_capacity_preserve_fact();
CREATE TRIGGER advertising_capacity_operations_no_truncate BEFORE TRUNCATE ON advertising_operations FOR EACH STATEMENT EXECUTE FUNCTION advertising_capacity_preserve_fact();
CREATE TRIGGER advertising_capacity_steps_preserve BEFORE DELETE ON advertising_operation_steps FOR EACH ROW EXECUTE FUNCTION advertising_capacity_preserve_fact();
CREATE TRIGGER advertising_capacity_steps_no_truncate BEFORE TRUNCATE ON advertising_operation_steps FOR EACH STATEMENT EXECUTE FUNCTION advertising_capacity_preserve_fact();
--> statement-breakpoint
-- Bind each campaign mutation to its original command and receipt.
CREATE FUNCTION advertising_capacity_material(c advertising_campaigns) RETURNS jsonb
LANGUAGE sql STABLE SET TimeZone='UTC' AS $$
  SELECT jsonb_build_object(
    'accountId',c.account_id,'planningReference',c.planning_reference,'planningVersion',c.planning_version,
    'name',c.name,'objective',c.objective,'budgetMode',c.budget_mode,'amountMinor',c.amount_minor::text,
    'currency',c.currency,'startsAt',CASE WHEN c.starts_at IS NULL THEN NULL ELSE to_char(c.starts_at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
    'endsAt',CASE WHEN c.ends_at IS NULL THEN NULL ELSE to_char(c.ends_at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
    'displayTimezone',c.display_timezone
  );
$$;

CREATE FUNCTION advertising_capacity_public_result(c advertising_campaigns) RETURNS jsonb
LANGUAGE sql STABLE SET TimeZone='UTC' AS $$
 SELECT jsonb_build_object('id',c.id,'workspaceId',c.workspace_id,'accountId',c.account_id,'planningReference',c.planning_reference,'planningVersion',c.planning_version,'name',c.name,'objective',c.objective,'lifecycle',c.lifecycle,'revision',c.revision,'intentGeneration',c.intent_generation,'cancellationState',c.cancellation_state,'cancelledAt',c.cancelled_at,'remoteStopRequired',c.remote_stop_required,'budgetMode',c.budget_mode,'amountMinor',c.amount_minor::text,'currency',c.currency,'startsAt',c.starts_at,'endsAt',c.ends_at,'displayTimezone',c.display_timezone,'acceptedOperationId',c.accepted_operation_id,'activationState',c.activation_state,'acceptedActivationOperationId',c.accepted_activation_operation_id,'archivedAt',c.archived_at,'createdAt',c.created_at,'updatedAt',c.updated_at,'stopState',c.stop_state,'currentStopId',c.current_stop_id);
$$;

CREATE FUNCTION advertising_capacity_guard_request() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  allocation billing_pilot_resource_allocations%ROWTYPE;
  generation_row billing_pilot_allocation_generations%ROWTYPE;
  intent jsonb;
  user_command jsonb;
  user_input jsonb;
BEGIN
  PERFORM id FROM identity_workspaces WHERE id=NEW.workspace_id AND owner_user_id=NEW.actor_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Advertising capacity requires the actual current workspace owner' USING ERRCODE='23514'; END IF;
  PERFORM g.id FROM billing_pilot_grants g JOIN billing_pilot_policies p ON p.policy_version=g.policy_version AND p.policy_hash=g.policy_hash
   WHERE g.id=NEW.grant_id AND g.workspace_id=NEW.workspace_id AND (NEW.operation='advertising.campaign.archive' OR g.state='active') FOR UPDATE OF g;
  IF NOT FOUND THEN RAISE EXCEPTION 'Advertising capacity original grant is unavailable' USING ERRCODE='23514'; END IF;
  IF NEW.created_transaction_id IS DISTINCT FROM txid_current() OR NEW.created_at>clock_timestamp() THEN
    RAISE EXCEPTION 'Advertising capacity request is not born in this transaction' USING ERRCODE='23514';
  END IF;
  intent:=NEW.canonical_intent::jsonb;
  user_command:=NEW.canonical_command::jsonb;
  user_input:=user_command->'input';
  IF jsonb_typeof(intent) IS DISTINCT FROM 'object' OR intent->>'protocol' IS DISTINCT FROM 'advertising-pilot-owner-v1' OR intent->>'operation' IS DISTINCT FROM NEW.operation OR intent->>'requestDigest' IS DISTINCT FROM NEW.request_digest OR (NEW.canonical_command::jsonb)->>'protocol' IS DISTINCT FROM 'advertising-owner-command-v1' OR (NEW.canonical_command::jsonb)->>'operation' IS DISTINCT FROM NEW.operation THEN
    RAISE EXCEPTION 'Advertising capacity request identity differs' USING ERRCODE='23514';
  END IF;
  IF NEW.operation='advertising.campaign.create' THEN
    IF jsonb_typeof(user_command) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(user_command))<>3 OR NOT(user_command ?& ARRAY['protocol','operation','input']) OR
       jsonb_typeof(user_input) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(user_input))<>9 OR NOT(user_input ?& ARRAY['name','objective','accountId','budgetMode','amount','currency','startsAt','endsAt','timezone']) OR
       user_input->>'name' IS DISTINCT FROM intent->'material'->>'name' OR user_input->'objective' IS DISTINCT FROM intent->'material'->'objective' OR user_input->'accountId' IS DISTINCT FROM intent->'material'->'accountId' OR
       user_input->'startsAt' IS DISTINCT FROM intent->'material'->'startsAt' OR user_input->'endsAt' IS DISTINCT FROM intent->'material'->'endsAt' OR user_input->'budgetMode' IS DISTINCT FROM intent->'material'->'budgetMode' OR
       intent->'material'->'planningReference' IS DISTINCT FROM 'null'::jsonb OR intent->'material'->'planningVersion' IS DISTINCT FROM 'null'::jsonb THEN
      RAISE EXCEPTION 'Advertising canonical command is not its exact closed user input and resolved material' USING ERRCODE='23514';
    END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(intent))<>4 OR NOT(intent ?& ARRAY['protocol','operation','requestDigest','material']) OR jsonb_typeof(intent->'material') IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Advertising create material is not closed' USING ERRCODE='23514';
    END IF;
  ELSIF jsonb_typeof(user_command) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(user_command))<>5 OR (user_command-'protocol') IS DISTINCT FROM (intent-'protocol'-'requestDigest') OR (SELECT count(*) FROM jsonb_object_keys(intent))<>6 OR NOT(intent ?& ARRAY['protocol','operation','requestDigest','campaignId','expectedRevision','expectedIntentGeneration']) OR
    intent->>'campaignId' IS DISTINCT FROM NEW.campaign_id::text OR (intent->>'expectedRevision')::bigint IS DISTINCT FROM NEW.expected_revision OR (intent->>'expectedIntentGeneration')::bigint IS DISTINCT FROM NEW.expected_intent_generation THEN
    RAISE EXCEPTION 'Advertising archive original identity differs' USING ERRCODE='23514';
  END IF;
  SELECT * INTO allocation FROM billing_pilot_resource_allocations WHERE id=NEW.allocation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter='advertising.campaigns' FOR UPDATE;
  SELECT * INTO generation_row FROM billing_pilot_allocation_generations WHERE allocation_id=NEW.allocation_id AND generation=NEW.generation AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter='advertising.campaigns' FOR UPDATE;
  IF allocation.id IS NULL OR allocation.producer IS DISTINCT FROM 'advertising' OR allocation.resource_kind IS DISTINCT FROM 'advertising_campaign' OR allocation.resource_id IS DISTINCT FROM NEW.campaign_id OR allocation.current_generation IS DISTINCT FROM NEW.generation OR generation_row.allocation_id IS NULL OR
     generation_row.reservation_id IS DISTINCT FROM NEW.reservation_id OR generation_row.opening_header_id IS DISTINCT FROM NEW.opening_header_id OR generation_row.opening_entry_ordinal IS DISTINCT FROM NEW.opening_entry_ordinal OR
     generation_row.state IS DISTINCT FROM (CASE NEW.operation WHEN 'advertising.campaign.create' THEN 'held' ELSE 'used' END) OR
     (NEW.operation='advertising.campaign.create' AND (generation_row.backing IS DISTINCT FROM 'pilot_reservation' OR generation_row.birth_operation_id IS DISTINCT FROM NEW.capacity_operation_id)) THEN
    RAISE EXCEPTION 'Advertising request lacks its exact original capacity preparation' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER advertising_capacity_request_guard BEFORE INSERT ON advertising_campaign_capacity_requests FOR EACH ROW EXECUTE FUNCTION advertising_capacity_guard_request();

-- This function uses actual immutable original rows. Its returned basis is not
-- an input authority DTO; unknown/missing/late-future evidence yields NULL.
CREATE FUNCTION advertising_capacity_archive_basis(w uuid,cid uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET TimeZone='UTC' AS $$
DECLARE
  c advertising_campaigns%ROWTYPE;
  observation advertising_stop_observations%ROWTYPE;
  original_facts jsonb;
  original_count bigint;
  last_terminal timestamptz;
  all_no_effect boolean;
BEGIN
  SELECT * INTO c FROM advertising_campaigns WHERE workspace_id=w AND id=cid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- Every historical marker must name the exact persisted original reserve;
  -- neither a reclaimed lease nor a mutable rejected state repairs a missing one.
  IF EXISTS(SELECT 1 FROM advertising_operations o LEFT JOIN advertising_operation_steps s ON s.workspace_id=o.workspace_id AND s.operation_id=o.id
    LEFT JOIN advertising_dispatch_reservations d ON d.workspace_id=o.workspace_id AND d.campaign_id=o.campaign_id AND d.id=s.dispatch_reservation_id AND d.operation_id=o.id AND d.step_ordinal=s.ordinal AND d.request_hash=s.request_hash
    WHERE o.workspace_id=w AND o.campaign_id=cid AND
      ((s.dispatched_at IS NOT NULL OR s.state IN ('dispatching','confirmed','unknown')) AND d.id IS NULL OR
       (o.dispatch_started_at IS NOT NULL OR o.state IN ('accepted','reconciliation_required','manual_resolution_required')) AND NOT EXISTS(SELECT 1 FROM advertising_dispatch_reservations actual WHERE actual.workspace_id=w AND actual.campaign_id=cid AND actual.operation_id=o.id))) THEN RETURN NULL; END IF;
  IF EXISTS(SELECT 1 FROM advertising_dispatch_reservations d
    LEFT JOIN advertising_operations o ON o.workspace_id=d.workspace_id AND o.campaign_id=d.campaign_id AND o.id=d.operation_id
    LEFT JOIN advertising_operation_steps step ON step.workspace_id=o.workspace_id AND step.operation_id=o.id AND step.ordinal=d.step_ordinal
    LEFT JOIN advertising_stop_intents pause ON pause.workspace_id=d.workspace_id AND pause.campaign_id=d.campaign_id AND pause.id=d.stop_id
    WHERE d.workspace_id=w AND d.campaign_id=cid AND
      ((d.source_kind='operation' AND (o.id IS NULL OR step.id IS NULL OR d.intent_generation IS DISTINCT FROM o.intent_generation OR d.request_hash IS DISTINCT FROM step.request_hash)) OR
       (d.source_kind='pause' AND (pause.id IS NULL OR d.intent_generation IS DISTINCT FROM pause.intent_generation)) OR d.source_kind NOT IN ('operation','pause'))) THEN RETURN NULL; END IF;
  IF EXISTS(SELECT 1 FROM advertising_dispatch_reservations d
    LEFT JOIN advertising_dispatch_terminal_receipts r ON r.workspace_id=d.workspace_id AND r.campaign_id=d.campaign_id AND r.reservation_id=d.id
    LEFT JOIN identity_audit_events a ON a.id=r.audit_id
    WHERE d.workspace_id=w AND d.campaign_id=cid AND
      (r.id IS NULL OR r.outcome NOT IN ('confirmed_response','definitive_no_effect') OR r.recorded_at<d.created_at OR r.recorded_at>clock_timestamp() OR
       a.workspace_id IS DISTINCT FROM w OR a.actor_kind IS DISTINCT FROM 'system' OR a.actor_user_id IS NOT NULL OR a.action IS DISTINCT FROM 'advertising.dispatch.original_response' OR a.target_type IS DISTINCT FROM 'campaign' OR a.target_id IS DISTINCT FROM cid::text OR a.metadata->>'reservation_id' IS DISTINCT FROM d.id::text OR a.metadata->>'outcome' IS DISTINCT FROM r.outcome)) THEN RETURN NULL; END IF;
  SELECT count(*),max(r.recorded_at),bool_and(r.outcome='definitive_no_effect'),coalesce(jsonb_agg(jsonb_build_object('reservation',to_jsonb(d),'receipt',to_jsonb(r)) ORDER BY d.id),'[]'::jsonb)
    INTO original_count,last_terminal,all_no_effect,original_facts
    FROM advertising_dispatch_reservations d JOIN advertising_dispatch_terminal_receipts r ON r.reservation_id=d.id AND r.workspace_id=d.workspace_id AND r.campaign_id=d.campaign_id
    WHERE d.workspace_id=w AND d.campaign_id=cid;
  IF original_count=0 THEN
    -- Historical succeeded/rejected/cancelled operations with absent markers
    -- are not proof of never invoking HTTP. Only an entirely unused identity
    -- reaches this basis; a future actual immutable unsent-prefix protocol is
    -- needed before any marker-free operation can become refundable.
    IF c.capacity_create_request_id IS NULL OR c.lifecycle NOT IN ('draft','archived') OR c.remote_stop_required OR c.current_stop_id IS NOT NULL OR c.stop_state<>'none' OR c.accepted_operation_id IS NOT NULL OR c.accepted_activation_operation_id IS NOT NULL OR c.activation_state<>'not_requested' OR
       EXISTS(SELECT 1 FROM advertising_operations o WHERE o.workspace_id=w AND o.campaign_id=cid) OR
       EXISTS(SELECT 1 FROM advertising_remote_objects remote JOIN advertising_operations parent ON parent.workspace_id=remote.workspace_id AND parent.id=remote.operation_id WHERE parent.workspace_id=w AND parent.campaign_id=cid) OR
       EXISTS(SELECT 1 FROM advertising_stop_intents stop WHERE stop.workspace_id=w AND stop.campaign_id=cid) OR
       EXISTS(SELECT 1 FROM advertising_stop_observations observed WHERE observed.workspace_id=w AND observed.campaign_id=cid) THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('protocol','advertising-safe-archive-v1','kind','unused_original','intentGeneration',c.intent_generation,'originalsHash',encode(digest(original_facts::text,'sha256'),'hex'));
  END IF;
  -- Existing originals must first have actual local no-new-content cancellation.
  IF c.cancellation_state IS DISTINCT FROM 'local_cancelled' OR NOT EXISTS(
    SELECT 1 FROM advertising_local_cancellations lc WHERE lc.workspace_id=w AND lc.campaign_id=cid AND lc.revision<=c.revision AND lc.intent_generation=c.intent_generation AND lc.created_at=c.cancelled_at) THEN RETURN NULL; END IF;
  IF all_no_effect THEN
    RETURN jsonb_build_object('protocol','advertising-safe-archive-v1','kind','definitive_no_effect','intentGeneration',c.intent_generation,'originalsHash',encode(digest(original_facts::text,'sha256'),'hex'));
  END IF;
  SELECT o.* INTO observation FROM advertising_stop_observations o
    JOIN advertising_stop_intents p ON p.workspace_id=o.workspace_id AND p.campaign_id=o.campaign_id AND p.id=o.stop_id
    WHERE o.workspace_id=w AND o.campaign_id=cid AND p.id=c.current_stop_id AND p.intent_generation=c.intent_generation AND p.state='configured_paused_observed'
    ORDER BY o.observed_at DESC,o.id DESC LIMIT 1;
  IF observation.id IS NULL OR NOT observation.authoritative OR NOT observation.original_dispatches_quiescent OR observation.configured_status IS DISTINCT FROM 'PAUSED' OR
     observation.quiescence_checked_at IS NULL OR observation.quiescence_checked_at<last_terminal OR observation.observed_at<=observation.quiescence_checked_at OR observation.observed_at>clock_timestamp() THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('protocol','advertising-safe-archive-v1','kind','quiescent_stop','intentGeneration',c.intent_generation,'observationId',observation.id,'originalsHash',encode(digest(original_facts::text,'sha256'),'hex'));
END;
$$;

CREATE FUNCTION advertising_capacity_guard_campaign() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE request advertising_campaign_capacity_requests%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Advertising campaign capacity requires safe archive, not deletion' USING ERRCODE='55000'; END IF;
  IF TG_OP='UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.capacity_create_request_id IS DISTINCT FROM OLD.capacity_create_request_id OR
       (OLD.archived_at IS NOT NULL AND (NEW.archived_at IS DISTINCT FROM OLD.archived_at OR NEW.lifecycle IS DISTINCT FROM 'archived')) THEN
      RAISE EXCEPTION 'Advertising capacity identity cannot be replaced or restored' USING ERRCODE='23514';
    END IF;
    IF NEW.capacity_archive_request_id IS DISTINCT FROM OLD.capacity_archive_request_id AND NOT (OLD.capacity_archive_request_id IS NULL AND OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL AND NEW.lifecycle='archived') THEN
      RAISE EXCEPTION 'Advertising archive request cannot be substituted' USING ERRCODE='23514';
    END IF;
    IF OLD.archived_at IS NOT NULL OR (NEW.archived_at IS NULL AND NEW.lifecycle<>'archived') THEN RETURN NEW; END IF;
  END IF;
  SELECT * INTO request FROM advertising_campaign_capacity_requests
    WHERE workspace_id=NEW.workspace_id AND id=CASE WHEN TG_OP='INSERT' THEN NEW.capacity_create_request_id ELSE NEW.capacity_archive_request_id END;
  IF request.id IS NULL OR request.created_transaction_id IS DISTINCT FROM txid_current() OR request.campaign_id IS DISTINCT FROM NEW.id THEN
    RAISE EXCEPTION 'Advertising campaign mutation lacks its original current preparation' USING ERRCODE='23514';
  END IF;
  IF TG_OP='INSERT' THEN
    IF request.operation IS DISTINCT FROM 'advertising.campaign.create' OR NEW.capacity_archive_request_id IS NOT NULL OR NEW.lifecycle IS DISTINCT FROM 'draft' OR NEW.revision IS DISTINCT FROM 1::bigint OR NEW.intent_generation IS DISTINCT FROM 1::bigint OR NEW.cancellation_state IS DISTINCT FROM 'none' OR NEW.archived_at IS NOT NULL OR NEW.accepted_operation_id IS NOT NULL OR NEW.accepted_activation_operation_id IS NOT NULL OR NEW.activation_state IS DISTINCT FROM 'not_requested' OR
       (request.canonical_intent::jsonb)->'material' IS DISTINCT FROM advertising_capacity_material(NEW) OR
       NEW.starts_at IS DISTINCT FROM date_trunc('milliseconds',NEW.starts_at) OR NEW.ends_at IS DISTINCT FROM date_trunc('milliseconds',NEW.ends_at) THEN
      RAISE EXCEPTION 'Advertising new local resource differs from prepared material' USING ERRCODE='23514';
    END IF;
  ELSE
    IF request.operation IS DISTINCT FROM 'advertising.campaign.archive' OR OLD.archived_at IS NOT NULL OR OLD.revision IS DISTINCT FROM request.expected_revision OR OLD.intent_generation IS DISTINCT FROM request.expected_intent_generation OR NEW.revision IS DISTINCT FROM OLD.revision+1 OR NEW.intent_generation IS DISTINCT FROM OLD.intent_generation OR NEW.archived_at IS NULL OR NEW.archived_at>clock_timestamp() OR NEW.lifecycle IS DISTINCT FROM 'archived' OR
       (to_jsonb(NEW)-'capacity_archive_request_id'-'revision'-'archived_at'-'lifecycle'-'updated_at') IS DISTINCT FROM (to_jsonb(OLD)-'capacity_archive_request_id'-'revision'-'archived_at'-'lifecycle'-'updated_at') OR
       advertising_capacity_archive_basis(NEW.workspace_id,NEW.id) IS NULL THEN
      RAISE EXCEPTION 'Advertising archive lacks exact safe original lifecycle proof' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER advertising_capacity_campaign_guard BEFORE INSERT OR UPDATE OR DELETE ON advertising_campaigns FOR EACH ROW EXECUTE FUNCTION advertising_capacity_guard_campaign();

CREATE FUNCTION advertising_capacity_receipt_hash(r advertising_campaign_capacity_receipts) RETURNS text
LANGUAGE sql STABLE SET TimeZone='UTC' AS $$
  SELECT encode(digest(jsonb_build_object('protocol','advertising-capacity-receipt-v1','id',r.id,'workspaceId',r.workspace_id,'requestId',r.request_id,'campaignId',r.campaign_id,'actorId',r.actor_id,'previousRevision',r.previous_revision,'currentRevision',r.current_revision,'effect',r.effect,'archiveBasis',r.archive_basis,'result',r.result,'auditId',r.audit_id,'createdAt',r.created_at,'createdTransactionId',r.created_transaction_id)::text,'sha256'),'hex');
$$;
CREATE FUNCTION advertising_capacity_guard_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE request advertising_campaign_capacity_requests%ROWTYPE;
 c advertising_campaigns%ROWTYPE;
 a identity_audit_events%ROWTYPE;
 actual_basis jsonb;
 actual_result jsonb;
BEGIN
  SELECT * INTO request FROM advertising_campaign_capacity_requests WHERE workspace_id=NEW.workspace_id AND id=NEW.request_id;
  SELECT * INTO c FROM advertising_campaigns WHERE workspace_id=NEW.workspace_id AND id=NEW.campaign_id FOR UPDATE;
  SELECT * INTO a FROM identity_audit_events WHERE id=NEW.audit_id;
  IF request.id IS NULL OR c.id IS NULL OR NEW.created_transaction_id IS DISTINCT FROM txid_current() OR request.created_transaction_id IS DISTINCT FROM txid_current() OR NEW.created_at<request.created_at OR NEW.created_at>clock_timestamp() OR
     request.campaign_id IS DISTINCT FROM NEW.campaign_id OR request.actor_id IS DISTINCT FROM NEW.actor_id OR c.revision IS DISTINCT FROM NEW.current_revision OR
     a.workspace_id IS DISTINCT FROM NEW.workspace_id OR a.actor_kind IS DISTINCT FROM 'user' OR a.actor_user_id IS DISTINCT FROM NEW.actor_id OR a.target_type IS DISTINCT FROM 'campaign' OR a.target_id IS DISTINCT FROM NEW.campaign_id::text OR a.action IS DISTINCT FROM ('advertising.campaign.'||(CASE NEW.effect WHEN 'create' THEN 'created' ELSE 'archived' END)) THEN
    RAISE EXCEPTION 'Advertising capacity receipt differs from actual original mutation and audit' USING ERRCODE='23514';
  END IF;
  IF NEW.effect='create' THEN
    IF request.operation IS DISTINCT FROM 'advertising.campaign.create' OR c.capacity_create_request_id IS DISTINCT FROM request.id OR c.archived_at IS NOT NULL OR c.lifecycle IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION 'Advertising create receipt lacks its actual new resource' USING ERRCODE='23514';
    END IF;
  ELSE
    actual_basis:=advertising_capacity_archive_basis(NEW.workspace_id,NEW.campaign_id);
    IF request.operation IS DISTINCT FROM 'advertising.campaign.archive' OR c.capacity_archive_request_id IS DISTINCT FROM request.id OR c.archived_at IS NULL OR c.lifecycle IS DISTINCT FROM 'archived' OR NEW.previous_revision IS DISTINCT FROM request.expected_revision OR actual_basis IS NULL OR NEW.archive_basis IS DISTINCT FROM actual_basis THEN
      RAISE EXCEPTION 'Advertising archive receipt lacks its native original safety basis' USING ERRCODE='23514';
    END IF;
  END IF;
  actual_result:=advertising_capacity_public_result(c);
  IF NEW.result IS DISTINCT FROM actual_result THEN RAISE EXCEPTION 'Advertising capacity receipt result is not its actual resource' USING ERRCODE='23514'; END IF;
  NEW.result_hash:=advertising_capacity_receipt_hash(NEW);
  RETURN NEW;
END;
$$;
CREATE TRIGGER advertising_capacity_receipt_guard BEFORE INSERT ON advertising_campaign_capacity_receipts FOR EACH ROW EXECUTE FUNCTION advertising_capacity_guard_receipt();

CREATE FUNCTION advertising_capacity_check_committed_command() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE receipt advertising_campaign_capacity_receipts%ROWTYPE;
BEGIN
  SELECT * INTO receipt FROM advertising_campaign_capacity_receipts WHERE request_id=NEW.id AND workspace_id=NEW.workspace_id;
  IF receipt.id IS NULL OR receipt.created_transaction_id IS DISTINCT FROM NEW.created_transaction_id OR NOT EXISTS(
    SELECT 1 FROM billing_pilot_capacity_request_bindings b JOIN billing_pilot_capacity_effects e ON e.id=b.effect_id AND e.workspace_id=b.workspace_id AND e.grant_id=b.grant_id AND e.allocation_id=b.allocation_id AND e.generation=b.generation
    WHERE b.workspace_id=NEW.workspace_id AND b.actor_id=NEW.actor_id AND b.domain_operation=NEW.operation AND b.request_key=NEW.request_key AND b.request_digest=NEW.request_digest AND b.state='committed'
      AND b.resource_id=NEW.campaign_id AND b.allocation_id=NEW.allocation_id AND b.generation=NEW.generation AND b.grant_id=NEW.grant_id AND b.operation_id=NEW.capacity_operation_id
      AND e.meter='advertising.campaigns' AND e.producer='advertising' AND e.operation_id=NEW.capacity_operation_id AND e.audit_id=receipt.audit_id AND e.current_resource_version=receipt.current_revision AND e.previous_resource_version IS NOT DISTINCT FROM receipt.previous_revision AND e.effect=receipt.effect AND e.units=1
  ) THEN RAISE EXCEPTION 'Advertising domain command and original allocation must commit together' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER advertising_capacity_command_commit AFTER INSERT ON advertising_campaign_capacity_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION advertising_capacity_check_committed_command();
--> statement-breakpoint
-- Dispatch Advertising facts to their own validator and preserve the existing
-- Intelligence branch.
CREATE FUNCTION public.billing_pilot_validate_advertising_capacity_effect(e billing_pilot_capacity_effects)
RETURNS billing_pilot_capacity_effects LANGUAGE plpgsql AS $$
DECLARE
 a billing_pilot_resource_allocations%ROWTYPE;
 g billing_pilot_allocation_generations%ROWTYPE;
 q advertising_campaign_capacity_requests%ROWTYPE;
 r advertising_campaign_capacity_receipts%ROWTYPE;
 prior billing_pilot_capacity_effects%ROWTYPE;
 opening billing_pilot_opening_entries%ROWTYPE;
 proof_hash text;
BEGIN
 PERFORM id FROM identity_workspaces WHERE id=e.workspace_id AND owner_user_id=e.actor_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Advertising capacity effect requires its current owner' USING ERRCODE='23514'; END IF;
 PERFORM id FROM billing_pilot_grants WHERE id=e.grant_id AND workspace_id=e.workspace_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Advertising original grant is missing' USING ERRCODE='23514'; END IF;
 SELECT * INTO a FROM billing_pilot_resource_allocations WHERE id=e.allocation_id AND workspace_id=e.workspace_id AND grant_id=e.grant_id AND meter=e.meter FOR UPDATE;
 SELECT * INTO g FROM billing_pilot_allocation_generations WHERE allocation_id=e.allocation_id AND generation=e.generation AND workspace_id=e.workspace_id AND grant_id=e.grant_id AND meter=e.meter FOR UPDATE;
 SELECT * INTO q FROM advertising_campaign_capacity_requests WHERE workspace_id=e.workspace_id AND actor_id=e.actor_id AND operation=e.domain_operation AND request_key=e.request_key;
 SELECT * INTO r FROM advertising_campaign_capacity_receipts WHERE workspace_id=e.workspace_id AND request_id=q.id;
 IF e.producer IS DISTINCT FROM 'advertising' OR e.meter IS DISTINCT FROM 'advertising.campaigns' OR e.domain_operation NOT IN ('advertising.campaign.create','advertising.campaign.archive') OR e.units IS DISTINCT FROM 1::bigint OR
    a.id IS NULL OR a.producer IS DISTINCT FROM 'advertising' OR a.resource_kind IS DISTINCT FROM 'advertising_campaign' OR a.current_generation IS DISTINCT FROM e.generation OR g.allocation_id IS NULL OR g.state IS DISTINCT FROM e.before_state OR
    q.id IS NULL OR q.created_transaction_id IS DISTINCT FROM txid_current() OR q.grant_id IS DISTINCT FROM e.grant_id OR q.allocation_id IS DISTINCT FROM e.allocation_id OR q.generation IS DISTINCT FROM e.generation OR q.capacity_operation_id IS DISTINCT FROM e.operation_id OR q.campaign_id IS DISTINCT FROM a.resource_id OR q.request_digest IS DISTINCT FROM e.request_digest OR e.intent_hash IS DISTINCT FROM q.intent_hash OR
    r.id IS NULL OR r.effect IS DISTINCT FROM e.effect OR r.current_revision IS DISTINCT FROM e.current_resource_version OR r.previous_revision IS DISTINCT FROM e.previous_resource_version OR r.audit_id IS DISTINCT FROM e.audit_id OR r.result_hash IS DISTINCT FROM advertising_capacity_receipt_hash(r) OR
    e.evidence_revision IS DISTINCT FROM 'advertising-capacity-v1:'||r.id::text||':'||r.result_hash THEN
   RAISE EXCEPTION 'Advertising effect differs from exact original command, allocation and native domain receipt' USING ERRCODE='23514';
 END IF;
 IF e.effect='create' THEN
   IF e.before_state IS DISTINCT FROM 'held' OR e.after_state IS DISTINCT FROM 'used' OR e.previous_resource_version IS NOT NULL OR e.current_resource_version IS DISTINCT FROM 1::bigint OR g.current_effect_id IS NOT NULL OR g.backing IS DISTINCT FROM 'pilot_reservation' OR g.birth_operation_id IS DISTINCT FROM e.operation_id THEN
     RAISE EXCEPTION 'Advertising create must consume its one original held slot' USING ERRCODE='23514';
   END IF;
 ELSE
   IF e.before_state IS DISTINCT FROM 'used' OR e.after_state IS DISTINCT FROM 'released' OR e.previous_resource_version IS NULL OR e.current_resource_version IS DISTINCT FROM e.previous_resource_version+1 THEN
     RAISE EXCEPTION 'Advertising archive must release its original occupied slot' USING ERRCODE='23514';
   END IF;
   IF g.current_effect_id IS NULL THEN
     SELECT * INTO opening FROM billing_pilot_opening_entries WHERE header_id=g.opening_header_id AND workspace_id=e.workspace_id AND grant_id=e.grant_id AND meter=e.meter AND entry_ordinal=g.opening_entry_ordinal;
     IF g.backing IS DISTINCT FROM 'opening_capacity' OR opening.header_id IS NULL OR opening.source_kind IS DISTINCT FROM 'advertising_campaign' OR opening.resource_id IS DISTINCT FROM a.resource_id OR opening.classification IS DISTINCT FROM 'used' OR opening.quantity IS DISTINCT FROM 1::bigint OR opening.source_version !~ '^[1-9][0-9]{0,15}$' OR opening.source_version::bigint>e.previous_resource_version THEN
       RAISE EXCEPTION 'Advertising archive lacks its exact counted opening backing' USING ERRCODE='23514';
     END IF;
   ELSE
     SELECT * INTO prior FROM billing_pilot_capacity_effects WHERE id=g.current_effect_id AND allocation_id=e.allocation_id AND generation=e.generation AND workspace_id=e.workspace_id AND grant_id=e.grant_id AND meter=e.meter;
     IF prior.id IS NULL OR prior.producer IS DISTINCT FROM 'advertising' OR prior.effect IS DISTINCT FROM 'create' OR prior.after_state IS DISTINCT FROM 'used' OR prior.current_resource_version>e.previous_resource_version OR
       NOT EXISTS(SELECT 1 FROM billing_pilot_capacity_request_bindings b JOIN advertising_campaign_capacity_requests cq ON cq.workspace_id=b.workspace_id AND cq.actor_id=b.actor_id AND cq.operation=b.domain_operation AND cq.request_key=b.request_key JOIN advertising_campaign_capacity_receipts cr ON cr.workspace_id=cq.workspace_id AND cr.request_id=cq.id JOIN identity_audit_events audit ON audit.id=cr.audit_id
       WHERE b.effect_id=prior.id AND b.allocation_id=e.allocation_id AND b.generation=e.generation AND b.grant_id=e.grant_id AND b.resource_id=a.resource_id AND b.state='committed' AND b.request_digest=cq.request_digest AND cq.operation='advertising.campaign.create' AND cr.effect='create' AND cr.current_revision=prior.current_resource_version AND cr.audit_id=prior.audit_id AND cr.result_hash=advertising_capacity_receipt_hash(cr) AND audit.workspace_id=e.workspace_id AND audit.actor_user_id=prior.actor_id AND audit.actor_kind='user' AND audit.action='advertising.campaign.created' AND audit.target_type='campaign' AND audit.target_id=a.resource_id::text) THEN
       RAISE EXCEPTION 'Advertising archive lacks permanent creation lineage across ordinary edits' USING ERRCODE='23514';
     END IF;
   END IF;
 END IF;
 -- Same original explicit Billing proof whitelist, evaluated natively; its
 -- evidenceRevision additionally binds the exact new domain receipt/hash.
 proof_hash:=encode(digest(jsonb_build_object(
   'workspaceId',e.workspace_id,'grantId',e.grant_id,'allocationId',e.allocation_id,'generation',e.generation,
   'meter',e.meter,'producer',e.producer,'resourceKind',a.resource_kind,'resourceId',a.resource_id,
   'backing',g.backing,'openingHeaderId',g.opening_header_id,'openingEntryOrdinal',g.opening_entry_ordinal,
   'reservationId',g.reservation_id,'operationId',e.operation_id,'actorId',e.actor_id,
   'domainOperation',e.domain_operation,'requestKey',e.request_key,'requestDigest',e.request_digest,'intentHash',e.intent_hash,
   'effect',e.effect,'previousResourceVersion',e.previous_resource_version,'currentResourceVersion',e.current_resource_version,
   'beforeState',e.before_state,'afterState',e.after_state,'units',e.units,'auditId',e.audit_id,'evidenceRevision',e.evidence_revision
 )::text,'sha256'),'hex');
 IF e.result_hash IS DISTINCT FROM proof_hash THEN RAISE EXCEPTION 'Advertising capacity effect native hash differs' USING ERRCODE='23514'; END IF;
 RETURN e;
END;
$$;

CREATE FUNCTION public.billing_pilot_validate_advertising_capacity_binding(b billing_pilot_capacity_request_bindings)
RETURNS billing_pilot_capacity_request_bindings LANGUAGE plpgsql AS $$
DECLARE q advertising_campaign_capacity_requests%ROWTYPE;
 r advertising_campaign_capacity_receipts%ROWTYPE;
 e billing_pilot_capacity_effects%ROWTYPE;
BEGIN
 PERFORM id FROM identity_workspaces WHERE id=b.workspace_id AND owner_user_id=b.actor_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Advertising capacity binding requires current owner' USING ERRCODE='23514'; END IF;
 SELECT * INTO q FROM advertising_campaign_capacity_requests WHERE workspace_id=b.workspace_id AND actor_id=b.actor_id AND operation=b.domain_operation AND request_key=b.request_key;
 SELECT * INTO r FROM advertising_campaign_capacity_receipts WHERE workspace_id=b.workspace_id AND request_id=q.id;
 SELECT * INTO e FROM billing_pilot_capacity_effects WHERE id=b.effect_id AND allocation_id=b.allocation_id AND generation=b.generation AND workspace_id=b.workspace_id AND grant_id=b.grant_id;
 IF b.state IS DISTINCT FROM 'committed' OR q.id IS NULL OR r.id IS NULL OR e.id IS NULL OR q.created_transaction_id IS DISTINCT FROM txid_current() OR
    b.request_digest IS DISTINCT FROM q.request_digest OR b.grant_id IS DISTINCT FROM q.grant_id OR b.allocation_id IS DISTINCT FROM q.allocation_id OR b.generation IS DISTINCT FROM q.generation OR b.resource_id IS DISTINCT FROM q.campaign_id OR b.operation_id IS DISTINCT FROM q.capacity_operation_id OR b.audit_id IS DISTINCT FROM r.audit_id OR
    e.producer IS DISTINCT FROM 'advertising' OR e.meter IS DISTINCT FROM 'advertising.campaigns' OR e.actor_id IS DISTINCT FROM b.actor_id OR e.domain_operation IS DISTINCT FROM b.domain_operation OR e.request_key IS DISTINCT FROM b.request_key OR e.request_digest IS DISTINCT FROM b.request_digest OR e.operation_id IS DISTINCT FROM b.operation_id OR e.audit_id IS DISTINCT FROM b.audit_id THEN
   RAISE EXCEPTION 'Advertising permanent request binding lacks its actual domain command and effect' USING ERRCODE='23514';
 END IF;
 RETURN b;
END;
$$;

CREATE OR REPLACE FUNCTION public.billing_pilot_validate_capacity_effect()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  allocation_row billing_pilot_resource_allocations%ROWTYPE;
  generation_row billing_pilot_allocation_generations%ROWTYPE;
  prior_effect billing_pilot_capacity_effects%ROWTYPE;
  prior_binding billing_pilot_capacity_request_bindings%ROWTYPE;
  prior_audit identity_audit_events%ROWTYPE;
  audit_row identity_audit_events%ROWTYPE;
  domain_row intelligence_competitors%ROWTYPE;
  receipt_row intelligence_mutation_receipts%ROWTYPE;
  workspace_owner uuid;
  expected_action text;
  expected_target text;
  proof jsonb;
  proof_hash text;
BEGIN
  IF NEW.producer='advertising' OR NEW.meter='advertising.campaigns' OR NEW.domain_operation LIKE 'advertising.%' THEN
    RETURN public.billing_pilot_validate_advertising_capacity_effect(NEW::billing_pilot_capacity_effects);
  END IF;
  SELECT owner_user_id INTO workspace_owner FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND OR workspace_owner IS DISTINCT FROM NEW.actor_id THEN
    RAISE EXCEPTION 'pilot capacity effect actor is not the locked workspace owner' USING ERRCODE='23514';
  END IF;
  PERFORM id FROM billing_pilot_grants WHERE id=NEW.grant_id AND workspace_id=NEW.workspace_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pilot capacity effect grant is missing' USING ERRCODE='23514'; END IF;
  SELECT * INTO allocation_row FROM billing_pilot_resource_allocations WHERE id=NEW.allocation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter FOR UPDATE;
  SELECT * INTO generation_row FROM billing_pilot_allocation_generations WHERE allocation_id=NEW.allocation_id AND generation=NEW.generation AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter FOR UPDATE;
  IF allocation_row.id IS NULL OR generation_row.allocation_id IS NULL OR allocation_row.producer IS DISTINCT FROM NEW.producer OR generation_row.state IS DISTINCT FROM NEW.before_state THEN
    RAISE EXCEPTION 'pilot effect does not match current allocation generation' USING ERRCODE='23514';
  END IF;
  IF right(NEW.domain_operation, length('.'||NEW.effect)) IS DISTINCT FROM '.'||NEW.effect THEN
    RAISE EXCEPTION 'pilot effect does not match domain operation' USING ERRCODE='23514';
  END IF;
  IF NEW.effect IN ('create','restore') THEN
    IF generation_row.current_effect_id IS NOT NULL OR generation_row.state IS DISTINCT FROM 'held' OR NEW.before_state IS DISTINCT FROM 'held' OR NEW.after_state IS DISTINCT FROM 'used' THEN
      RAISE EXCEPTION 'pilot create or restore lacks a new held generation' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.effect='archive' THEN
    IF generation_row.current_effect_id IS NULL THEN
      IF generation_row.backing IS DISTINCT FROM 'opening_capacity' OR generation_row.state IS DISTINCT FROM 'used' OR NEW.previous_resource_version IS NULL OR NEW.current_resource_version<>NEW.previous_resource_version+1 THEN
        RAISE EXCEPTION 'pilot archive effect lacks a bound predecessor version' USING ERRCODE='23514';
      END IF;
      IF EXISTS(SELECT 1 FROM billing_pilot_opening_headers h WHERE h.id=generation_row.opening_header_id AND h.provenance->>'protocol'='mvp-current-competitor-v1') AND NOT EXISTS(
        SELECT 1 FROM billing_pilot_opening_entries e WHERE e.header_id=generation_row.opening_header_id AND e.entry_ordinal=generation_row.opening_entry_ordinal AND e.workspace_id=NEW.workspace_id AND e.grant_id=NEW.grant_id AND e.meter=NEW.meter AND e.resource_id=allocation_row.resource_id AND e.classification='used' AND e.backing_provenance->>'kind'='current_inventory' AND e.source_version::bigint<=NEW.previous_resource_version
      ) THEN
        RAISE EXCEPTION 'competitor archive predates its recovery observation' USING ERRCODE='23514';
      END IF;
    ELSE
      SELECT * INTO prior_effect FROM billing_pilot_capacity_effects
      WHERE id=generation_row.current_effect_id AND allocation_id=NEW.allocation_id AND generation=NEW.generation AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter;
      IF NEW.producer='intelligence' AND NEW.meter='intelligence.competitors' AND NEW.domain_operation='intelligence.competitor.archive' THEN
        IF prior_effect.id IS NULL OR prior_effect.effect IS DISTINCT FROM 'create' OR prior_effect.domain_operation IS DISTINCT FROM 'intelligence.competitor.create' OR prior_effect.after_state IS DISTINCT FROM 'used' OR prior_effect.before_state IS DISTINCT FROM 'held' OR prior_effect.previous_resource_version IS NOT NULL OR prior_effect.current_resource_version<>1 OR prior_effect.units<>1 OR NEW.previous_resource_version IS NULL OR prior_effect.current_resource_version>NEW.previous_resource_version THEN
          RAISE EXCEPTION 'pilot competitor archive does not extend its immutable used create lineage' USING ERRCODE='23514';
        END IF;
        SELECT * INTO prior_binding FROM billing_pilot_capacity_request_bindings
        WHERE effect_id=prior_effect.id AND allocation_id=NEW.allocation_id AND generation=NEW.generation
          AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND actor_id=prior_effect.actor_id
          AND domain_operation='intelligence.competitor.create' AND request_key=prior_effect.request_key
          AND request_digest=prior_effect.request_digest AND resource_id=allocation_row.resource_id
          AND operation_id=prior_effect.operation_id AND audit_id=prior_effect.audit_id AND state='committed';
        SELECT * INTO prior_audit FROM identity_audit_events WHERE id=prior_effect.audit_id;
        IF prior_binding.id IS NULL OR prior_audit.id IS NULL OR prior_audit.workspace_id IS DISTINCT FROM NEW.workspace_id OR prior_audit.actor_user_id IS DISTINCT FROM prior_effect.actor_id OR prior_audit.actor_kind IS DISTINCT FROM 'user' OR prior_audit.action IS DISTINCT FROM 'intelligence.competitor.created' OR prior_audit.target_type IS DISTINCT FROM 'competitor' OR prior_audit.target_id IS DISTINCT FROM allocation_row.resource_id::text OR prior_audit.metadata IS DISTINCT FROM jsonb_build_object('outcome','created') THEN
          RAISE EXCEPTION 'pilot competitor archive create predecessor lacks its permanent request and audit lineage' USING ERRCODE='23514';
        END IF;
      ELSIF prior_effect.id IS NULL OR prior_effect.after_state IS DISTINCT FROM 'used' OR prior_effect.current_resource_version IS DISTINCT FROM NEW.previous_resource_version THEN
        RAISE EXCEPTION 'pilot archive effect does not extend the current used effect' USING ERRCODE='23514';
      END IF;
    END IF;
    IF NEW.before_state IS DISTINCT FROM 'used' OR NEW.after_state IS DISTINCT FROM 'released' THEN
      RAISE EXCEPTION 'pilot archive effect does not extend the current used effect' USING ERRCODE='23514';
    END IF;
  END IF;
  expected_target := CASE allocation_row.resource_kind WHEN 'competitor' THEN 'competitor' WHEN 'planning_campaign' THEN 'campaign' WHEN 'advertising_campaign' THEN 'advertising_campaign' ELSE 'resource' END;
  SELECT * INTO audit_row FROM identity_audit_events WHERE id=NEW.audit_id;
  expected_action := CASE NEW.domain_operation
    WHEN 'intelligence.competitor.create' THEN 'intelligence.competitor.created'
    WHEN 'intelligence.competitor.archive' THEN 'intelligence.competitor.archived'
    WHEN 'intelligence.competitor.restore' THEN 'intelligence.competitor.restored'
    WHEN 'planning.campaign.create' THEN 'campaign.created'
    WHEN 'planning.campaign.archive' THEN 'campaign.archived'
    WHEN 'planning.campaign.restore' THEN 'campaign.restored'
    WHEN 'advertising.campaign.create' THEN 'advertising_campaign.created'
    WHEN 'advertising.campaign.archive' THEN 'advertising_campaign.archived'
    WHEN 'advertising.campaign.restore' THEN 'advertising_campaign.restored'
    ELSE NULL END;
  IF audit_row.id IS NULL OR audit_row.workspace_id IS DISTINCT FROM NEW.workspace_id OR audit_row.actor_user_id IS DISTINCT FROM NEW.actor_id OR audit_row.action IS DISTINCT FROM expected_action OR audit_row.target_type IS DISTINCT FROM expected_target OR audit_row.target_id IS DISTINCT FROM allocation_row.resource_id::text THEN
    RAISE EXCEPTION 'pilot capacity effect audit does not identify its exact domain transition' USING ERRCODE='23514';
  END IF;
  IF NEW.producer IS DISTINCT FROM 'intelligence' OR NEW.meter IS DISTINCT FROM 'intelligence.competitors' OR NEW.domain_operation='intelligence.competitor.restore' THEN
    RAISE EXCEPTION 'pilot owner effect has no registered current-owner verifier' USING ERRCODE='23514';
  END IF;
  SELECT * INTO domain_row FROM intelligence_competitors WHERE workspace_id=NEW.workspace_id AND id=allocation_row.resource_id FOR UPDATE;
  SELECT * INTO receipt_row FROM intelligence_mutation_receipts
  WHERE workspace_id=NEW.workspace_id AND actor_id=NEW.actor_id
    AND operation=replace(NEW.domain_operation,'intelligence.','') AND key=NEW.request_key
  FOR UPDATE;
  IF domain_row.id IS NULL OR domain_row.version IS DISTINCT FROM NEW.current_resource_version OR receipt_row.state IS DISTINCT FROM 'committed' OR receipt_row.input_digest IS DISTINCT FROM NEW.request_digest OR receipt_row.result->>'id' IS DISTINCT FROM domain_row.id::text OR (receipt_row.result->>'version')::integer IS DISTINCT FROM NEW.current_resource_version OR receipt_row.expires_at<=now() THEN
    RAISE EXCEPTION 'pilot owner effect lacks current Intelligence resource and receipt proof' USING ERRCODE='23514';
  END IF;
  IF NEW.effect='create' AND (NEW.previous_resource_version IS NOT NULL OR NEW.current_resource_version<>1 OR domain_row.archived_at IS NOT NULL OR receipt_row.result->>'outcome' IS DISTINCT FROM 'created') THEN
    RAISE EXCEPTION 'pilot competitor create proof does not match its new active resource' USING ERRCODE='23514';
  ELSIF NEW.effect='archive' AND (NEW.previous_resource_version IS NULL OR NEW.current_resource_version<>NEW.previous_resource_version+1 OR domain_row.archived_at IS NULL OR receipt_row.result->>'outcome' IS DISTINCT FROM 'archived') THEN
    RAISE EXCEPTION 'pilot competitor archive proof does not match its archived resource' USING ERRCODE='23514';
  END IF;
  proof := jsonb_build_object(
    'workspaceId',NEW.workspace_id,'grantId',NEW.grant_id,'allocationId',NEW.allocation_id,'generation',NEW.generation,
    'meter',NEW.meter,'producer',NEW.producer,'resourceKind',allocation_row.resource_kind,'resourceId',allocation_row.resource_id,
    'backing',generation_row.backing,'openingHeaderId',generation_row.opening_header_id,'openingEntryOrdinal',generation_row.opening_entry_ordinal,
    'reservationId',generation_row.reservation_id,'operationId',NEW.operation_id,'actorId',NEW.actor_id,
    'domainOperation',NEW.domain_operation,'requestKey',NEW.request_key,'requestDigest',NEW.request_digest,'intentHash',NEW.intent_hash,
    'effect',NEW.effect,'previousResourceVersion',NEW.previous_resource_version,'currentResourceVersion',NEW.current_resource_version,
    'beforeState',NEW.before_state,'afterState',NEW.after_state,'units',NEW.units,'auditId',NEW.audit_id,'evidenceRevision',NEW.evidence_revision
  );
  proof_hash := encode(digest(proof::text,'sha256'),'hex');
  IF proof_hash<>NEW.result_hash THEN RAISE EXCEPTION 'pilot capacity effect result hash mismatch' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.billing_pilot_validate_request_binding()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  audit_row identity_audit_events%ROWTYPE;
  effect_row billing_pilot_capacity_effects%ROWTYPE;
  allocation_row billing_pilot_resource_allocations%ROWTYPE;
  receipt_row intelligence_mutation_receipts%ROWTYPE;
  workspace_owner uuid;
  receipt_operation text;
BEGIN
  IF TG_OP='INSERT' AND NEW.domain_operation IN ('advertising.campaign.create','advertising.campaign.archive') THEN
    RETURN public.billing_pilot_validate_advertising_capacity_binding(NEW::billing_pilot_capacity_request_bindings);
  ELSIF TG_OP IN ('UPDATE','DELETE') AND OLD.domain_operation LIKE 'advertising.%' THEN
    RAISE EXCEPTION 'Advertising capacity request bindings are permanent' USING ERRCODE='55000';
  END IF;
  IF TG_OP='INSERT' THEN
    SELECT * INTO audit_row FROM identity_audit_events WHERE id=NEW.audit_id;
    SELECT owner_user_id INTO workspace_owner FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
    IF workspace_owner IS DISTINCT FROM NEW.actor_id OR audit_row.id IS NULL OR audit_row.workspace_id IS DISTINCT FROM NEW.workspace_id OR audit_row.actor_user_id IS DISTINCT FROM NEW.actor_id THEN
      RAISE EXCEPTION 'capacity request binding requires its current workspace owner and tenant audit' USING ERRCODE='23514';
    END IF;
    IF NEW.state='committed' THEN
      SELECT * INTO effect_row FROM billing_pilot_capacity_effects WHERE id=NEW.effect_id AND allocation_id=NEW.allocation_id AND generation=NEW.generation AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
      SELECT * INTO allocation_row FROM billing_pilot_resource_allocations WHERE id=NEW.allocation_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
      IF effect_row.id IS NULL OR allocation_row.id IS NULL OR effect_row.actor_id IS DISTINCT FROM NEW.actor_id OR effect_row.domain_operation IS DISTINCT FROM NEW.domain_operation OR effect_row.request_key IS DISTINCT FROM NEW.request_key OR effect_row.request_digest IS DISTINCT FROM NEW.request_digest OR effect_row.operation_id IS DISTINCT FROM NEW.operation_id OR effect_row.audit_id IS DISTINCT FROM NEW.audit_id OR allocation_row.resource_id IS DISTINCT FROM NEW.resource_id OR audit_row.id IS NULL OR audit_row.action IS DISTINCT FROM (CASE NEW.domain_operation WHEN 'intelligence.competitor.create' THEN 'intelligence.competitor.created' WHEN 'intelligence.competitor.archive' THEN 'intelligence.competitor.archived' WHEN 'intelligence.competitor.restore' THEN 'intelligence.competitor.restored' WHEN 'planning.campaign.create' THEN 'campaign.created' WHEN 'planning.campaign.archive' THEN 'campaign.archived' WHEN 'planning.campaign.restore' THEN 'campaign.restored' WHEN 'advertising.campaign.create' THEN 'advertising_campaign.created' WHEN 'advertising.campaign.archive' THEN 'advertising_campaign.archived' WHEN 'advertising.campaign.restore' THEN 'advertising_campaign.restored' ELSE NULL END) OR audit_row.target_type IS DISTINCT FROM (CASE allocation_row.resource_kind WHEN 'competitor' THEN 'competitor' WHEN 'planning_campaign' THEN 'campaign' WHEN 'advertising_campaign' THEN 'advertising_campaign' ELSE 'resource' END) OR audit_row.target_id IS DISTINCT FROM NEW.resource_id::text THEN
        RAISE EXCEPTION 'capacity request binding does not match its immutable effect' USING ERRCODE='23514';
      END IF;
    ELSE
      receipt_operation := replace(NEW.domain_operation,'intelligence.','');
      IF NEW.domain_operation NOT IN ('intelligence.competitor.create','intelligence.competitor.archive','intelligence.competitor.restore') THEN
        RAISE EXCEPTION 'blocked request has no registered scrubbed domain receipt reader' USING ERRCODE='23514';
      END IF;
      SELECT * INTO receipt_row FROM intelligence_mutation_receipts
      WHERE workspace_id=NEW.workspace_id AND actor_id=NEW.actor_id AND operation=receipt_operation AND key=NEW.request_key;
      IF receipt_row.workspace_id IS NULL OR receipt_row.state IS DISTINCT FROM 'scrubbed' OR receipt_row.input_digest IS NOT NULL OR receipt_row.result IS NOT NULL OR audit_row.action IS DISTINCT FROM 'billing.pilot.request_blocked' OR audit_row.target_type IS DISTINCT FROM 'pilot_request' OR audit_row.target_id IS DISTINCT FROM NEW.id::text OR audit_row.metadata->>'reason' IS DISTINCT FROM 'scrubbed' THEN
        RAISE EXCEPTION 'scrubbed request tombstone lacks its exact blocked audit' USING ERRCODE='23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'pilot capacity request bindings are permanent' USING ERRCODE='55000'; END IF;
  SELECT * INTO audit_row FROM identity_audit_events WHERE id=NEW.scrub_audit_id;
  SELECT owner_user_id INTO workspace_owner FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  IF OLD.state<>'committed' OR NEW.state<>'scrubbed' OR NEW.scrubbed_at IS NULL OR NEW.id IS DISTINCT FROM OLD.id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.actor_id IS DISTINCT FROM OLD.actor_id OR NEW.domain_operation IS DISTINCT FROM OLD.domain_operation OR NEW.request_key IS DISTINCT FROM OLD.request_key OR NEW.request_digest IS DISTINCT FROM OLD.request_digest OR NEW.grant_id IS DISTINCT FROM OLD.grant_id OR NEW.allocation_id IS DISTINCT FROM OLD.allocation_id OR NEW.generation IS DISTINCT FROM OLD.generation OR NEW.resource_id IS DISTINCT FROM OLD.resource_id OR NEW.operation_id IS DISTINCT FROM OLD.operation_id OR NEW.effect_id IS DISTINCT FROM OLD.effect_id OR NEW.audit_id IS DISTINCT FROM OLD.audit_id OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.scrub_audit_id IS NULL OR workspace_owner IS DISTINCT FROM NEW.actor_id OR NEW.domain_operation NOT IN ('intelligence.competitor.create','intelligence.competitor.archive','intelligence.competitor.restore') OR audit_row.id IS NULL OR audit_row.workspace_id IS DISTINCT FROM NEW.workspace_id OR audit_row.actor_user_id IS DISTINCT FROM NEW.actor_id OR audit_row.action IS DISTINCT FROM 'billing.pilot.request_scrubbed' OR audit_row.target_type IS DISTINCT FROM 'pilot_request' OR audit_row.target_id IS DISTINCT FROM NEW.id::text OR audit_row.metadata->>'reason' IS DISTINCT FROM 'domain_receipt_scrubbed' THEN
    RAISE EXCEPTION 'pilot request binding permits only its exact scrub transition' USING ERRCODE='55000';
  END IF;
  receipt_operation := replace(NEW.domain_operation,'intelligence.','');
  SELECT * INTO receipt_row FROM intelligence_mutation_receipts
  WHERE workspace_id=NEW.workspace_id AND actor_id=NEW.actor_id AND operation=receipt_operation AND key=NEW.request_key;
  IF receipt_row.workspace_id IS NULL OR receipt_row.state IS DISTINCT FROM 'scrubbed' OR receipt_row.input_digest IS NOT NULL OR receipt_row.result IS NOT NULL THEN
    RAISE EXCEPTION 'pilot request scrub has no matching scrubbed Intelligence receipt' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- Validate Advertising source facts after the common opening-inventory guard.
CREATE FUNCTION advertising_capacity_source_fingerprint(c advertising_campaigns) RETURNS text
LANGUAGE sql STABLE SET TimeZone='UTC' AS $$
 SELECT encode(digest(jsonb_build_object(
  'protocol','advertising-capacity-source-v1','workspaceId',c.workspace_id,'id',c.id,
  'revision',c.revision,'intentGeneration',c.intent_generation,'material',advertising_capacity_material(c),
  'lifecycle',c.lifecycle,'cancellationState',c.cancellation_state,'cancelledAt',c.cancelled_at,
  'remoteStopRequired',c.remote_stop_required,'acceptedOperationId',c.accepted_operation_id,
  'activationState',c.activation_state,'acceptedActivationOperationId',c.accepted_activation_operation_id,
  'stopState',c.stop_state,'currentStopId',c.current_stop_id,
  'createRequestId',c.capacity_create_request_id,'archiveRequestId',c.capacity_archive_request_id,
  'createdAt',c.created_at,'updatedAt',c.updated_at,'archivedAt',c.archived_at
 )::text,'sha256'),'hex');
$$;
CREATE FUNCTION public.billing_pilot_validate_advertising_opening_entry(e billing_pilot_opening_entries)
RETURNS billing_pilot_opening_entries LANGUAGE plpgsql AS $$
DECLARE c advertising_campaigns%ROWTYPE;
BEGIN
 SELECT * INTO c FROM advertising_campaigns WHERE workspace_id=e.workspace_id AND id=e.source_id;
 IF c.id IS NULL OR e.meter IS DISTINCT FROM 'advertising.campaigns' OR e.source_kind IS DISTINCT FROM 'advertising_campaign' OR e.resource_kind IS DISTINCT FROM 'advertising_campaign' OR e.resource_id IS DISTINCT FROM c.id OR e.source_version IS DISTINCT FROM c.revision::text OR e.source_fingerprint IS DISTINCT FROM advertising_capacity_source_fingerprint(c) OR e.backing_provenance->>'domain_receipt_id' IS NOT NULL THEN
   RAISE EXCEPTION 'Advertising opening source does not match its actual current local identity' USING ERRCODE='23514';
 END IF;
 IF e.classification='unresolved' THEN RETURN e; END IF;
 IF e.quantity IS DISTINCT FROM 1::bigint OR e.known_held_lower_bound IS DISTINCT FROM 0::bigint OR
    (c.archived_at IS NULL AND (e.classification IS DISTINCT FROM 'used' OR e.known_used_lower_bound IS DISTINCT FROM 1::bigint)) OR
    (c.archived_at IS NOT NULL AND (e.classification IS DISTINCT FROM 'released' OR e.known_used_lower_bound IS DISTINCT FROM 0::bigint OR advertising_capacity_archive_basis(e.workspace_id,c.id) IS NULL)) THEN
   RAISE EXCEPTION 'Advertising opening classification is not exact original one-unit occupancy' USING ERRCODE='23514';
 END IF;
 RETURN e;
END;
$$;

CREATE OR REPLACE FUNCTION public.billing_pilot_validate_opening_entry()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  receipt_ref record;
  receipt_row intelligence_mutation_receipts%ROWTYPE;
  domain_row intelligence_competitors%ROWTYPE;
  header_row billing_pilot_opening_headers%ROWTYPE;
  recovery_snapshot billing_pilot_opening_meter_snapshots%ROWTYPE;
BEGIN
  SELECT * INTO header_row FROM billing_pilot_opening_headers WHERE id=NEW.header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
  IF header_row.provenance->>'protocol'='mvp-current-competitor-v1' THEN
    SELECT * INTO recovery_snapshot FROM billing_pilot_opening_meter_snapshots WHERE header_id=NEW.header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter;
    IF recovery_snapshot.header_id IS NULL OR NEW.entry_ordinal<0 OR NEW.entry_ordinal>=recovery_snapshot.entry_count THEN
      RAISE EXCEPTION 'recovery entry ordinal is outside its immutable snapshot' USING ERRCODE='23514';
    END IF;
  END IF;
  IF jsonb_typeof(NEW.backing_provenance) IS DISTINCT FROM 'object' OR
     (SELECT count(*) FROM jsonb_object_keys(NEW.backing_provenance))<>21 OR
     NOT (NEW.backing_provenance ?& ARRAY['protocol','kind','reason','allocation_id','generation','reservation_id','reservation_operation_id','reservation_line_version','opening_header_id','opening_entry_ordinal','opening_audit_id','current_effect_id','effect_operation_id','effect_audit_id','request_binding_id','domain_receipt_id','domain_operation_id','domain_audit_id','resource_version','backing_state','backing_quantity']) OR
     NEW.backing_provenance->>'protocol' IS DISTINCT FROM 'mvp-opening-backing-v1' OR
     coalesce(NEW.backing_provenance->>'kind','') NOT IN ('precutover_inventory','opening_allocation','pilot_allocation','unavailable','current_inventory') OR
     EXISTS (SELECT 1 FROM jsonb_each(NEW.backing_provenance) j WHERE jsonb_typeof(j.value) NOT IN ('string','null')) THEN
    RAISE EXCEPTION 'opening entry backing provenance is not a closed validated object' USING ERRCODE='23514';
  END IF;
  IF NEW.backing_provenance->>'kind'='unavailable' THEN
    IF NEW.backing_provenance->>'reason' IS NULL OR
       NEW.backing_provenance->>'reason' NOT IN ('missing_source_binding','ambiguous_backing','missing_measurement','unconfirmed_deletion','legacy_quota_mismatch','inventory_limit_exceeded','reconciliation_required','missing_baseline') OR
       EXISTS (SELECT 1 FROM jsonb_each(NEW.backing_provenance) j WHERE j.key NOT IN ('protocol','kind','reason','domain_receipt_id') AND j.value <> 'null'::jsonb) OR
       NEW.classification IS DISTINCT FROM 'unresolved' OR NEW.quantity IS NOT NULL OR
       ((NEW.known_used_lower_bound>0 OR NEW.known_held_lower_bound>0) AND (
         NEW.resource_kind IS NULL OR NEW.resource_id IS NULL OR
         NEW.backing_provenance->>'reason' IS DISTINCT FROM 'reconciliation_required' OR
         NOT (
           (NEW.meter='intelligence.competitors' AND NEW.source_kind='intelligence_competitor' AND NEW.resource_kind='competitor') OR
           (NEW.meter='planning.campaigns' AND NEW.source_kind='planning_campaign' AND NEW.resource_kind='planning_campaign') OR
           (NEW.meter='advertising.campaigns' AND NEW.source_kind='advertising_campaign' AND NEW.resource_kind='advertising_campaign') OR
           (NEW.meter='publishing.connections' AND NEW.source_kind IN ('publishing_account','publishing_oauth_flow') AND NEW.resource_kind='publishing_connection') OR
           (NEW.meter='storage.bytes' AND NEW.source_kind IN ('creative_media','creative_media_effect','creative_job') AND NEW.resource_kind='creative_media')
         )
       )) OR
       NEW.backing_provenance->>'backing_state' IS NOT NULL OR NEW.backing_provenance->>'backing_quantity' IS NOT NULL OR
       (NEW.backing_provenance->>'domain_receipt_id' IS NOT NULL) THEN
      RAISE EXCEPTION 'unavailable opening backing contains unsupported claims' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.backing_provenance->>'kind'='current_inventory' THEN
    SELECT * INTO header_row FROM billing_pilot_opening_headers WHERE id=NEW.header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
    SELECT * INTO domain_row FROM intelligence_competitors WHERE workspace_id=NEW.workspace_id AND id=NEW.source_id;
    IF header_row.id IS NULL OR header_row.provenance->>'protocol' IS DISTINCT FROM 'mvp-current-competitor-v1' OR header_row.creation_transaction_id IS DISTINCT FROM txid_current() OR
       NEW.meter IS DISTINCT FROM 'intelligence.competitors' OR NEW.source_kind IS DISTINCT FROM 'intelligence_competitor' OR NEW.resource_kind IS DISTINCT FROM 'competitor' OR NEW.resource_id IS DISTINCT FROM NEW.source_id OR
       domain_row.id IS NULL OR NEW.source_version IS DISTINCT FROM domain_row.version::text OR NEW.source_fingerprint IS DISTINCT FROM public.billing_pilot_competitor_recovery_source_fingerprint(domain_row) OR
       NEW.classification IS DISTINCT FROM (CASE WHEN domain_row.archived_at IS NULL THEN 'used' ELSE 'released' END) OR
       NEW.quantity IS DISTINCT FROM 1::bigint OR NEW.known_held_lower_bound<>0 OR NEW.known_used_lower_bound IS DISTINCT FROM (CASE WHEN domain_row.archived_at IS NULL THEN 1::bigint ELSE 0::bigint END) OR NEW.known_lower_bound IS DISTINCT FROM NEW.known_used_lower_bound OR
       NEW.backing_provenance->>'backing_state' IS DISTINCT FROM NEW.classification OR NEW.backing_provenance->>'backing_quantity' IS DISTINCT FROM '1' OR
       EXISTS(SELECT 1 FROM jsonb_each(NEW.backing_provenance) j WHERE j.key NOT IN ('protocol','kind','backing_state','backing_quantity') AND j.value <> 'null'::jsonb) THEN
      RAISE EXCEPTION 'current competitor entry does not match its exact observed source' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.backing_provenance->>'kind'='precutover_inventory' THEN
    IF NEW.backing_provenance->>'reason' IS NOT NULL OR
       NEW.resource_id IS NULL OR
       NEW.backing_provenance->>'backing_state' IS DISTINCT FROM (CASE
         WHEN NEW.classification='unresolved' AND NEW.known_used_lower_bound>0 THEN 'used'
         WHEN NEW.classification='unresolved' AND NEW.known_held_lower_bound>0 THEN 'held'
         WHEN NEW.classification='unresolved' THEN NULL
         ELSE NEW.classification
       END) OR
       NEW.backing_provenance->>'backing_quantity' IS DISTINCT FROM (CASE
         WHEN NEW.classification='unresolved' AND NEW.known_used_lower_bound>0 THEN NEW.known_used_lower_bound::text
         WHEN NEW.classification='unresolved' AND NEW.known_held_lower_bound>0 THEN NEW.known_held_lower_bound::text
         WHEN NEW.classification='unresolved' THEN NULL
         ELSE NEW.quantity::text
       END) OR
       NEW.classification NOT IN ('used','held','released') OR
       EXISTS (SELECT 1 FROM jsonb_each(NEW.backing_provenance) j WHERE j.key NOT IN ('protocol','kind','reason','domain_receipt_id','resource_version','backing_state','backing_quantity') AND j.value <> 'null'::jsonb) OR
       (NEW.backing_provenance->>'domain_receipt_id' IS NOT NULL AND (NEW.meter<>'intelligence.competitors' OR NEW.source_kind<>'intelligence_competitor')) THEN
      RAISE EXCEPTION 'precutover inventory backing does not match its observed source row' USING ERRCODE='23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'pilot opening backing kind is not registered for source collection' USING ERRCODE='23514';
  END IF;
  IF NEW.backing_provenance->>'domain_receipt_id' IS NULL AND
     (NEW.backing_provenance->>'resource_version' IS NOT NULL OR NEW.backing_provenance->>'domain_operation_id' IS NOT NULL OR NEW.backing_provenance->>'domain_audit_id' IS NOT NULL) THEN
    RAISE EXCEPTION 'opening entry has source receipt fields without a strict locator' USING ERRCODE='23514';
  END IF;
  IF NEW.backing_provenance->>'domain_receipt_id' IS NOT NULL AND
     (NEW.backing_provenance->>'resource_version' IS NULL OR NEW.backing_provenance->>'domain_operation_id' IS NOT NULL OR NEW.backing_provenance->>'domain_audit_id' IS NOT NULL) THEN
    RAISE EXCEPTION 'opening entry receipt proof fields are incomplete or unsupported' USING ERRCODE='23514';
  END IF;
  IF NEW.classification='unresolved' AND (NEW.known_used_lower_bound>0 OR NEW.known_held_lower_bound>0) AND (
    NEW.resource_kind IS NULL OR NEW.resource_id IS NULL OR
    NEW.backing_provenance->>'kind' IS DISTINCT FROM 'unavailable' OR
    NEW.backing_provenance->>'reason' IS DISTINCT FROM 'reconciliation_required'
  ) THEN
    RAISE EXCEPTION 'unresolved lower bounds require unavailable backing and a scoped source resource' USING ERRCODE='23514';
  END IF;
  IF NEW.backing_provenance->>'domain_receipt_id' IS NOT NULL THEN
    SELECT * INTO receipt_ref
    FROM public.billing_pilot_decode_intelligence_receipt_locator(NEW.backing_provenance->>'domain_receipt_id');
    SELECT * INTO header_row FROM billing_pilot_opening_headers
    WHERE id=NEW.header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id;
    IF receipt_ref.workspace_id IS NULL OR receipt_ref.workspace_id IS DISTINCT FROM NEW.workspace_id OR
       receipt_ref.actor_id IS DISTINCT FROM header_row.issuer_actor_id OR
       receipt_ref.operation NOT IN ('competitor.create','competitor.archive') OR
       NEW.meter<>'intelligence.competitors' OR NEW.source_kind<>'intelligence_competitor' OR
       NEW.resource_kind<>'competitor' OR NEW.resource_id IS NULL OR NEW.source_id IS DISTINCT FROM NEW.resource_id OR
       NEW.backing_provenance->>'resource_version' IS NULL OR
       NEW.backing_provenance->>'resource_version' IS DISTINCT FROM NEW.source_version OR
       NEW.backing_provenance->>'resource_version' !~ '^[1-9][0-9]{0,15}$' THEN
      RAISE EXCEPTION 'opening Intelligence receipt locator is outside the exact source scope' USING ERRCODE='23514';
    END IF;
    SELECT * INTO receipt_row FROM intelligence_mutation_receipts
    WHERE workspace_id=receipt_ref.workspace_id AND actor_id=receipt_ref.actor_id AND
      operation=receipt_ref.operation AND key=receipt_ref.key;
    SELECT * INTO domain_row FROM intelligence_competitors
    WHERE workspace_id=NEW.workspace_id AND id=NEW.resource_id;
    IF receipt_row.workspace_id IS NULL OR receipt_row.state IS DISTINCT FROM 'committed' OR
       receipt_row.input_digest IS NULL OR receipt_row.expires_at<=now() OR domain_row.id IS NULL OR
       domain_row.version::text IS DISTINCT FROM NEW.source_version OR
       receipt_row.result->>'id' IS DISTINCT FROM NEW.resource_id::text OR
       receipt_row.result->>'version' IS DISTINCT FROM NEW.source_version OR
       (receipt_ref.operation='competitor.create' AND (NEW.classification<>'used' OR domain_row.archived_at IS NOT NULL OR receipt_row.result->>'outcome' IS DISTINCT FROM 'created')) OR
       (receipt_ref.operation='competitor.archive' AND (NEW.classification<>'released' OR domain_row.archived_at IS NULL OR receipt_row.result->>'outcome' IS DISTINCT FROM 'archived')) THEN
      RAISE EXCEPTION 'opening Intelligence receipt locator does not resolve to its exact current resource and operation' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.resource_kind IS NOT NULL AND NEW.resource_id IS NOT NULL AND
     (NEW.known_used_lower_bound>0 OR NEW.known_held_lower_bound>0) AND
     EXISTS (SELECT 1 FROM billing_pilot_opening_entries e
       WHERE e.header_id=NEW.header_id AND e.workspace_id=NEW.workspace_id AND e.grant_id=NEW.grant_id AND e.meter=NEW.meter
         AND e.resource_kind=NEW.resource_kind AND e.resource_id=NEW.resource_id
         AND (e.known_used_lower_bound>0 OR e.known_held_lower_bound>0)) THEN
    RAISE EXCEPTION 'opening manifest duplicates confirmed logical occupancy' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM billing_pilot_opening_meter_snapshots
    WHERE header_id=NEW.header_id AND workspace_id=NEW.workspace_id AND grant_id=NEW.grant_id AND meter=NEW.meter) THEN
    RAISE EXCEPTION 'opening entry has no matching tenant snapshot' USING ERRCODE='23514';
  END IF;
  IF NEW.source_kind='advertising_campaign' OR NEW.meter='advertising.campaigns' THEN
    RETURN public.billing_pilot_validate_advertising_opening_entry(NEW::billing_pilot_opening_entries);
  END IF;
  RETURN NEW;
END;
$$;
