-- Rebuild a private receipt from revisions and all supporting recordings in
-- the already locked Dataset workspace. Return the exact permitted excerpts.
CREATE FUNCTION planning_pilot_relay_dataset_receipt_context(w uuid,d uuid,b integer,receipt jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE ref jsonb; src record; sources jsonb:='[]'; context jsonb:='[]';
BEGIN
  IF jsonb_typeof(receipt->'sources') IS DISTINCT FROM 'array' THEN RETURN NULL; END IF;
  IF jsonb_array_length(receipt->'sources') NOT BETWEEN 1 AND 5 OR
    (SELECT count(DISTINCT value->>'postId') FROM jsonb_array_elements(receipt->'sources'))
      <>jsonb_array_length(receipt->'sources') THEN RETURN NULL; END IF;
  FOR ref IN SELECT value FROM jsonb_array_elements(receipt->'sources') LOOP
    SELECT p.id AS post_id,r.id AS revision_id,left(r.observed->>'body',4000) AS excerpt,
      e.proof,e.allowed,e.total
    INTO src FROM dataset_posts p
    JOIN dataset_revisions r ON r.id=p.current_revision_id AND r.workspace_id=p.workspace_id AND r.post_id=p.id
    CROSS JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('evidenceId',de.id,'evidenceGeneration',de.generation,
        'recordingId',s.id,'recordingGeneration',s.generation,'permissionVersion',s.permission_version) ORDER BY de.id) AS proof,
        bool_and(s.deleted_at IS NULL AND s.upload_state='ready'
          AND s.permissions->>'internalReview' IS NOT DISTINCT FROM 'allowed'
          AND s.permissions->>'downstreamUse' IS NOT DISTINCT FROM 'allowed'
          AND s.permissions->>'externalModel' IS NOT DISTINCT FROM 'allowed') AS allowed,
        count(*) AS total
      FROM (SELECT id,recording_id,generation FROM dataset_evidence
        WHERE workspace_id=p.workspace_id AND post_id=p.id ORDER BY id LIMIT 101) de
      JOIN dataset_recordings s ON s.id=de.recording_id AND s.workspace_id=p.workspace_id
    ) e
    WHERE p.workspace_id=d AND p.id=(ref->>'postId')::uuid
      AND p.deleted_at IS NULL AND NOT p.suspended AND p.canonical_id IS NULL
      AND r.state='approved' AND r.patterns IS NOT NULL
      AND r.observed->>'completeness'='complete' AND length(r.observed->>'body')>0
      AND NOT EXISTS(SELECT 1 FROM dataset_duplicates dup WHERE dup.workspace_id=d
        AND (dup.left_id=p.id OR dup.right_id=p.id) AND dup.state='open');
    IF NOT FOUND OR src.total NOT BETWEEN 1 AND 100 OR src.allowed IS DISTINCT FROM true THEN
      RETURN NULL;
    END IF;
    sources:=sources||jsonb_build_array(jsonb_build_object('postId',src.post_id,'revisionId',src.revision_id,
      'evidence',src.proof,'excerptSha256',encode(digest(convert_to(src.excerpt,'UTF8'),'sha256'),'hex')));
    context:=context||jsonb_build_array(jsonb_build_object('kind','library','sourceId',src.post_id,
      'sourceVersion',src.revision_id,'text',src.excerpt));
  END LOOP;
  IF receipt IS DISTINCT FROM jsonb_build_object('workspaceId',w,'datasetWorkspaceId',d,'bindingVersion',b,'sources',sources)
    THEN RETURN NULL; END IF;
  RETURN context;
END $$;
--> statement-breakpoint
-- History references are immutable proof roots. Every entry points to a
-- direct receipt, so reading a descendant never depends on retaining its
-- ancestor's visible message.
CREATE FUNCTION planning_pilot_relay_dataset_ancestors(w uuid, history uuid[])
RETURNS jsonb LANGUAGE sql AS $$
  WITH parents AS (
    SELECT o.id,o.intent_canonical::jsonb->'datasetScope' AS scope
    FROM planning_messages m
    JOIN planning_pilot_relay_observations r ON r.workspace_id=m.workspace_id AND r.id=m.pilot_observation_id
    JOIN planning_pilot_relay_operations o ON o.workspace_id=r.workspace_id AND o.id=r.operation_id
    WHERE m.workspace_id=w AND m.id=ANY(history) AND m.role='assistant'
  ), roots AS (
    SELECT id FROM parents WHERE scope->'direct' IS DISTINCT FROM 'null'::jsonb AND scope IS NOT NULL
    UNION
    SELECT (ancestor.value #>> '{}')::uuid FROM parents
    CROSS JOIN LATERAL jsonb_array_elements(parents.scope->'ancestors') ancestor
  )
  SELECT coalesce(jsonb_agg(id ORDER BY id),'[]'::jsonb) FROM roots
$$;
--> statement-breakpoint
-- Identity and Dataset writes serialize on the same workspace locks.
-- For a viewer, require current access. For execution, also require the
-- version of the initiating membership that authorized the prompt.
CREATE FUNCTION planning_pilot_relay_dataset_scope_current(w uuid,actor uuid,scope jsonb,execution boolean)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE binding record; member_version integer; parent_id uuid; receipt jsonb;
BEGIN
  IF scope IS NULL THEN RETURN true; END IF;
  IF planning_pilot_relay_exact_keys(scope,ARRAY['ancestors','direct','membershipVersion']) IS DISTINCT FROM true
    OR jsonb_typeof(scope->'ancestors') IS DISTINCT FROM 'array'
    OR jsonb_typeof(scope->'membershipVersion') IS DISTINCT FROM 'number' THEN RETURN false; END IF;
  IF jsonb_array_length(scope->'ancestors')>100 THEN RETURN false; END IF;
  PERFORM id FROM identity_workspaces WHERE id=w FOR UPDATE;
  SELECT dataset_workspace_id,version INTO binding FROM identity_dataset_bindings WHERE workspace_id=w AND enabled;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM id FROM dataset_workspaces WHERE id=binding.dataset_workspace_id AND enabled FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT dm.version INTO member_version FROM identity_memberships im
    JOIN users u ON u.id=im.user_id
    JOIN dataset_memberships dm ON dm.user_id=u.clerk_user_id AND dm.workspace_id=binding.dataset_workspace_id
      AND dm.enabled AND dm.role IN ('consumer','curator','administrator')
    WHERE im.workspace_id=w AND im.user_id=actor;
  IF NOT FOUND OR member_version<1 OR (execution AND to_jsonb(member_version) IS DISTINCT FROM scope->'membershipVersion')
    THEN RETURN false; END IF;
  IF scope->'direct' IS DISTINCT FROM 'null'::jsonb AND
    planning_pilot_relay_dataset_receipt_context(w,binding.dataset_workspace_id,binding.version,scope->'direct') IS NULL
    THEN RETURN false; END IF;
  FOR parent_id IN SELECT (value #>> '{}')::uuid FROM jsonb_array_elements(scope->'ancestors') LOOP
    SELECT intent_canonical::jsonb->'datasetScope'->'direct' INTO receipt
      FROM planning_pilot_relay_operations WHERE workspace_id=w AND id=parent_id;
    IF NOT FOUND OR planning_pilot_relay_dataset_receipt_context(w,binding.dataset_workspace_id,binding.version,receipt) IS NULL
      THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION planning_pilot_relay_guard_original() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q planning_requests; m planning_messages; doc jsonb; writing_instruction text; dataset_scope jsonb; ancestors jsonb; dataset_context jsonb; bound_dataset record; h record; n integer:=0;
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
  dataset_scope:=NEW.intent_canonical::jsonb->'datasetScope';
  ancestors:=planning_pilot_relay_dataset_ancestors(NEW.workspace_id,NEW.history_message_ids);
  IF dataset_scope IS NULL THEN
    IF ancestors IS DISTINCT FROM '[]'::jsonb THEN
      RAISE EXCEPTION 'planning_pilot_dataset_lineage_required' USING ERRCODE='23514';
    END IF;
    dataset_context:='[]';
  ELSE
    IF dataset_scope->'ancestors' IS DISTINCT FROM ancestors
      OR (ancestors='[]'::jsonb AND dataset_scope->'direct'='null'::jsonb)
      OR NOT planning_pilot_relay_dataset_scope_current(NEW.workspace_id,NEW.actor_user_id,dataset_scope,true) THEN
      RAISE EXCEPTION 'planning_pilot_dataset_lineage_required' USING ERRCODE='23514';
    END IF;
    SELECT dataset_workspace_id,version INTO bound_dataset FROM identity_dataset_bindings
      WHERE workspace_id=NEW.workspace_id AND enabled;
    dataset_context:=CASE WHEN dataset_scope->'direct'='null'::jsonb THEN '[]'::jsonb ELSE
      planning_pilot_relay_dataset_receipt_context(NEW.workspace_id,bound_dataset.dataset_workspace_id,bound_dataset.version,dataset_scope->'direct') END;
  END IF;
  writing_instruction:=E'\nWrite your response in ' || (doc->'writingLanguage'->>'language') || '.';
  IF jsonb_typeof(doc) IS DISTINCT FROM 'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(doc) k) IS DISTINCT FROM ARRAY['context','history','protocol','system','user','writingLanguage']::text[]
    OR doc->>'protocol' IS DISTINCT FROM 'slowlane-guido-full-prompt-v1'
    OR jsonb_typeof(doc->'system') IS DISTINCT FROM 'string' OR length(doc->>'system') NOT BETWEEN 1 AND 16000
    OR doc->'writingLanguage' IS DISTINCT FROM planning_pilot_relay_current_writing_language(NEW.workspace_id)
    OR right(doc->>'system', length(writing_instruction)) IS DISTINCT FROM writing_instruction
    OR doc->>'user' IS DISTINCT FROM m.text OR doc->'context' IS DISTINCT FROM dataset_context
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
      || CASE WHEN NEW.previous_operation_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('previousOperationId',NEW.previous_operation_id) END
      || CASE WHEN dataset_scope IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('datasetScope',dataset_scope) END) THEN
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
CREATE FUNCTION planning_pilot_relay_guard_effect_dataset_scope() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE original planning_pilot_relay_operations;
BEGIN
  SELECT * INTO original FROM planning_pilot_relay_operations WHERE workspace_id=NEW.workspace_id AND id=NEW.operation_id;
  IF NOT planning_pilot_relay_dataset_scope_current(NEW.workspace_id,original.actor_user_id,
    original.intent_canonical::jsonb->'datasetScope',true) THEN
    RAISE EXCEPTION 'planning_pilot_dataset_scope_changed' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- Sorts after the original insert guard, which already holds the workspace lock.
CREATE TRIGGER planning_pilot_relay_effects_source_scope_guard
  BEFORE INSERT ON planning_pilot_relay_effects FOR EACH ROW
  WHEN (NEW.kind IN ('prepare','execute'))
  EXECUTE FUNCTION planning_pilot_relay_guard_effect_dataset_scope();
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_guard_message_dataset_scope() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE original planning_pilot_relay_operations;
BEGIN
  SELECT o.* INTO original FROM planning_pilot_relay_operations o
  JOIN planning_pilot_relay_observations r ON r.workspace_id=o.workspace_id AND r.operation_id=o.id
  WHERE r.workspace_id=NEW.workspace_id AND r.id=NEW.pilot_observation_id;
  IF NOT planning_pilot_relay_dataset_scope_current(NEW.workspace_id,original.actor_user_id,
    original.intent_canonical::jsonb->'datasetScope',true) THEN
    RAISE EXCEPTION 'planning_pilot_dataset_scope_changed' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER planning_pilot_message_source_scope_guard
  BEFORE INSERT ON planning_messages FOR EACH ROW
  WHEN (NEW.pilot_observation_id IS NOT NULL)
  EXECUTE FUNCTION planning_pilot_relay_guard_message_dataset_scope();
