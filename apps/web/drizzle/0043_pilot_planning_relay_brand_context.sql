-- Brand commands lock the profile before changing its revision or child rows.
-- Use the same lock for an exact text-only projection of the current kit.
CREATE FUNCTION planning_pilot_relay_brand_material(w uuid, expected_revision bigint, history_ids uuid[])
RETURNS TABLE(scope jsonb, context jsonb) LANGUAGE plpgsql AS $$
DECLARE p brand_profiles; inherited jsonb; brand_text text;
BEGIN
  SELECT jsonb_agg(DISTINCT o.intent_canonical::jsonb->'brandScope') INTO inherited
  FROM planning_messages m
  JOIN planning_pilot_relay_observations r ON r.workspace_id=m.workspace_id AND r.id=m.pilot_observation_id
  JOIN planning_pilot_relay_operations o ON o.workspace_id=r.workspace_id AND o.id=r.operation_id
  WHERE m.workspace_id=w AND m.id=ANY(history_ids) AND o.intent_canonical::jsonb ? 'brandScope';

  context:='[]'::jsonb;
  IF expected_revision IS NULL AND inherited IS NULL THEN
    RETURN NEXT;
    RETURN;
  END IF;
  SELECT * INTO p FROM brand_profiles WHERE workspace_id=w FOR SHARE;
  IF p.id IS NULL OR (expected_revision IS NOT NULL AND p.revision<>expected_revision) THEN
    RETURN;
  END IF;
  scope:=jsonb_build_object('profileId',p.id,'revision',p.revision);
  IF inherited IS NOT NULL AND inherited IS DISTINCT FROM jsonb_build_array(scope) THEN
    RETURN;
  END IF;
  IF expected_revision IS NOT NULL THEN
    brand_text:=jsonb_strip_nulls(jsonb_build_object(
      'website',p.website->>'value',
      'facts',(SELECT COALESCE(jsonb_object_agg(f.key,f.value->>'value'),'{}'::jsonb)
        FROM jsonb_each(p.fields) f WHERE f.key IN ('name','whatYouDo','country','whatYouSell','pricePoint',
          'whyChooseYou','whoBuys','niche','reviews','figures','stockAndDates','colours')),
      'rules',(SELECT COALESCE(jsonb_agg(jsonb_build_object('kind',r.kind,'text',r.text) ORDER BY r.kind,r.ordinal),'[]'::jsonb)
        FROM brand_rules r WHERE r.workspace_id=w AND r.profile_id=p.id),
      'sellingMode',p.selling_mode,
      'serviceDescription',CASE WHEN p.selling_mode='service' THEN p.service_description->>'value' END,
      'products',CASE WHEN p.selling_mode='products' THEN (
        SELECT COALESCE(jsonb_agg(jsonb_build_object('name',b.name,'description',b.description,'price',b.price_display)
          ORDER BY b.created_at,b.id),'[]'::jsonb)
        FROM brand_products b WHERE b.workspace_id=w AND b.profile_id=p.id AND b.archived_at IS NULL) END
    ))::text;
    IF octet_length(brand_text)>32000 THEN
      RETURN;
    END IF;
    context:=jsonb_build_array(jsonb_build_object('kind','brand','sourceId',p.id,'sourceVersion',p.revision::text,'text',brand_text));
  END IF;
  RETURN NEXT;
END $$;
--> statement-breakpoint
CREATE FUNCTION planning_pilot_relay_brand_scope_current(w uuid, receipt jsonb)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE actual jsonb;
BEGIN
  IF receipt IS NULL THEN RETURN true; END IF;
  SELECT jsonb_build_object('profileId',id,'revision',revision) INTO actual
    FROM brand_profiles WHERE workspace_id=w FOR SHARE;
  RETURN actual IS NOT NULL AND actual=receipt;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION planning_pilot_relay_guard_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.pilot_protocol IS NULL THEN
      IF NEW.pilot_operation_id IS NOT NULL OR NEW.pilot_birth_transaction_id IS NOT NULL
        OR (NEW.input ? 'brandRevision' AND (
          jsonb_typeof(NEW.input->'brandRevision') IS DISTINCT FROM 'number'
          OR NEW.input->>'brandRevision' !~ '^(0|[1-9][0-9]{0,15})$'
          OR (NEW.input->>'brandRevision')::numeric > 9007199254740991))
        OR NEW.pilot_request_key IS NOT NULL OR NEW.pilot_request_digest IS NOT NULL THEN
        RAISE EXCEPTION 'planning_pilot_original_required' USING ERRCODE='23514';
      END IF;
    ELSIF NEW.pilot_protocol='pilot_planning_relay_v1' THEN
      NEW.pilot_birth_transaction_id:=txid_current();
      IF NEW.kind<>'chat' OR NEW.attempt<>1
        OR (NEW.input-'datasetQuery'-'brandRevision') IS DISTINCT FROM '{"intent":"general"}'::jsonb
        OR (NEW.input ? 'datasetQuery' AND (
          jsonb_typeof(NEW.input->'datasetQuery') IS DISTINCT FROM 'string'
          OR length(btrim(NEW.input->>'datasetQuery')) NOT BETWEEN 1 AND 2000))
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
      -- The birth transaction can bind the real user message ID once.
      -- The intent and optional Dataset query must match the initial row.
      IF OLD.pilot_birth_transaction_id IS DISTINCT FROM txid_current()
        OR EXISTS(SELECT 1 FROM planning_pilot_relay_operations WHERE workspace_id=NEW.workspace_id AND request_id=NEW.id)
        OR NOT EXISTS(SELECT 1 FROM planning_messages m WHERE m.workspace_id=NEW.workspace_id AND m.request_id=NEW.id
          AND m.thread_id=NEW.thread_id AND m.created_by=NEW.actor_id AND m.role='user'
          AND OLD.input-'datasetQuery'-'brandRevision'=jsonb_build_object('intent',m.intent)
          AND NEW.input=OLD.input || jsonb_build_object('messageId',m.id::text)) THEN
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
CREATE OR REPLACE FUNCTION planning_pilot_relay_guard_original() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q planning_requests; m planning_messages; doc jsonb; writing_instruction text; dataset_scope jsonb; ancestors jsonb; dataset_context jsonb; brand_material record; bound_dataset record; h record; n integer:=0;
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
    OR q.input_hash<>NEW.request_input_hash
    OR q.input-'datasetQuery'-'brandRevision' IS DISTINCT FROM jsonb_build_object('messageId',m.id::text,'intent',m.intent)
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
  IF (q.input ? 'datasetQuery') IS DISTINCT FROM
    (COALESCE(jsonb_typeof(dataset_scope->'direct')='object',false)) THEN
    RAISE EXCEPTION 'planning_pilot_dataset_selection_required' USING ERRCODE='23514';
  END IF;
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
  SELECT * INTO brand_material FROM planning_pilot_relay_brand_material(
    NEW.workspace_id,(q.input->>'brandRevision')::bigint,NEW.history_message_ids);
  IF NOT FOUND OR (NEW.intent_canonical::jsonb->'brandScope') IS DISTINCT FROM brand_material.scope THEN
    RAISE EXCEPTION 'planning_pilot_brand_scope_required' USING ERRCODE='23514';
  END IF;
  writing_instruction:=E'\nWrite your response in ' || (doc->'writingLanguage'->>'language') || '.';
  IF jsonb_typeof(doc) IS DISTINCT FROM 'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(doc) k) IS DISTINCT FROM ARRAY['context','history','protocol','system','user','writingLanguage']::text[]
    OR doc->>'protocol' IS DISTINCT FROM 'slowlane-guido-full-prompt-v1'
    OR jsonb_typeof(doc->'system') IS DISTINCT FROM 'string' OR length(doc->>'system') NOT BETWEEN 1 AND 16000
    OR doc->'writingLanguage' IS DISTINCT FROM planning_pilot_relay_current_writing_language(NEW.workspace_id)
    OR right(doc->>'system', length(writing_instruction)) IS DISTINCT FROM writing_instruction
    OR doc->>'user' IS DISTINCT FROM m.text OR doc->'context' IS DISTINCT FROM dataset_context || brand_material.context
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
      || CASE WHEN dataset_scope IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('datasetScope',dataset_scope) END
      || CASE WHEN brand_material.scope IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('brandScope',brand_material.scope) END) THEN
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
CREATE OR REPLACE FUNCTION planning_pilot_relay_guard_effect_dataset_scope() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE original planning_pilot_relay_operations;
BEGIN
  SELECT * INTO original FROM planning_pilot_relay_operations WHERE workspace_id=NEW.workspace_id AND id=NEW.operation_id;
  IF NOT planning_pilot_relay_dataset_scope_current(NEW.workspace_id,original.actor_user_id,
    original.intent_canonical::jsonb->'datasetScope',true) THEN
    RAISE EXCEPTION 'planning_pilot_dataset_scope_changed' USING ERRCODE='23514';
  END IF;
  IF NOT planning_pilot_relay_brand_scope_current(NEW.workspace_id,original.intent_canonical::jsonb->'brandScope') THEN
    RAISE EXCEPTION 'planning_pilot_brand_scope_changed' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION planning_pilot_relay_guard_message_dataset_scope() RETURNS trigger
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
  IF NOT planning_pilot_relay_brand_scope_current(NEW.workspace_id,original.intent_canonical::jsonb->'brandScope') THEN
    RAISE EXCEPTION 'planning_pilot_brand_scope_changed' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
