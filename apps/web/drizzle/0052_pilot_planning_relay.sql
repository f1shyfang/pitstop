ALTER TABLE planning_requests
  ADD COLUMN pilot_protocol text,
  ADD COLUMN pilot_operation_id uuid,
  ADD COLUMN pilot_birth_transaction_id bigint,
  ADD COLUMN pilot_request_key uuid,
  ADD COLUMN pilot_request_digest text,
  ADD CONSTRAINT planning_requests_pilot_tuple_ck CHECK ((
    (pilot_protocol IS NULL AND pilot_operation_id IS NULL AND pilot_birth_transaction_id IS NULL AND pilot_request_key IS NULL AND pilot_request_digest IS NULL)
    OR (pilot_protocol='pilot_planning_relay_v1' AND pilot_birth_transaction_id IS NOT NULL
      AND pilot_request_key IS NOT NULL AND pilot_request_digest IS NOT NULL
      AND pilot_request_digest~'^[0-9a-f]{64}$' AND pilot_request_digest=input_hash)
  ) IS TRUE);
--> statement-breakpoint
CREATE UNIQUE INDEX planning_requests_pilot_original_key_uq ON planning_requests(workspace_id,actor_id,pilot_request_key);
--> statement-breakpoint
CREATE TABLE planning_pilot_relay_operations (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  request_id uuid NOT NULL,
  message_id uuid NOT NULL,
  actor_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  actor_session_hash text NOT NULL,
  session_key_ref text NOT NULL,
  attempt_id uuid NOT NULL,
  preparation_id uuid NOT NULL,
  command_kind text NOT NULL,
  command_key uuid NOT NULL,
  command_digest text NOT NULL,
  attempt_ordinal integer NOT NULL,
  previous_operation_id uuid,
  request_input_hash text NOT NULL,
  prompt_text text NOT NULL,
  prompt_sha256 text NOT NULL,
  history_message_ids uuid[] NOT NULL,
  gateway_configuration_hash text NOT NULL,
  configured_model text NOT NULL,
  grant_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  policy_hash text NOT NULL,
  intent_canonical text NOT NULL,
  intent_hash text NOT NULL,
  audit_event_id uuid NOT NULL REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
  original_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  creation_transaction_id bigint NOT NULL,
  CONSTRAINT planning_pilot_relay_operations_pk PRIMARY KEY(id,workspace_id),
  CONSTRAINT planning_pilot_relay_operations_request_fk FOREIGN KEY(request_id,workspace_id)
    REFERENCES planning_requests(id,workspace_id) ON DELETE RESTRICT,
  CONSTRAINT planning_pilot_relay_operations_message_fk FOREIGN KEY(message_id,workspace_id)
    REFERENCES planning_messages(id,workspace_id) ON DELETE RESTRICT,
  CONSTRAINT planning_pilot_relay_operations_previous_fk FOREIGN KEY(previous_operation_id,workspace_id)
    REFERENCES planning_pilot_relay_operations(id,workspace_id) ON DELETE RESTRICT,
  CONSTRAINT planning_pilot_relay_operations_reservation_fk FOREIGN KEY(reservation_id,workspace_id,grant_id)
    REFERENCES billing_pilot_reservations(id,workspace_id,grant_id) ON DELETE RESTRICT,
  CONSTRAINT planning_pilot_relay_operations_ordinal_uq UNIQUE(workspace_id,request_id,attempt_ordinal),
  CONSTRAINT planning_pilot_relay_operations_attempt_uq UNIQUE(workspace_id,attempt_id),
  CONSTRAINT planning_pilot_relay_operations_preparation_uq UNIQUE(preparation_id),
  CONSTRAINT planning_pilot_relay_operations_command_uq UNIQUE(workspace_id,request_id,command_kind,command_key),
  CONSTRAINT planning_pilot_relay_operations_reservation_uq UNIQUE(reservation_id),
  CONSTRAINT planning_pilot_relay_operations_request_identity_uq UNIQUE(id,workspace_id,request_id),
  CONSTRAINT planning_pilot_relay_operations_bounds_ck CHECK ((
    attempt_ordinal BETWEEN 1 AND 3
    AND (previous_operation_id IS NULL OR attempt_ordinal>1)
    AND command_kind IN ('send','retry') AND command_digest~'^[0-9a-f]{64}$'
    AND actor_session_hash~'^[0-9a-f]{64}$' AND session_key_ref~'^[0-9a-f]{64}$'
    AND request_input_hash~'^[0-9a-f]{64}$' AND prompt_sha256~'^[0-9a-f]{64}$'
    AND gateway_configuration_hash~'^[0-9a-f]{64}$' AND policy_hash~'^[0-9a-f]{64}$'
    AND intent_hash~'^[0-9a-f]{64}$' AND original_hash~'^[0-9a-f]{64}$'
    AND octet_length(prompt_text) BETWEEN 1 AND 262144
    AND octet_length(intent_canonical) BETWEEN 1 AND 32768
    AND cardinality(history_message_ids) BETWEEN 0 AND 20
    AND length(configured_model) BETWEEN 1 AND 120
    AND configured_model~'^[A-Za-z0-9._:/-]+$'
  ) IS TRUE)
);
--> statement-breakpoint
CREATE INDEX planning_pilot_relay_operations_workspace_created_idx
  ON planning_pilot_relay_operations(workspace_id,created_at,id);
--> statement-breakpoint
CREATE INDEX planning_pilot_relay_operations_previous_idx
  ON planning_pilot_relay_operations(previous_operation_id,workspace_id);
--> statement-breakpoint
CREATE INDEX planning_pilot_relay_operations_message_idx
  ON planning_pilot_relay_operations(message_id,workspace_id);
--> statement-breakpoint
ALTER TABLE planning_requests ADD CONSTRAINT planning_requests_pilot_operation_fk
  FOREIGN KEY(pilot_operation_id,workspace_id,id)
  REFERENCES planning_pilot_relay_operations(id,workspace_id,request_id)
  ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_original_hash(r planning_pilot_relay_operations)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT encode(digest(convert_to(jsonb_build_array(
    'planning-pilot-relay-original-v1',r.id,r.workspace_id,r.request_id,r.message_id,
    r.actor_user_id,r.actor_session_hash,r.session_key_ref,r.attempt_id,r.preparation_id,r.command_kind,r.command_key,r.command_digest,r.attempt_ordinal,
    r.previous_operation_id,r.request_input_hash,r.prompt_text,r.prompt_sha256,r.history_message_ids,
    r.gateway_configuration_hash,r.configured_model,r.grant_id,r.reservation_id,r.policy_hash,
    r.intent_canonical,r.intent_hash,r.audit_event_id
  )::text,'UTF8'),'sha256'),'hex')
$$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_guard_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.pilot_protocol IS NULL THEN
      IF NEW.pilot_operation_id IS NOT NULL OR NEW.pilot_birth_transaction_id IS NOT NULL
        OR NEW.pilot_request_key IS NOT NULL OR NEW.pilot_request_digest IS NOT NULL THEN
        RAISE EXCEPTION 'planning_pilot_original_required' USING ERRCODE='23514';
      END IF;
    ELSIF NEW.pilot_protocol='pilot_planning_relay_v1' THEN
      NEW.pilot_birth_transaction_id:=txid_current();
      IF NEW.kind<>'chat' OR NEW.attempt<>1
        OR NEW.pilot_request_key IS NULL OR NEW.pilot_request_digest IS DISTINCT FROM NEW.input_hash
        OR (NEW.pilot_operation_id IS NULL AND NEW.state<>'unavailable')
        OR (NEW.pilot_operation_id IS NOT NULL AND NEW.state<>'pending')
        OR NEW.lease_token IS NOT NULL OR NEW.lease_expires_at IS NOT NULL
        OR NEW.provider_operation_id IS NOT NULL OR NEW.brand_snapshot IS NOT NULL
        OR NEW.brand_snapshot_hash IS NOT NULL OR NEW.brand_knowledge_revision IS NOT NULL THEN
        RAISE EXCEPTION 'planning_pilot_original_required' USING ERRCODE='23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'planning_pilot_original_required' USING ERRCODE='23514';
    END IF;
  ELSE
    IF NEW.pilot_protocol IS DISTINCT FROM OLD.pilot_protocol
      OR NEW.pilot_birth_transaction_id IS DISTINCT FROM OLD.pilot_birth_transaction_id
      OR NEW.pilot_request_key IS DISTINCT FROM OLD.pilot_request_key
      OR NEW.pilot_request_digest IS DISTINCT FROM OLD.pilot_request_digest THEN
      RAISE EXCEPTION 'planning_pilot_legacy_promotion_denied' USING ERRCODE='23514';
    END IF;
    IF OLD.pilot_protocol IS NULL AND NEW.pilot_operation_id IS NOT NULL THEN
      RAISE EXCEPTION 'planning_pilot_legacy_promotion_denied' USING ERRCODE='23514';
    END IF;
    -- Request retry/current-operation changes are unavailable in this first
    -- admission vertical until the exact terminal outcome guards are installed.
    IF OLD.pilot_protocol IS NOT NULL AND (
      NEW.actor_id IS DISTINCT FROM OLD.actor_id OR NEW.created_by IS DISTINCT FROM OLD.created_by
      OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.thread_id IS DISTINCT FROM OLD.thread_id
      OR NEW.audience_id IS DISTINCT FROM OLD.audience_id
      OR NEW.input_hash IS DISTINCT FROM OLD.input_hash OR NEW.brand_snapshot IS DISTINCT FROM OLD.brand_snapshot
      OR NEW.brand_snapshot_hash IS DISTINCT FROM OLD.brand_snapshot_hash
      OR NEW.brand_knowledge_revision IS DISTINCT FROM OLD.brand_knowledge_revision) THEN
      RAISE EXCEPTION 'planning_pilot_request_original_immutable' USING ERRCODE='23514';
    END IF;
    IF OLD.pilot_protocol IS NOT NULL AND NEW.input IS DISTINCT FROM OLD.input THEN
      -- Preserve the ACTUAL existing appendMessage two-statement initialization:
      -- INSERT request(intent), INSERT real message, then bind its real ID.
      -- This is not an original-proof rewrite and is allowed only during birth,
      -- before any immutable operation exists. All later changes are denied.
      IF OLD.pilot_birth_transaction_id IS DISTINCT FROM txid_current()
        OR EXISTS(SELECT 1 FROM planning_pilot_relay_operations WHERE workspace_id=NEW.workspace_id AND request_id=NEW.id)
        OR NOT EXISTS(SELECT 1 FROM planning_messages m WHERE m.workspace_id=NEW.workspace_id AND m.request_id=NEW.id
          AND m.thread_id=NEW.thread_id AND m.created_by=NEW.actor_id AND m.role='user'
          AND OLD.input=jsonb_build_object('intent',m.intent)
          AND NEW.input=jsonb_build_object('messageId',m.id::text,'intent',m.intent)) THEN
        RAISE EXCEPTION 'planning_pilot_request_original_immutable' USING ERRCODE='23514';
      END IF;
    END IF;
    IF NEW.pilot_operation_id IS DISTINCT FROM OLD.pilot_operation_id THEN
      IF NOT (OLD.pilot_protocol='pilot_planning_relay_v1' AND NEW.pilot_operation_id IS NOT NULL AND NEW.state='pending'
        AND OLD.attempt BETWEEN 1 AND 2 AND NEW.attempt=OLD.attempt+1 AND OLD.lease_token IS NULL AND NEW.lease_token IS NULL
        AND NEW.provider_operation_id IS NULL AND NEW.cancel_requested_at IS NULL
        AND ((OLD.pilot_operation_id IS NULL AND OLD.state='unavailable' AND OLD.provider_operation_id IS NULL AND OLD.cancel_requested_at IS NULL)
          OR (OLD.pilot_operation_id IS NOT NULL AND OLD.state IN ('unavailable','failed','denied')
            AND planning_pilot_relay_original_is_released(OLD.workspace_id,OLD.pilot_operation_id,OLD.id)))) THEN
        RAISE EXCEPTION 'planning_pilot_retry_original_required' USING ERRCODE='23514';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER planning_requests_pilot_insert_guard BEFORE INSERT ON planning_requests
  FOR EACH ROW EXECUTE FUNCTION planning_pilot_relay_guard_request();
--> statement-breakpoint
CREATE TRIGGER planning_requests_pilot_update_guard BEFORE UPDATE ON planning_requests
  FOR EACH ROW EXECUTE FUNCTION planning_pilot_relay_guard_request();
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_guard_original() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q planning_requests; m planning_messages; doc jsonb; h record; n integer:=0;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'planning_pilot_original_immutable' USING ERRCODE='55000';
  END IF;
  -- Match actual admission lock order. VOLATILE trigger SQL sees current state
  -- after the workspace lock wait.
  PERFORM id FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  SELECT * INTO q FROM planning_requests WHERE id=NEW.request_id AND workspace_id=NEW.workspace_id FOR UPDATE;
  SELECT * INTO m FROM planning_messages WHERE id=NEW.message_id AND workspace_id=NEW.workspace_id;
  IF q.id IS NULL OR m.id IS NULL OR q.pilot_protocol IS DISTINCT FROM 'pilot_planning_relay_v1'
    OR q.pilot_operation_id IS DISTINCT FROM NEW.id OR q.pilot_birth_transaction_id IS NULL
    OR q.actor_id<>NEW.actor_user_id OR q.created_by<>NEW.actor_user_id OR q.kind<>'chat'
    OR q.state<>'pending' OR q.attempt<>NEW.attempt_ordinal
    OR q.input_hash<>NEW.request_input_hash OR q.input IS DISTINCT FROM jsonb_build_object('messageId',m.id::text,'intent',m.intent)
    OR q.lease_token IS NOT NULL OR q.provider_operation_id IS NOT NULL
    OR m.request_id IS DISTINCT FROM q.id OR m.thread_id IS DISTINCT FROM q.thread_id
    OR m.role<>'user' OR m.created_by<>NEW.actor_user_id
    OR NOT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=NEW.workspace_id AND user_id=NEW.actor_user_id)
    OR NOT EXISTS(SELECT 1 FROM identity_audit_events a WHERE a.id=NEW.audit_event_id AND a.workspace_id=NEW.workspace_id
      AND a.actor_user_id=NEW.actor_user_id AND a.actor_kind='user' AND a.action='planning.relay.pilot_admitted'
      AND a.target_type='request' AND a.target_id=NEW.request_id::text AND a.metadata=jsonb_build_object('ordinal',NEW.attempt_ordinal)
      AND a.xmin::text::bigint=(txid_current()%4294967296)) THEN
    RAISE EXCEPTION 'planning_pilot_original_required' USING ERRCODE='23514';
  END IF;
  IF NEW.previous_operation_id IS NOT NULL THEN
    IF NEW.command_kind<>'retry' OR NOT EXISTS(SELECT 1 FROM planning_pilot_relay_operations p WHERE p.workspace_id=NEW.workspace_id
      AND p.id=NEW.previous_operation_id AND p.request_id=NEW.request_id AND p.actor_user_id=NEW.actor_user_id AND p.attempt_ordinal=NEW.attempt_ordinal-1
      AND planning_pilot_relay_original_is_released(p.workspace_id,p.id,p.request_id)) THEN
      RAISE EXCEPTION 'planning_pilot_retry_parent_required' USING ERRCODE='23514'; END IF;
  ELSIF EXISTS(SELECT 1 FROM planning_pilot_relay_operations p WHERE p.workspace_id=NEW.workspace_id AND p.request_id=NEW.request_id) THEN
    RAISE EXCEPTION 'planning_pilot_retry_parent_required' USING ERRCODE='23514';
  END IF;
  IF (NEW.command_kind='send' AND (q.attempt<>1 OR NEW.command_key<>q.pilot_request_key OR NEW.command_digest<>q.pilot_request_digest))
    OR (NEW.command_kind='retry' AND q.attempt<2)
    OR NOT EXISTS(SELECT 1 FROM planning_idempotency i WHERE i.workspace_id=NEW.workspace_id
      AND i.actor_id=NEW.actor_user_id AND i.key=NEW.command_key AND i.input_hash=NEW.command_digest
      AND i.operation=CASE NEW.command_kind WHEN 'send' THEN 'thread.'||q.thread_id::text||'.message.create'
        ELSE 'request.'||q.id::text||'.retry' END) THEN
    RAISE EXCEPTION 'planning_pilot_original_command_required' USING ERRCODE='23514';
  END IF;
  doc:=NEW.prompt_text::jsonb;
  IF jsonb_typeof(doc) IS DISTINCT FROM 'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(doc) k) IS DISTINCT FROM ARRAY['context','history','protocol','system','user']::text[]
    OR doc->>'protocol' IS DISTINCT FROM 'slowlane-guido-full-prompt-v1'
    OR jsonb_typeof(doc->'system') IS DISTINCT FROM 'string' OR length(doc->>'system') NOT BETWEEN 1 AND 16000
    OR doc->>'user' IS DISTINCT FROM m.text OR doc->'context' IS DISTINCT FROM '[]'::jsonb
    OR jsonb_typeof(doc->'history') IS DISTINCT FROM 'array'
    OR jsonb_array_length(doc->'history')<>cardinality(NEW.history_message_ids)
    OR NEW.prompt_sha256<>encode(digest(convert_to(NEW.prompt_text,'UTF8'),'sha256'),'hex')
    OR NEW.intent_hash<>encode(digest(convert_to(NEW.intent_canonical,'UTF8'),'sha256'),'hex')
    OR NEW.intent_canonical::jsonb IS DISTINCT FROM (jsonb_build_object(
      'protocol','pilot_planning_relay_v1','workspaceId',NEW.workspace_id,'actorId',NEW.actor_user_id,
      'operationId',NEW.id,'requestId',NEW.request_id,'attemptId',NEW.attempt_id,'preparationId',NEW.preparation_id,
      'commandKind',NEW.command_kind,'commandKey',NEW.command_key,'commandDigest',NEW.command_digest,'attemptOrdinal',NEW.attempt_ordinal,
      'inputHash',NEW.request_input_hash,'promptSha256',NEW.prompt_sha256,
      'gatewayConfigurationHash',NEW.gateway_configuration_hash,'model',NEW.configured_model)
      || CASE WHEN NEW.previous_operation_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('previousOperationId',NEW.previous_operation_id) END) THEN
    RAISE EXCEPTION 'planning_pilot_prompt_binding_required' USING ERRCODE='23514';
  END IF;
  FOR h IN SELECT p.*,u.ordinality FROM unnest(NEW.history_message_ids) WITH ORDINALITY u(id,ordinality)
    JOIN planning_messages p ON p.id=u.id AND p.workspace_id=NEW.workspace_id ORDER BY u.ordinality LOOP
    IF h.thread_id<>m.thread_id OR h.sequence>=m.sequence OR h.role NOT IN ('user','assistant')
      OR doc->'history'->n IS DISTINCT FROM jsonb_build_object('role',h.role,'text',h.text)
      OR (n>0 AND h.sequence<=(SELECT sequence FROM planning_messages WHERE workspace_id=NEW.workspace_id AND id=NEW.history_message_ids[n])) THEN
      RAISE EXCEPTION 'planning_pilot_history_binding_required' USING ERRCODE='23514';
    END IF;
    n:=n+1;
  END LOOP;
  IF n<>cardinality(NEW.history_message_ids) THEN
    RAISE EXCEPTION 'planning_pilot_history_binding_required' USING ERRCODE='23514';
  END IF;
  NEW.creation_transaction_id:=txid_current();
  NEW.created_at:=clock_timestamp();
  NEW.original_hash:=planning_pilot_relay_original_hash(NEW);
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER planning_pilot_relay_operations_insert_guard BEFORE INSERT ON planning_pilot_relay_operations
  FOR EACH ROW EXECUTE FUNCTION planning_pilot_relay_guard_original();
--> statement-breakpoint
CREATE TRIGGER planning_pilot_relay_operations_immutable BEFORE UPDATE OR DELETE ON planning_pilot_relay_operations
  FOR EACH ROW EXECUTE FUNCTION planning_pilot_relay_guard_original();
--> statement-breakpoint
CREATE TRIGGER planning_pilot_relay_operations_no_truncate BEFORE TRUNCATE ON planning_pilot_relay_operations
  FOR EACH STATEMENT EXECUTE FUNCTION planning_pilot_relay_guard_original();
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_assert_original_bound() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q planning_requests; o planning_pilot_relay_operations; r billing_pilot_reservations; l billing_pilot_reservation_lines;
BEGIN
  SELECT * INTO q FROM planning_requests WHERE workspace_id=NEW.workspace_id AND id=NEW.id;
  IF q.pilot_protocol IS NULL THEN RETURN NULL; END IF;
  IF q.pilot_operation_id IS NULL THEN
    IF q.state NOT IN ('unavailable','cancelled') OR EXISTS(SELECT 1 FROM planning_pilot_relay_operations WHERE workspace_id=q.workspace_id AND request_id=q.id) THEN
      RAISE EXCEPTION 'planning_pilot_unfunded_state_required' USING ERRCODE='23514';
    END IF;
    RETURN NULL;
  END IF;
  IF TG_OP='UPDATE' AND OLD.pilot_operation_id IS NOT DISTINCT FROM NEW.pilot_operation_id THEN RETURN NULL; END IF;
  SELECT * INTO o FROM planning_pilot_relay_operations WHERE workspace_id=q.workspace_id AND id=q.pilot_operation_id;
  SELECT * INTO r FROM billing_pilot_reservations WHERE workspace_id=q.workspace_id AND id=o.reservation_id;
  SELECT * INTO l FROM billing_pilot_reservation_lines WHERE reservation_id=r.id AND meter='planning.relay';
  IF o.id IS NULL OR o.request_id<>q.id OR o.original_hash<>planning_pilot_relay_original_hash(o)
    OR r.id IS NULL OR r.producer<>'planning' OR r.operation_id<>o.id OR r.job_or_resource_id<>q.id::text
    OR r.grant_id<>o.grant_id OR r.policy_hash<>o.policy_hash OR r.intent_hash<>o.intent_hash
    OR r.intent_json IS DISTINCT FROM o.intent_canonical::jsonb
    OR r.state<>'held' OR l.reservation_id IS NULL OR l.workspace_id<>q.workspace_id
    OR l.requested<>1 OR l.held<>1 OR l.committed<>0 OR l.released<>0 OR l.approved_growth<>0
    OR (SELECT count(*) FROM billing_pilot_reservation_lines WHERE reservation_id=r.id)<>1 THEN
    RAISE EXCEPTION 'planning_pilot_reservation_binding_required' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
-- New originals must commit bound. Unavailable future Pilot requests carry no
-- hold; only their explicit first admission may change NULL to a real operation.
-- Unchanged-operation terminal UPDATE never reimposes a held-line requirement.
CREATE CONSTRAINT TRIGGER planning_requests_pilot_bound AFTER INSERT OR UPDATE ON planning_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION planning_pilot_relay_assert_original_bound();

--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_keep_original_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='TRUNCATE' THEN
    IF EXISTS(SELECT 1 FROM planning_requests WHERE pilot_protocol IS NOT NULL) THEN
      RAISE EXCEPTION 'planning_pilot_original_request_retained' USING ERRCODE='55000';
    END IF;
    RETURN NULL;
  END IF;
  IF OLD.pilot_protocol IS NOT NULL THEN
    RAISE EXCEPTION 'planning_pilot_original_request_retained' USING ERRCODE='55000';
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER planning_requests_pilot_keep_original BEFORE DELETE ON planning_requests
  FOR EACH ROW EXECUTE FUNCTION planning_pilot_relay_keep_original_request();
--> statement-breakpoint
CREATE TRIGGER planning_requests_pilot_keep_all_originals BEFORE TRUNCATE ON planning_requests
  FOR EACH STATEMENT EXECUTE FUNCTION planning_pilot_relay_keep_original_request();
--> statement-breakpoint
CREATE TABLE planning_pilot_relay_effects (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  lease_token uuid NOT NULL,
  kind text NOT NULL,
  observer_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
  prepare_effect_id uuid,
  prepared_observation_id uuid,
  original_hash text NOT NULL,
  gateway_configuration_hash text NOT NULL,
  capability_body_canonical text NOT NULL,
  capability_version text NOT NULL,
  original_deadline_at timestamptz NOT NULL,
  request_deadline_at timestamptz NOT NULL,
  audit_event_id uuid NOT NULL REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
  effect_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  creation_transaction_id bigint NOT NULL,
  CONSTRAINT planning_pilot_relay_effects_pk PRIMARY KEY(id,workspace_id),
  CONSTRAINT planning_pilot_relay_effects_operation_fk FOREIGN KEY(operation_id,workspace_id)
    REFERENCES planning_pilot_relay_operations(id,workspace_id) ON DELETE RESTRICT,
  CONSTRAINT planning_pilot_relay_effects_attempt_fk FOREIGN KEY(attempt_id,workspace_id)
    REFERENCES planning_request_attempts(id,workspace_id) ON DELETE RESTRICT,
  CONSTRAINT planning_pilot_relay_effects_parent_fk FOREIGN KEY(prepare_effect_id,workspace_id,operation_id)
    REFERENCES planning_pilot_relay_effects(id,workspace_id,operation_id) ON DELETE RESTRICT,
  CONSTRAINT planning_pilot_relay_effects_identity_uq UNIQUE(id,workspace_id,operation_id),
  CONSTRAINT planning_pilot_relay_effects_bounds_ck CHECK ((
    kind IN ('prepare','execute','reconcile','seal')
    AND (observer_user_id IS NULL OR kind IN ('reconcile','seal'))
    AND original_hash~'^[0-9a-f]{64}$' AND gateway_configuration_hash~'^[0-9a-f]{64}$'
    AND capability_version~'^[0-9a-f]{64}$' AND effect_hash~'^[0-9a-f]{64}$'
    AND octet_length(capability_body_canonical) BETWEEN 1 AND 16384
    AND ((kind='prepare' AND prepare_effect_id IS NULL AND prepared_observation_id IS NULL)
      OR (kind='execute' AND prepare_effect_id IS NOT NULL AND prepared_observation_id IS NOT NULL)
      OR (kind IN ('reconcile','seal') AND prepare_effect_id IS NOT NULL AND prepared_observation_id IS NULL))
  ) IS TRUE)
);
--> statement-breakpoint
CREATE UNIQUE INDEX planning_pilot_relay_effects_one_prepare_uq ON planning_pilot_relay_effects(operation_id,workspace_id) WHERE kind='prepare';
--> statement-breakpoint
CREATE UNIQUE INDEX planning_pilot_relay_effects_one_execute_uq ON planning_pilot_relay_effects(operation_id,workspace_id) WHERE kind='execute';
--> statement-breakpoint
CREATE INDEX planning_pilot_relay_effects_attempt_idx ON planning_pilot_relay_effects(attempt_id,workspace_id);
--> statement-breakpoint
CREATE INDEX planning_pilot_relay_effects_observer_idx ON planning_pilot_relay_effects(observer_user_id);
--> statement-breakpoint
CREATE INDEX planning_pilot_relay_effects_prepare_idx ON planning_pilot_relay_effects(prepare_effect_id,workspace_id,operation_id);
--> statement-breakpoint
CREATE TABLE planning_pilot_relay_observations (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  source_effect_id uuid,
  source_effect_hash text,
  kind text NOT NULL,
  http_invoked boolean NOT NULL,
  facts jsonb,
  preparation_body_canonical text,
  status_body_canonical text,
  facts_hash text,
  audit_event_id uuid NOT NULL REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
  observation_hash text NOT NULL,
  producer_version integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  creation_transaction_id bigint NOT NULL,
  CONSTRAINT planning_pilot_relay_observations_pk PRIMARY KEY(id,workspace_id),
  CONSTRAINT planning_pilot_relay_observations_identity_uq UNIQUE(id,workspace_id,operation_id),
  CONSTRAINT planning_pilot_relay_observations_version_uq UNIQUE(workspace_id,operation_id,producer_version),
  CONSTRAINT planning_pilot_relay_observations_operation_fk FOREIGN KEY(operation_id,workspace_id)
    REFERENCES planning_pilot_relay_operations(id,workspace_id) ON DELETE RESTRICT,
  CONSTRAINT planning_pilot_relay_observations_effect_fk FOREIGN KEY(source_effect_id,workspace_id,operation_id)
    REFERENCES planning_pilot_relay_effects(id,workspace_id,operation_id) ON DELETE RESTRICT,
  CONSTRAINT planning_pilot_relay_observations_bounds_ck CHECK ((
    producer_version>0 AND observation_hash~'^[0-9a-f]{64}$'
    AND ((source_effect_id IS NULL AND source_effect_hash IS NULL AND kind='local_no_execution')
      OR (source_effect_id IS NOT NULL AND source_effect_hash~'^[0-9a-f]{64}$'))
    AND ((kind='transport_unknown' AND http_invoked AND source_effect_id IS NOT NULL AND facts IS NULL
        AND preparation_body_canonical IS NULL AND status_body_canonical IS NULL AND facts_hash IS NULL)
      OR (kind='local_no_execution' AND NOT http_invoked AND facts IS NULL
        AND preparation_body_canonical IS NULL AND status_body_canonical IS NULL AND facts_hash IS NULL)
      OR (kind='prepared' AND http_invoked AND source_effect_id IS NOT NULL AND jsonb_typeof(facts)='object'
        AND preparation_body_canonical IS NOT NULL AND status_body_canonical IS NULL AND facts_hash~'^[0-9a-f]{64}$')
      OR (kind='status' AND http_invoked AND source_effect_id IS NOT NULL AND jsonb_typeof(facts)='object'
        AND preparation_body_canonical IS NOT NULL AND status_body_canonical IS NOT NULL AND facts_hash~'^[0-9a-f]{64}$'))
    AND (facts IS NULL OR octet_length(facts::text)<=131072)
    AND (preparation_body_canonical IS NULL OR octet_length(preparation_body_canonical) BETWEEN 1 AND 32768)
    AND (status_body_canonical IS NULL OR octet_length(status_body_canonical) BETWEEN 1 AND 131072)
  ) IS TRUE)
);
--> statement-breakpoint
-- A timed-out invocation may later yield ONE real original response. Preserve
-- both facts: unknown is not an immutable claim that no response can ever arrive.
CREATE UNIQUE INDEX planning_pilot_relay_observations_one_unknown_uq ON planning_pilot_relay_observations(source_effect_id,workspace_id) WHERE kind='transport_unknown';
--> statement-breakpoint
CREATE UNIQUE INDEX planning_pilot_relay_observations_one_response_uq ON planning_pilot_relay_observations(source_effect_id,workspace_id) WHERE kind IN ('prepared','status');
--> statement-breakpoint
CREATE UNIQUE INDEX planning_pilot_relay_observations_one_local_effect_uq ON planning_pilot_relay_observations(source_effect_id,workspace_id) WHERE kind='local_no_execution' AND source_effect_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX planning_pilot_relay_observations_one_local_original_uq ON planning_pilot_relay_observations(operation_id,workspace_id) WHERE kind='local_no_execution' AND source_effect_id IS NULL;
--> statement-breakpoint
CREATE INDEX planning_pilot_relay_observations_operation_idx ON planning_pilot_relay_observations(operation_id,workspace_id,created_at,id);
--> statement-breakpoint
ALTER TABLE planning_pilot_relay_effects ADD CONSTRAINT planning_pilot_relay_effects_observation_fk
  FOREIGN KEY(prepared_observation_id,workspace_id,operation_id)
  REFERENCES planning_pilot_relay_observations(id,workspace_id,operation_id) ON DELETE RESTRICT;
--> statement-breakpoint
CREATE INDEX planning_pilot_relay_effects_observation_idx ON planning_pilot_relay_effects(prepared_observation_id,workspace_id,operation_id);
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_exact_keys(value jsonb,expected text[])
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT jsonb_typeof(value)='object' AND
    (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(value) k)
      IS NOT DISTINCT FROM (SELECT array_agg(k ORDER BY k) FROM unnest(expected) k)
$$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_original_json(o planning_pilot_relay_operations)
RETURNS jsonb LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT jsonb_build_object('workspaceId',o.workspace_id,'requestId',o.request_id,'operationId',o.id,
    'attemptId',o.attempt_id,'preparationId',o.preparation_id,'attemptOrdinal',o.attempt_ordinal,'requestInputHash',o.request_input_hash)
$$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_execution_capability_ok(doc jsonb,o planning_pilot_relay_operations)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT (jsonb_typeof(doc)='object' AND
    doc-ARRAY['model','modelVersion','tokenizer']::text[] = '{
      "protocol":"planning_relay_prepared_v1","promptFormat":"slowlane-guido-full-prompt-v1",
      "maximumInputTokens":8192,"maximumOutputTokens":2048,"maximumCompletions":1,
      "preparationExecutesCompletion":false,"singleUsePreparation":true,
      "preparedExecutionProtocol":"slowlane-relay-single-use-v1","callerPreallocatedPreparation":true,
      "originalKeyCoalescing":true,"permanentNoExecutionSeal":true,"originalStatus":true,
      "maximumProviderInvocations":1,"fullModelRenderingCounted":true,
      "overLimitPermanentSeal":true,"originalSealBeforePreparation":true}'::jsonb
    AND doc->>'model'=o.configured_model AND jsonb_typeof(doc->'modelVersion')='string'
    AND length(doc->>'modelVersion') BETWEEN 1 AND 120
    AND doc->'tokenizer' IN ('{"implementation":"tiktoken","version":"0.12.0","encoding":"o200k_base"}'::jsonb,
      '{"implementation":"tiktoken","version":"0.12.0","encoding":"cl100k_base"}'::jsonb)) IS TRUE
$$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_effect_hash(e planning_pilot_relay_effects)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT encode(digest(convert_to((jsonb_build_array('planning-pilot-relay-effect-v1',e.id,e.workspace_id,e.operation_id,
    e.attempt_id,e.lease_token,e.kind,e.prepare_effect_id,e.prepared_observation_id,e.original_hash,e.gateway_configuration_hash,
    e.capability_body_canonical,e.capability_version,
    floor(extract(epoch FROM e.original_deadline_at)*1000000)::bigint,
    floor(extract(epoch FROM e.request_deadline_at)*1000000)::bigint,e.audit_event_id)
    || CASE WHEN e.observer_user_id IS NULL THEN '[]'::jsonb ELSE jsonb_build_array('current-owner-read-v1',e.observer_user_id) END)::text,'UTF8'),'sha256'),'hex')
$$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_observation_hash(r planning_pilot_relay_observations)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT encode(digest(convert_to(jsonb_build_array('planning-pilot-relay-observation-v1',r.id,r.workspace_id,r.operation_id,
    r.source_effect_id,r.source_effect_hash,r.kind,r.http_invoked,r.facts,r.preparation_body_canonical,r.status_body_canonical,
    r.facts_hash,r.audit_event_id,r.producer_version)::text,'UTF8'),'sha256'),'hex')
$$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_guard_effect() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o planning_pilot_relay_operations; q planning_requests; a planning_request_attempts;
  parent planning_pilot_relay_effects; observed planning_pilot_relay_observations; at_now timestamptz; cap jsonb; p jsonb;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'planning_pilot_effect_immutable' USING ERRCODE='55000'; END IF;
  PERFORM id FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  SELECT r.* INTO q FROM planning_requests r JOIN planning_pilot_relay_operations original
    ON original.workspace_id=r.workspace_id AND original.request_id=r.id
    WHERE original.workspace_id=NEW.workspace_id AND original.id=NEW.operation_id FOR UPDATE OF r;
  SELECT * INTO o FROM planning_pilot_relay_operations WHERE workspace_id=NEW.workspace_id AND id=NEW.operation_id FOR UPDATE;
  SELECT * INTO a FROM planning_request_attempts WHERE workspace_id=NEW.workspace_id AND id=NEW.attempt_id FOR UPDATE;
  at_now:=clock_timestamp();
  IF o.id IS NULL OR q.id IS NULL OR a.id IS NULL OR q.pilot_protocol IS DISTINCT FROM 'pilot_planning_relay_v1'
    OR q.pilot_operation_id IS DISTINCT FROM o.id OR q.state IS DISTINCT FROM 'running'
    OR q.attempt IS DISTINCT FROM o.attempt_ordinal OR q.actor_id IS DISTINCT FROM o.actor_user_id
    OR q.lease_token IS DISTINCT FROM NEW.lease_token OR q.lease_expires_at<=at_now OR q.updated_at>at_now
    OR NEW.request_deadline_at<=at_now OR NEW.request_deadline_at>at_now+interval '60 seconds'
    OR NEW.request_deadline_at>q.lease_expires_at
    OR a.id IS DISTINCT FROM o.attempt_id OR a.request_id IS DISTINCT FROM o.request_id OR a.ordinal IS DISTINCT FROM o.attempt_ordinal
    OR a.billing_reservation_id IS DISTINCT FROM o.reservation_id::text
    OR o.original_hash IS DISTINCT FROM planning_pilot_relay_original_hash(o)
    OR NEW.original_hash IS DISTINCT FROM o.original_hash OR NEW.gateway_configuration_hash IS DISTINCT FROM o.gateway_configuration_hash
    OR (NEW.observer_user_id IS NULL AND NOT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=o.workspace_id AND user_id=o.actor_user_id))
    OR (NEW.observer_user_id IS NOT NULL AND (NEW.kind NOT IN ('reconcile','seal')
      OR NOT EXISTS(SELECT 1 FROM identity_workspaces w JOIN identity_memberships m ON m.workspace_id=w.id AND m.user_id=w.owner_user_id
        WHERE w.id=o.workspace_id AND w.owner_user_id=NEW.observer_user_id)))
    OR (NEW.kind IN ('prepare','execute') AND NOT EXISTS(SELECT 1 FROM billing_pilot_grants WHERE workspace_id=o.workspace_id AND id=o.grant_id AND state='active' AND policy_hash=o.policy_hash))
    OR NOT EXISTS(SELECT 1 FROM billing_pilot_reservations r JOIN billing_pilot_reservation_lines l ON l.reservation_id=r.id
      WHERE r.workspace_id=o.workspace_id AND r.id=o.reservation_id AND r.operation_id=o.id AND r.state='held'
        AND l.meter='planning.relay' AND l.requested=1 AND l.held=1 AND l.committed=0 AND l.released=0)
    OR EXISTS(SELECT 1 FROM planning_pilot_relay_observations WHERE workspace_id=o.workspace_id AND operation_id=o.id AND kind='local_no_execution')
    OR NOT EXISTS(SELECT 1 FROM identity_audit_events WHERE id=NEW.audit_event_id AND workspace_id=o.workspace_id
      AND ((NEW.observer_user_id IS NULL AND actor_kind='system' AND actor_user_id IS NULL AND action='planning.relay.pilot_effect')
        OR (NEW.observer_user_id IS NOT NULL AND actor_kind='user' AND actor_user_id=NEW.observer_user_id AND action='planning.relay.pilot_owner_effect'
          AND xmin::text::bigint=(txid_current()%4294967296)))
      AND target_type='request' AND target_id=o.request_id::text AND metadata=jsonb_build_object('kind',NEW.kind)
      AND xmin::text::bigint=(txid_current()%4294967296)) THEN
    RAISE EXCEPTION 'planning_pilot_effect_original_required' USING ERRCODE='23514';
  END IF;
  cap:=NEW.capability_body_canonical::jsonb;
  IF planning_pilot_relay_execution_capability_ok(cap,o) IS DISTINCT FROM true
    OR NEW.capability_version<>encode(digest(convert_to(NEW.capability_body_canonical,'UTF8'),'sha256'),'hex') THEN
    RAISE EXCEPTION 'planning_pilot_execution_profile_required' USING ERRCODE='23514';
  END IF;
  IF NEW.kind='prepare' THEN
    IF NEW.original_deadline_at IS DISTINCT FROM NEW.request_deadline_at OR q.cancel_requested_at IS NOT NULL
      OR a.lease_token IS DISTINCT FROM q.lease_token OR a.phase IS DISTINCT FROM 'prepared'
      OR a.settlement_state IS DISTINCT FROM 'reserved' THEN
      RAISE EXCEPTION 'planning_pilot_prepare_original_required' USING ERRCODE='23514';
    END IF;
  ELSE
    SELECT * INTO parent FROM planning_pilot_relay_effects
      WHERE workspace_id=o.workspace_id AND id=NEW.prepare_effect_id AND operation_id=o.id;
    IF parent.id IS NULL OR parent.kind<>'prepare' OR parent.effect_hash<>planning_pilot_relay_effect_hash(parent)
      OR parent.original_deadline_at IS DISTINCT FROM NEW.original_deadline_at
      OR parent.capability_body_canonical IS DISTINCT FROM NEW.capability_body_canonical
      OR parent.capability_version IS DISTINCT FROM NEW.capability_version THEN
      RAISE EXCEPTION 'planning_pilot_prepare_parent_required' USING ERRCODE='23514';
    END IF;
    IF NEW.kind='execute' THEN
      SELECT * INTO observed FROM planning_pilot_relay_observations
        WHERE workspace_id=o.workspace_id AND id=NEW.prepared_observation_id AND operation_id=o.id;
      p:=observed.facts->'preparation';
      IF q.cancel_requested_at IS NOT NULL OR a.lease_token IS DISTINCT FROM q.lease_token
        OR a.phase IS DISTINCT FROM 'prepared' OR a.settlement_state IS DISTINCT FROM 'reserved'
        OR NEW.request_deadline_at>NEW.original_deadline_at OR NEW.original_deadline_at<=at_now
        OR observed.id IS NULL OR observed.kind IS DISTINCT FROM 'prepared' OR observed.source_effect_id IS DISTINCT FROM parent.id
        OR observed.observation_hash<>planning_pilot_relay_observation_hash(observed)
        OR (p->>'createdAt')::timestamptz>at_now OR (p->>'expiresAt')::timestamptz<=at_now
        OR (p->>'expiresAt')::timestamptz>NEW.original_deadline_at THEN
        RAISE EXCEPTION 'planning_pilot_execute_original_required' USING ERRCODE='23514';
      END IF;
    END IF;
  END IF;
  NEW.creation_transaction_id:=txid_current(); NEW.created_at:=at_now;
  NEW.effect_hash:=planning_pilot_relay_effect_hash(NEW); RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER planning_pilot_relay_effects_insert_guard BEFORE INSERT ON planning_pilot_relay_effects
  FOR EACH ROW EXECUTE FUNCTION planning_pilot_relay_guard_effect();
--> statement-breakpoint
CREATE TRIGGER planning_pilot_relay_effects_immutable BEFORE UPDATE OR DELETE ON planning_pilot_relay_effects
  FOR EACH ROW EXECUTE FUNCTION planning_pilot_relay_guard_effect();
--> statement-breakpoint
CREATE TRIGGER planning_pilot_relay_effects_no_truncate BEFORE TRUNCATE ON planning_pilot_relay_effects
  FOR EACH STATEMENT EXECUTE FUNCTION planning_pilot_relay_guard_effect();
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_preparation_facts_ok(p jsonb,body text,o planning_pilot_relay_operations,e planning_pilot_relay_effects)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE cap jsonb:=e.capability_body_canonical::jsonb; n numeric;
BEGIN
  IF planning_pilot_relay_exact_keys(p,ARRAY['protocol','preparationId','original','capabilityVersion','model','modelVersion','tokenizer',
      'promptFormat','promptSha256','inputTokens','maximumOutputTokens','maximumCompletions','createdAt','expiresAt','preparationHash']) IS DISTINCT FROM true
    OR p-'preparationHash' IS DISTINCT FROM body::jsonb
    OR p->>'preparationHash' IS DISTINCT FROM encode(digest(convert_to(body,'UTF8'),'sha256'),'hex')
    OR p->>'protocol' IS DISTINCT FROM 'planning_relay_preparation_v1'
    OR p->>'preparationId' IS DISTINCT FROM o.preparation_id::text
    OR p->'original' IS DISTINCT FROM planning_pilot_relay_original_json(o)
    OR p->>'capabilityVersion' IS DISTINCT FROM e.capability_version
    OR p->>'model' IS DISTINCT FROM o.configured_model
    OR p->'modelVersion' IS DISTINCT FROM cap->'modelVersion' OR p->'tokenizer' IS DISTINCT FROM cap->'tokenizer'
    OR p->'promptFormat' IS DISTINCT FROM cap->'promptFormat'
    OR p->>'promptSha256' IS DISTINCT FROM o.prompt_sha256 OR p->'maximumOutputTokens' IS DISTINCT FROM '2048'::jsonb
    OR p->'maximumCompletions' IS DISTINCT FROM '1'::jsonb
    OR jsonb_typeof(p->'createdAt') IS DISTINCT FROM 'string' OR jsonb_typeof(p->'expiresAt') IS DISTINCT FROM 'string' THEN RETURN false; END IF;
  IF p->>'createdAt'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$'
    OR p->>'expiresAt'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$'
    OR (p->>'expiresAt')::timestamptz>e.original_deadline_at THEN RETURN false; END IF;
  IF p->'inputTokens'<>'null'::jsonb THEN
    IF jsonb_typeof(p->'inputTokens') IS DISTINCT FROM 'number' THEN RETURN false; END IF;
    n:=(p->>'inputTokens')::numeric;
    IF n<1 OR n>262144 OR floor(n)<>n THEN RETURN false; END IF;
  END IF;
  RETURN true;
END $$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_status_facts_ok(s jsonb,body text,p jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE expected text[]; state text:=s->>'state'; n numeric;
BEGIN
  expected:=ARRAY['protocol','original','preparationHash','capabilityVersion','promptSha256','model','modelVersion','inputTokens',
    'maximumOutputTokens','recordedAt','statusVersion','statusHash','state','providerInvocations','completionCount','permanentlyDisabled'];
  IF state='sealed_no_execution' THEN expected:=expected||ARRAY['sealId','reason'];
  ELSIF state='completed' THEN expected:=expected||ARRAY['completionId','startedAt','outputTokens','outputStatus','output'];
  ELSIF state='unknown' THEN expected:=expected||ARRAY['reason'];
  ELSIF state NOT IN ('prepared','running') OR state IS NULL THEN RETURN false; END IF;
  IF planning_pilot_relay_exact_keys(s,expected) IS DISTINCT FROM true
    OR s-'statusHash' IS DISTINCT FROM body::jsonb
    OR s->>'statusHash' IS DISTINCT FROM encode(digest(convert_to(body,'UTF8'),'sha256'),'hex')
    OR s->>'protocol' IS DISTINCT FROM 'planning_relay_original_status_v1'
    OR s->'original' IS DISTINCT FROM p->'original' OR s->'preparationHash' IS DISTINCT FROM p->'preparationHash'
    OR s->'capabilityVersion' IS DISTINCT FROM p->'capabilityVersion' OR s->'promptSha256' IS DISTINCT FROM p->'promptSha256'
    OR s->'model' IS DISTINCT FROM p->'model' OR s->'modelVersion' IS DISTINCT FROM p->'modelVersion'
    OR s->'inputTokens' IS DISTINCT FROM p->'inputTokens' OR s->'maximumOutputTokens' IS DISTINCT FROM '2048'::jsonb
    OR jsonb_typeof(s->'recordedAt') IS DISTINCT FROM 'string' OR jsonb_typeof(s->'statusVersion') IS DISTINCT FROM 'number' THEN RETURN false; END IF;
  PERFORM (s->>'recordedAt')::timestamptz;
  n:=(s->>'statusVersion')::numeric; IF n<1 OR n>9007199254740991 OR floor(n)<>n THEN RETURN false; END IF;
  IF state='sealed_no_execution' THEN
    IF s->'providerInvocations' IS DISTINCT FROM '0'::jsonb OR s->'completionCount' IS DISTINCT FROM '0'::jsonb
      OR s->'permanentlyDisabled' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(s->'sealId') IS DISTINCT FROM 'string'
      OR jsonb_typeof(s->'reason') IS DISTINCT FROM 'string'
      OR s->>'reason' NOT IN ('expired_before_execution','cancelled_before_execution','input_token_limit') THEN RETURN false; END IF;
    PERFORM (s->>'sealId')::uuid;
    IF s->>'reason'='input_token_limit' AND (s->'inputTokens'='null'::jsonb OR (s->>'inputTokens')::numeric<=8192) THEN RETURN false; END IF;
    RETURN true;
  END IF;
  IF jsonb_typeof(s->'inputTokens') IS DISTINCT FROM 'number' OR (s->>'inputTokens')::numeric>8192 THEN RETURN false; END IF;
  IF state='prepared' THEN RETURN (s->'providerInvocations'='0'::jsonb AND s->'completionCount'='0'::jsonb AND s->'permanentlyDisabled'='false'::jsonb) IS TRUE;
  ELSIF state='running' THEN RETURN (s->'providerInvocations'='1'::jsonb AND s->'completionCount'='null'::jsonb AND s->'permanentlyDisabled'='false'::jsonb) IS TRUE;
  ELSIF state='unknown' THEN RETURN (s->'providerInvocations' IN ('0'::jsonb,'1'::jsonb,'null'::jsonb)
    AND s->'completionCount'='null'::jsonb AND s->'permanentlyDisabled'='false'::jsonb
    AND s->>'reason' IN ('provider_outcome_unknown','response_incomplete')) IS TRUE;
  END IF;
  IF s->'providerInvocations' IS DISTINCT FROM '1'::jsonb OR s->'completionCount' IS DISTINCT FROM '1'::jsonb
    OR s->'permanentlyDisabled' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(s->'completionId') IS DISTINCT FROM 'string'
    OR jsonb_typeof(s->'startedAt') IS DISTINCT FROM 'string' OR jsonb_typeof(s->'outputTokens') IS DISTINCT FROM 'number' THEN RETURN false; END IF;
  PERFORM (s->>'completionId')::uuid; PERFORM (s->>'startedAt')::timestamptz;
  n:=(s->>'outputTokens')::numeric; IF n<0 OR n>2048 OR floor(n)<>n THEN RETURN false; END IF;
  IF s->>'outputStatus'='invalid' THEN RETURN s->'output'='null'::jsonb;
  ELSIF s->>'outputStatus'='valid' THEN RETURN (planning_pilot_relay_exact_keys(s->'output',ARRAY['text'])
    AND jsonb_typeof(s->'output'->'text')='string' AND length(s->'output'->>'text') BETWEEN 1 AND 16000) IS TRUE; END IF;
  RETURN false;
END $$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_guard_observation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o planning_pilot_relay_operations; e planning_pilot_relay_effects; q planning_requests; p jsonb; s jsonb; at_now timestamptz;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'planning_pilot_observation_immutable' USING ERRCODE='55000'; END IF;
  PERFORM id FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  SELECT r.* INTO q FROM planning_requests r JOIN planning_pilot_relay_operations original ON original.workspace_id=r.workspace_id AND original.request_id=r.id
    WHERE original.workspace_id=NEW.workspace_id AND original.id=NEW.operation_id FOR UPDATE OF r;
  SELECT * INTO o FROM planning_pilot_relay_operations WHERE workspace_id=NEW.workspace_id AND id=NEW.operation_id FOR UPDATE;
  at_now:=clock_timestamp();
  -- Original response facts deliberately survive current lease/member/grant or
  -- configuration loss. This is append-only evidence, never new HTTP authority.
  IF o.id IS NULL OR q.id IS NULL OR o.original_hash IS DISTINCT FROM planning_pilot_relay_original_hash(o)
    OR NOT EXISTS(SELECT 1 FROM identity_audit_events WHERE workspace_id=o.workspace_id AND id=NEW.audit_event_id
      AND actor_kind='system' AND actor_user_id IS NULL AND action='planning.relay.pilot_observed'
      AND target_type='request' AND target_id=o.request_id::text AND metadata=jsonb_build_object('kind',NEW.kind)) THEN
    RAISE EXCEPTION 'planning_pilot_observation_original_required' USING ERRCODE='23514';
  END IF;
  IF NEW.source_effect_id IS NOT NULL THEN
    SELECT * INTO e FROM planning_pilot_relay_effects WHERE workspace_id=o.workspace_id AND operation_id=o.id AND id=NEW.source_effect_id;
    IF e.id IS NULL OR NEW.source_effect_hash IS DISTINCT FROM e.effect_hash OR e.effect_hash<>planning_pilot_relay_effect_hash(e) THEN
      RAISE EXCEPTION 'planning_pilot_observation_source_required' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.kind='local_no_execution' THEN
    IF NEW.http_invoked OR (NEW.source_effect_id IS NULL AND EXISTS(SELECT 1 FROM planning_pilot_relay_effects
      WHERE workspace_id=o.workspace_id AND operation_id=o.id))
      OR (NEW.source_effect_id IS NOT NULL AND (e.kind NOT IN ('prepare','execute')
        OR EXISTS(SELECT 1 FROM planning_pilot_relay_observations WHERE workspace_id=o.workspace_id AND source_effect_id=e.id AND http_invoked)
        OR EXISTS(SELECT 1 FROM planning_pilot_relay_effects WHERE workspace_id=o.workspace_id AND operation_id=o.id AND kind='execute' AND id<>e.id))) THEN
      RAISE EXCEPTION 'planning_pilot_local_zero_prefix_required' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.kind IN ('prepared','status') THEN
    p:=NEW.facts->'preparation'; s:=NEW.facts->'status';
    IF planning_pilot_relay_exact_keys(NEW.facts,CASE NEW.kind WHEN 'prepared' THEN ARRAY['preparation'] ELSE ARRAY['preparation','status'] END) IS DISTINCT FROM true
      OR planning_pilot_relay_preparation_facts_ok(p,NEW.preparation_body_canonical,o,e) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'planning_pilot_preparation_facts_required' USING ERRCODE='23514';
    END IF;
    IF NEW.kind='prepared' THEN
      IF e.kind IS DISTINCT FROM 'prepare' OR jsonb_typeof(p->'inputTokens') IS DISTINCT FROM 'number'
        OR (p->>'inputTokens')::numeric>8192 THEN
        RAISE EXCEPTION 'planning_pilot_prepared_response_required' USING ERRCODE='23514'; END IF;
    ELSIF planning_pilot_relay_status_facts_ok(s,NEW.status_body_canonical,p) IS DISTINCT FROM true
      OR (e.kind='prepare' AND s->>'state' IS DISTINCT FROM 'sealed_no_execution')
      OR (s->>'state'='completed' AND NOT EXISTS(SELECT 1 FROM planning_pilot_relay_effects
        WHERE workspace_id=o.workspace_id AND operation_id=o.id AND kind='execute')) THEN
      RAISE EXCEPTION 'planning_pilot_original_status_required' USING ERRCODE='23514';
    END IF;
    NEW.facts_hash:=encode(digest(convert_to(NEW.facts::text,'UTF8'),'sha256'),'hex');
  ELSIF NEW.kind IS DISTINCT FROM 'transport_unknown' THEN
    RAISE EXCEPTION 'planning_pilot_observation_kind_required' USING ERRCODE='23514';
  END IF;
  SELECT coalesce(max(producer_version),0)+1 INTO NEW.producer_version FROM planning_pilot_relay_observations
    WHERE workspace_id=o.workspace_id AND operation_id=o.id;
  NEW.creation_transaction_id:=txid_current(); NEW.created_at:=at_now;
  NEW.observation_hash:=planning_pilot_relay_observation_hash(NEW); RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER planning_pilot_relay_observations_insert_guard BEFORE INSERT ON planning_pilot_relay_observations
  FOR EACH ROW EXECUTE FUNCTION planning_pilot_relay_guard_observation();
--> statement-breakpoint
CREATE TRIGGER planning_pilot_relay_observations_immutable BEFORE UPDATE OR DELETE ON planning_pilot_relay_observations
  FOR EACH ROW EXECUTE FUNCTION planning_pilot_relay_guard_observation();
--> statement-breakpoint
CREATE TRIGGER planning_pilot_relay_observations_no_truncate BEFORE TRUNCATE ON planning_pilot_relay_observations
  FOR EACH STATEMENT EXECUTE FUNCTION planning_pilot_relay_guard_observation();
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_assert_terminal(w uuid,operation uuid,observation uuid)
RETURNS text LANGUAGE plpgsql STABLE STRICT AS $$
DECLARE o planning_pilot_relay_operations; r planning_pilot_relay_observations; decision text; n integer;
BEGIN
  SELECT * INTO o FROM planning_pilot_relay_operations WHERE workspace_id=w AND id=operation;
  SELECT * INTO r FROM planning_pilot_relay_observations WHERE workspace_id=w AND operation_id=operation AND id=observation;
  IF o.id IS NULL OR r.id IS NULL OR o.original_hash<>planning_pilot_relay_original_hash(o)
    OR r.observation_hash<>planning_pilot_relay_observation_hash(r) THEN
    RAISE EXCEPTION 'planning_pilot_terminal_original_required' USING ERRCODE='23514'; END IF;
  decision:=CASE WHEN r.kind='local_no_execution' THEN 'release'
    WHEN r.kind='status' AND r.facts->'status'->>'state'='sealed_no_execution' THEN 'release'
    WHEN r.kind='status' AND r.facts->'status'->>'state'='completed' THEN 'capture' ELSE 'held' END;
  -- Detect inconsistent authenticated gateway facts rather than letting a later
  -- stale response select an attractive financial decision from caller data.
  SELECT count(DISTINCT facts->'status'->>'completionId') INTO n FROM planning_pilot_relay_observations
    WHERE workspace_id=w AND operation_id=operation AND kind='status' AND facts->'status'->>'state'='completed';
  IF n>1 OR (n>0 AND EXISTS(SELECT 1 FROM planning_pilot_relay_observations WHERE workspace_id=w AND operation_id=operation
    AND (kind='local_no_execution' OR (kind='status' AND facts->'status'->>'state'='sealed_no_execution')))) THEN RETURN 'held'; END IF;
  RETURN decision;
END $$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_original_is_released(w uuid,operation uuid,request uuid)
RETURNS boolean LANGUAGE sql STABLE STRICT AS $$
 SELECT EXISTS(SELECT 1 FROM planning_pilot_relay_operations o
  JOIN billing_pilot_reservations b ON b.workspace_id=o.workspace_id AND b.id=o.reservation_id AND b.operation_id=o.id
  JOIN billing_pilot_reservation_lines l ON l.reservation_id=b.id AND l.workspace_id=o.workspace_id AND l.meter='planning.relay'
  JOIN billing_pilot_settlement_evidence e ON e.reservation_id=b.id AND e.workspace_id=o.workspace_id
  JOIN planning_pilot_relay_observations r ON r.workspace_id=o.workspace_id AND r.operation_id=o.id AND r.id::text=e.evidence_revision
  WHERE o.workspace_id=w AND o.id=operation AND o.request_id=request AND o.original_hash=planning_pilot_relay_original_hash(o)
   AND b.producer='planning' AND b.state='released' AND l.requested=1 AND l.held=0 AND l.committed=0 AND l.released=1 AND l.approved_growth=0
   AND l.evidence_id=r.id::text AND l.evidence_revision=r.id::text AND l.producer_version=r.producer_version AND l.result_hash=r.observation_hash
   AND e.producer='planning' AND e.producer_operation_id=o.id AND e.outcome='release'
   AND planning_pilot_relay_assert_terminal(w,o.id,r.id)='release')
 AND NOT EXISTS(SELECT 1 FROM planning_pilot_relay_operations o JOIN billing_pilot_reservation_lines l
  ON l.reservation_id=o.reservation_id AND l.workspace_id=o.workspace_id AND l.meter='planning.relay'
  WHERE o.workspace_id=w AND o.request_id=request AND (l.committed>0 OR l.held>0))
$$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_guard_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q planning_requests; o planning_pilot_relay_operations; at_now timestamptz;
  proof planning_pilot_relay_observations; decision text;
BEGIN
  SELECT * INTO q FROM planning_requests WHERE workspace_id=NEW.workspace_id AND id=NEW.request_id;
  IF q.pilot_protocol IS NULL THEN RETURN NEW; END IF;
  PERFORM id FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  SELECT * INTO q FROM planning_requests WHERE workspace_id=NEW.workspace_id AND id=NEW.request_id FOR UPDATE;
  SELECT * INTO o FROM planning_pilot_relay_operations WHERE workspace_id=NEW.workspace_id AND id=q.pilot_operation_id FOR UPDATE;
  at_now:=clock_timestamp();
  IF o.id IS NULL OR o.original_hash<>planning_pilot_relay_original_hash(o)
    OR NEW.id IS DISTINCT FROM o.attempt_id OR NEW.ordinal IS DISTINCT FROM o.attempt_ordinal
    OR NEW.billing_reservation_id IS DISTINCT FROM o.reservation_id::text
    OR NEW.brand_snapshot IS NOT NULL OR NEW.brand_snapshot_hash IS NOT NULL OR NEW.brand_knowledge_revision IS NOT NULL THEN
    RAISE EXCEPTION 'planning_pilot_attempt_original_required' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF q.state IS DISTINCT FROM 'running' OR q.lease_token IS DISTINCT FROM NEW.lease_token OR q.lease_expires_at<=at_now
      OR q.cancel_requested_at IS NOT NULL OR NEW.phase IS DISTINCT FROM 'prepared' OR NEW.settlement_state IS DISTINCT FROM 'reserved'
      OR NEW.dispatch_marked_at IS NOT NULL OR NEW.completed_at IS NOT NULL OR NEW.ended_at IS NOT NULL
      OR NEW.remote_operation_id IS NOT NULL OR NEW.safe_evidence IS NOT NULL
      OR NEW.delivery_reference IS NOT NULL OR NEW.billable_units IS NOT NULL OR NEW.validated_output IS NOT NULL THEN
      RAISE EXCEPTION 'planning_pilot_attempt_claim_required' USING ERRCODE='23514'; END IF;
    NEW.started_at:=at_now; RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.request_id IS DISTINCT FROM OLD.request_id
    OR NEW.ordinal IS DISTINCT FROM OLD.ordinal OR NEW.lease_token IS DISTINCT FROM OLD.lease_token OR NEW.started_at IS DISTINCT FROM OLD.started_at
    OR NEW.billing_reservation_id IS DISTINCT FROM OLD.billing_reservation_id THEN
    RAISE EXCEPTION 'planning_pilot_attempt_identity_immutable' USING ERRCODE='23514'; END IF;
  IF NEW.remote_operation_id IS NOT NULL AND NEW.remote_operation_id IS DISTINCT FROM o.preparation_id::text THEN
    RAISE EXCEPTION 'planning_pilot_attempt_locator_required' USING ERRCODE='23514'; END IF;
  IF OLD.phase IN ('completed','confirmed_no_execution') AND NEW.phase IS DISTINCT FROM OLD.phase THEN
    RAISE EXCEPTION 'planning_pilot_attempt_terminal_immutable' USING ERRCODE='23514'; END IF;
  IF NEW.phase='dispatch_possible' THEN
    IF OLD.phase NOT IN ('prepared','dispatch_possible') OR NEW.settlement_state IS DISTINCT FROM 'reserved'
      OR q.state IS DISTINCT FROM 'running' OR q.lease_token IS DISTINCT FROM NEW.lease_token OR q.lease_expires_at<=at_now
      OR q.cancel_requested_at IS NOT NULL OR NOT EXISTS(SELECT 1 FROM planning_pilot_relay_effects
        WHERE workspace_id=o.workspace_id AND operation_id=o.id AND kind='execute'
          AND attempt_id=NEW.id AND lease_token=NEW.lease_token
          AND (OLD.phase='dispatch_possible' OR creation_transaction_id=txid_current())) THEN
      RAISE EXCEPTION 'planning_pilot_attempt_execute_effect_required' USING ERRCODE='23514'; END IF;
    IF OLD.phase='prepared' THEN NEW.dispatch_marked_at:=at_now;
    ELSIF NEW.dispatch_marked_at IS DISTINCT FROM OLD.dispatch_marked_at THEN
      RAISE EXCEPTION 'planning_pilot_attempt_dispatch_immutable' USING ERRCODE='23514'; END IF;
  ELSIF NEW.phase='unknown' THEN
    IF OLD.phase NOT IN ('prepared','dispatch_possible','unknown') OR NEW.settlement_state NOT IN ('reserved','unknown')
      OR NOT EXISTS(SELECT 1 FROM planning_pilot_relay_effects WHERE workspace_id=o.workspace_id AND operation_id=o.id) THEN
      RAISE EXCEPTION 'planning_pilot_attempt_unknown_original_required' USING ERRCODE='23514'; END IF;
  ELSIF NEW.phase IN ('completed','confirmed_no_execution') THEN
    SELECT * INTO proof FROM planning_pilot_relay_observations WHERE workspace_id=o.workspace_id AND operation_id=o.id AND id::text=NEW.delivery_reference;
    IF proof.id IS NULL THEN RAISE EXCEPTION 'planning_pilot_attempt_terminal_receipt_required' USING ERRCODE='23514'; END IF;
    decision:=planning_pilot_relay_assert_terminal(o.workspace_id,o.id,proof.id);
    IF NEW.phase='completed' THEN
      IF decision IS DISTINCT FROM 'capture' OR NEW.billable_units IS DISTINCT FROM 1::numeric
        OR NEW.settlement_state NOT IN ('capture_pending','captured')
        OR NEW.validated_output IS DISTINCT FROM (CASE WHEN proof.facts->'status'->>'outputStatus'='valid'
          THEN jsonb_build_object('kind','chat','text',proof.facts->'status'->'output'->>'text') ELSE NULL END) THEN
        RAISE EXCEPTION 'planning_pilot_attempt_completion_required' USING ERRCODE='23514'; END IF;
    ELSE
      IF decision IS DISTINCT FROM 'release' OR NEW.billable_units IS DISTINCT FROM 0::numeric
        OR NEW.validated_output IS NOT NULL OR NEW.settlement_state NOT IN ('release_pending','released') THEN
        RAISE EXCEPTION 'planning_pilot_attempt_no_execution_required' USING ERRCODE='23514'; END IF;
    END IF;
    IF OLD.phase NOT IN ('completed','confirmed_no_execution') THEN NEW.completed_at:=at_now; NEW.ended_at:=at_now;
    ELSIF NEW.completed_at IS DISTINCT FROM OLD.completed_at OR NEW.ended_at IS DISTINCT FROM OLD.ended_at
      OR NEW.delivery_reference IS DISTINCT FROM OLD.delivery_reference OR NEW.billable_units IS DISTINCT FROM OLD.billable_units
      OR NEW.validated_output IS DISTINCT FROM OLD.validated_output THEN
      RAISE EXCEPTION 'planning_pilot_attempt_terminal_immutable' USING ERRCODE='23514'; END IF;
  ELSIF NEW.phase IS DISTINCT FROM 'prepared' OR OLD.phase IS DISTINCT FROM 'prepared' OR NEW.settlement_state IS DISTINCT FROM 'reserved' THEN
    RAISE EXCEPTION 'planning_pilot_attempt_phase_required' USING ERRCODE='23514';
  END IF;
  IF NEW.phase NOT IN ('completed','confirmed_no_execution') AND (NEW.delivery_reference IS NOT NULL OR NEW.billable_units IS NOT NULL
    OR NEW.validated_output IS NOT NULL OR NEW.completed_at IS NOT NULL OR NEW.ended_at IS NOT NULL) THEN
    RAISE EXCEPTION 'planning_pilot_attempt_terminal_receipt_required' USING ERRCODE='23514'; END IF;
  IF NEW.settlement_state IN ('captured','released') AND NOT EXISTS(SELECT 1 FROM billing_pilot_reservation_lines l
    JOIN billing_pilot_reservations r ON r.id=l.reservation_id WHERE l.reservation_id=o.reservation_id AND l.workspace_id=o.workspace_id
      AND l.meter='planning.relay' AND l.requested=1 AND l.held=0
      AND ((NEW.settlement_state='captured' AND r.state='captured' AND l.committed=1 AND l.released=0)
        OR (NEW.settlement_state='released' AND r.state='released' AND l.committed=0 AND l.released=1))) THEN
    RAISE EXCEPTION 'planning_pilot_attempt_settlement_required' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER planning_pilot_attempt_insert_guard BEFORE INSERT ON planning_request_attempts
  FOR EACH ROW EXECUTE FUNCTION planning_pilot_relay_guard_attempt();
--> statement-breakpoint
CREATE TRIGGER planning_pilot_attempt_update_guard BEFORE UPDATE ON planning_request_attempts
  FOR EACH ROW EXECUTE FUNCTION planning_pilot_relay_guard_attempt();
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_assert_progress() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q planning_requests; o planning_pilot_relay_operations; a planning_request_attempts; at_now timestamptz;
BEGIN
  SELECT * INTO q FROM planning_requests WHERE workspace_id=NEW.workspace_id AND id=NEW.id;
  IF q.pilot_protocol IS NULL OR q.pilot_operation_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO o FROM planning_pilot_relay_operations WHERE workspace_id=q.workspace_id AND id=q.pilot_operation_id;
  SELECT * INTO a FROM planning_request_attempts WHERE workspace_id=q.workspace_id AND id=o.attempt_id;
  at_now:=clock_timestamp();
  IF q.attempt IS DISTINCT FROM o.attempt_ordinal OR (q.provider_operation_id IS NOT NULL AND q.provider_operation_id IS DISTINCT FROM o.preparation_id::text) THEN
    RAISE EXCEPTION 'planning_pilot_request_progress_original_required' USING ERRCODE='23514'; END IF;
  IF q.state='pending' THEN
    IF a.id IS NOT NULL OR q.lease_token IS NOT NULL OR EXISTS(SELECT 1 FROM planning_pilot_relay_effects WHERE workspace_id=o.workspace_id AND operation_id=o.id) THEN
      RAISE EXCEPTION 'planning_pilot_original_cannot_redispatch' USING ERRCODE='23514'; END IF;
  ELSIF q.state='running' THEN
    IF a.id IS NULL OR q.lease_token IS NULL OR q.lease_expires_at IS NULL OR q.lease_expires_at<=at_now THEN
      RAISE EXCEPTION 'planning_pilot_actual_attempt_required' USING ERRCODE='23514'; END IF;
  ELSIF q.state='failed' AND q.error_code='OUTCOME_UNKNOWN' THEN
    IF a.id IS NULL OR a.phase NOT IN ('dispatch_possible','unknown') OR a.settlement_state NOT IN ('reserved','unknown') THEN
      RAISE EXCEPTION 'planning_pilot_unknown_original_required' USING ERRCODE='23514'; END IF;
  ELSIF q.state='succeeded' THEN
    IF a.phase IS DISTINCT FROM 'completed' OR a.validated_output IS NULL
      OR NOT EXISTS(SELECT 1 FROM planning_messages m WHERE m.workspace_id=q.workspace_id AND m.request_id=q.id
        AND m.thread_id=q.thread_id AND m.role='assistant' AND m.text=a.validated_output->>'text') THEN
      RAISE EXCEPTION 'planning_pilot_original_answer_required' USING ERRCODE='23514'; END IF;
  ELSIF q.state='failed' AND q.error_code='RESULT_UNAVAILABLE' THEN
    IF a.phase IS DISTINCT FROM 'completed' OR a.validated_output IS NULL THEN
      RAISE EXCEPTION 'planning_pilot_unattached_completion_required' USING ERRCODE='23514'; END IF;
  ELSIF q.state='failed' AND q.error_code='INVALID_PROVIDER_RESULT' THEN
    IF a.phase IS DISTINCT FROM 'completed' OR a.validated_output IS NOT NULL THEN
      RAISE EXCEPTION 'planning_pilot_invalid_completion_required' USING ERRCODE='23514'; END IF;
  ELSIF q.state IN ('cancelled','denied','unavailable') THEN
    IF NOT EXISTS(SELECT 1 FROM planning_pilot_relay_observations r WHERE r.workspace_id=o.workspace_id AND r.operation_id=o.id
      AND planning_pilot_relay_assert_terminal(o.workspace_id,o.id,r.id)='release') THEN
      RAISE EXCEPTION 'planning_pilot_original_no_execution_required' USING ERRCODE='23514'; END IF;
  ELSE RAISE EXCEPTION 'planning_pilot_request_state_required' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER planning_pilot_request_progress AFTER INSERT OR UPDATE ON planning_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION planning_pilot_relay_assert_progress();
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_guard_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o planning_pilot_relay_operations; r planning_pilot_relay_observations; decision text;
BEGIN
  SELECT * INTO o FROM planning_pilot_relay_operations WHERE workspace_id=NEW.workspace_id AND reservation_id=NEW.reservation_id;
  IF o.id IS NULL THEN RETURN NEW; END IF;
  IF OLD.producer_version>0 AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
    RAISE EXCEPTION 'planning_pilot_original_settlement_final' USING ERRCODE='55000'; END IF;
  SELECT * INTO r FROM planning_pilot_relay_observations WHERE workspace_id=o.workspace_id AND operation_id=o.id AND id::text=NEW.evidence_id;
  IF r.id IS NULL THEN RAISE EXCEPTION 'planning_pilot_original_settlement_receipt_required' USING ERRCODE='23514'; END IF;
  decision:=planning_pilot_relay_assert_terminal(o.workspace_id,o.id,r.id);
  IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.reservation_id IS DISTINCT FROM OLD.reservation_id
    OR NEW.meter IS DISTINCT FROM 'planning.relay' OR NEW.requested IS DISTINCT FROM 1::bigint OR NEW.approved_growth IS DISTINCT FROM 0::bigint
    OR NEW.resource_id IS DISTINCT FROM o.id::text OR NEW.evidence_revision IS DISTINCT FROM r.id::text
    OR NEW.producer_version IS DISTINCT FROM r.producer_version::bigint OR NEW.result_hash IS DISTINCT FROM r.observation_hash
    OR NEW.held IS DISTINCT FROM 0::bigint OR (decision='capture' AND (NEW.committed<>1 OR NEW.released<>0))
    OR (decision='release' AND (NEW.committed<>0 OR NEW.released<>1)) OR decision NOT IN ('capture','release') THEN
    RAISE EXCEPTION 'planning_pilot_original_settlement_required' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER planning_pilot_relay_line_guard BEFORE UPDATE ON billing_pilot_reservation_lines
  FOR EACH ROW EXECUTE FUNCTION planning_pilot_relay_guard_line();
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_guard_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o planning_pilot_relay_operations; r planning_pilot_relay_observations; l billing_pilot_reservation_lines;
  decision text; family_text text; expected_hash text;
BEGIN
  SELECT * INTO o FROM planning_pilot_relay_operations WHERE workspace_id=NEW.workspace_id AND reservation_id=NEW.reservation_id;
  IF o.id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO r FROM planning_pilot_relay_observations WHERE workspace_id=o.workspace_id AND operation_id=o.id AND id::text=NEW.evidence_revision;
  SELECT * INTO l FROM billing_pilot_reservation_lines WHERE reservation_id=o.reservation_id AND meter='planning.relay';
  IF r.id IS NULL OR l.reservation_id IS NULL THEN RAISE EXCEPTION 'planning_pilot_original_settlement_receipt_required' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM billing_pilot_settlement_evidence WHERE reservation_id=o.reservation_id) THEN
    RAISE EXCEPTION 'planning_pilot_original_settlement_final' USING ERRCODE='23514'; END IF;
  decision:=planning_pilot_relay_assert_terminal(o.workspace_id,o.id,r.id);
  -- Fixed ASCII key order and native UUID/hash/positive-int scalars match the
  -- existing one-line family algorithm.
  family_text:='[{"evidenceRevision":'||to_json(r.id::text)::text||',"meter":"planning.relay","producerVersion":'||r.producer_version::text
    ||',"resultHash":'||to_json(r.observation_hash)::text||'}]';
  expected_hash:=encode(digest(convert_to(family_text,'UTF8'),'sha256'),'hex');
  IF NEW.producer IS DISTINCT FROM 'planning' OR NEW.producer_operation_id IS DISTINCT FROM o.id
    OR NEW.outcome IS DISTINCT FROM decision OR decision NOT IN ('capture','release') OR NEW.result_hash IS DISTINCT FROM expected_hash
    OR l.workspace_id IS DISTINCT FROM o.workspace_id OR l.requested<>1 OR l.approved_growth<>0 OR l.held<>0
    OR l.producer_version IS DISTINCT FROM r.producer_version::bigint OR l.evidence_id IS DISTINCT FROM r.id::text
    OR l.evidence_revision IS DISTINCT FROM r.id::text OR l.resource_id IS DISTINCT FROM o.id::text OR l.result_hash IS DISTINCT FROM r.observation_hash
    OR (decision='capture' AND (l.committed<>1 OR l.released<>0)) OR (decision='release' AND (l.committed<>0 OR l.released<>1)) THEN
    RAISE EXCEPTION 'planning_pilot_original_settlement_required' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER planning_pilot_relay_settlement_guard BEFORE INSERT ON billing_pilot_settlement_evidence
  FOR EACH ROW EXECUTE FUNCTION planning_pilot_relay_guard_settlement();
--> statement-breakpoint
ALTER TABLE planning_messages ADD COLUMN pilot_observation_id uuid,
  ADD CONSTRAINT planning_messages_pilot_observation_fk FOREIGN KEY(pilot_observation_id,workspace_id)
    REFERENCES planning_pilot_relay_observations(id,workspace_id) ON DELETE RESTRICT;
--> statement-breakpoint
CREATE INDEX planning_messages_pilot_observation_idx ON planning_messages(pilot_observation_id,workspace_id);
--> statement-breakpoint
CREATE UNIQUE INDEX planning_messages_pilot_one_answer_uq ON planning_messages(workspace_id,request_id)
  WHERE pilot_observation_id IS NOT NULL;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_guard_message() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q planning_requests; o planning_pilot_relay_operations; r planning_pilot_relay_observations;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.pilot_observation_id IS DISTINCT FROM OLD.pilot_observation_id THEN
      RAISE EXCEPTION 'planning_pilot_result_promotion_denied' USING ERRCODE='23514'; END IF;
    -- Same-invocation immutable comparison, never a persisted whole-row hash.
    IF OLD.pilot_observation_id IS NOT NULL AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
      RAISE EXCEPTION 'planning_pilot_original_answer_immutable' USING ERRCODE='55000'; END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO q FROM planning_requests WHERE workspace_id=NEW.workspace_id AND id=NEW.request_id;
  IF q.pilot_protocol IS NULL OR NEW.role<>'assistant' THEN
    IF NEW.pilot_observation_id IS NOT NULL THEN RAISE EXCEPTION 'planning_pilot_original_answer_required' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  PERFORM id FROM identity_workspaces WHERE id=NEW.workspace_id FOR UPDATE;
  SELECT * INTO q FROM planning_requests WHERE workspace_id=NEW.workspace_id AND id=NEW.request_id FOR UPDATE;
  SELECT * INTO o FROM planning_pilot_relay_operations WHERE workspace_id=q.workspace_id AND id=q.pilot_operation_id;
  SELECT * INTO r FROM planning_pilot_relay_observations WHERE workspace_id=q.workspace_id AND id=NEW.pilot_observation_id AND operation_id=o.id;
  IF o.id IS NULL OR r.id IS NULL OR planning_pilot_relay_assert_terminal(o.workspace_id,o.id,r.id) IS DISTINCT FROM 'capture'
    OR r.facts->'status'->>'outputStatus' IS DISTINCT FROM 'valid'
    OR NEW.text IS DISTINCT FROM r.facts->'status'->'output'->>'text' OR NEW.thread_id IS DISTINCT FROM q.thread_id
    OR NEW.created_by IS DISTINCT FROM o.actor_user_id OR NEW.intent IS DISTINCT FROM 'general'
    OR q.state IS DISTINCT FROM 'running' OR q.lease_expires_at<=clock_timestamp() OR q.cancel_requested_at IS NOT NULL
    OR NOT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=o.workspace_id AND user_id=o.actor_user_id)
    OR NOT EXISTS(SELECT 1 FROM billing_pilot_grants WHERE workspace_id=o.workspace_id AND id=o.grant_id AND state='active') THEN
    RAISE EXCEPTION 'planning_pilot_original_answer_required' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER planning_pilot_message_insert_guard BEFORE INSERT ON planning_messages
  FOR EACH ROW EXECUTE FUNCTION planning_pilot_relay_guard_message();
--> statement-breakpoint
CREATE TRIGGER planning_pilot_message_update_guard BEFORE UPDATE ON planning_messages
  FOR EACH ROW EXECUTE FUNCTION planning_pilot_relay_guard_message();
