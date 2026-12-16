-- A missing preference row and a persisted English/version 1 are distinct.
CREATE FUNCTION planning_pilot_relay_current_writing_language(w uuid) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE preference record;
BEGIN
  SELECT language,version INTO preference FROM identity_workspace_preferences WHERE workspace_id=w;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('source','default','language','English','version',1);
  END IF;
  IF preference.version<1 OR preference.language NOT IN (
    'English','Arabic','Chinese','Dutch','French','German','Hindi','Indonesian',
    'Italian','Japanese','Korean','Portuguese','Spanish','Thai','Turkish','Vietnamese'
  ) THEN
    RAISE EXCEPTION 'planning_pilot_writing_language_invalid' USING ERRCODE='23514';
  END IF;
  RETURN jsonb_build_object('source','workspace','language',preference.language,'version',preference.version);
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION planning_pilot_relay_guard_original() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q planning_requests; m planning_messages; doc jsonb; writing_instruction text; h record; n integer:=0;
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
  writing_instruction:=E'\nWrite your response in ' || (doc->'writingLanguage'->>'language') || '.';
  IF jsonb_typeof(doc) IS DISTINCT FROM 'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(doc) k) IS DISTINCT FROM ARRAY['context','history','protocol','system','user','writingLanguage']::text[]
    OR doc->>'protocol' IS DISTINCT FROM 'slowlane-guido-full-prompt-v1'
    OR jsonb_typeof(doc->'system') IS DISTINCT FROM 'string' OR length(doc->>'system') NOT BETWEEN 1 AND 16000
    OR doc->'writingLanguage' IS DISTINCT FROM planning_pilot_relay_current_writing_language(NEW.workspace_id)
    OR right(doc->>'system', length(writing_instruction)) IS DISTINCT FROM writing_instruction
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
-- The original effect guard already takes the workspace lock. Its trigger
-- sorts before this guard. Original status and seal need the historical prompt.
CREATE FUNCTION planning_pilot_relay_guard_effect_writing_language() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE receipt jsonb;
BEGIN
  SELECT prompt_text::jsonb->'writingLanguage' INTO receipt FROM planning_pilot_relay_operations
    WHERE workspace_id=NEW.workspace_id AND id=NEW.operation_id;
  IF receipt IS NOT NULL AND receipt IS DISTINCT FROM planning_pilot_relay_current_writing_language(NEW.workspace_id) THEN
    RAISE EXCEPTION 'planning_pilot_writing_language_changed' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER planning_pilot_relay_effects_writing_language_guard
  BEFORE INSERT ON planning_pilot_relay_effects FOR EACH ROW
  WHEN (NEW.kind IN ('prepare','execute'))
  EXECUTE FUNCTION planning_pilot_relay_guard_effect_writing_language();
