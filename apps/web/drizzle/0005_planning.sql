-- Planning reservation 0005. Root integrates Identity FK targets and journal serially.
-- Every tenant-owned FK is composite on (workspace_id,id); there are no global lookups.
CREATE FUNCTION planning_canonical_jsonb(value jsonb) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE jsonb_typeof(value)
    WHEN 'object' THEN '{' || COALESCE((SELECT string_agg(to_json(k)::text || ':' || planning_canonical_jsonb(v), ',' ORDER BY k COLLATE "C") FROM jsonb_each(value) AS item(k,v)), '') || '}'
    WHEN 'array' THEN '[' || COALESCE((SELECT string_agg(planning_canonical_jsonb(v), ',' ORDER BY ord) FROM jsonb_array_elements(value) WITH ORDINALITY AS item(v,ord)), '') || ']'
    ELSE value::text
  END
$$;
CREATE TABLE planning_objectives (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1), text varchar(2000) NOT NULL CHECK (length(btrim(text)) > 0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  PRIMARY KEY (id, workspace_id), UNIQUE (workspace_id)
);
CREATE TABLE planning_angles (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, audience_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1, name varchar(120) NOT NULL, description varchar(2000) NOT NULL,
  normalized_name varchar(120) NOT NULL, provenance varchar(16) NOT NULL CHECK (provenance IN ('manual','provider')),
  request_id uuid, archived_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  PRIMARY KEY (id, workspace_id), CONSTRAINT planning_angles_version_positive CHECK (version >= 1)
);
CREATE UNIQUE INDEX planning_angles_active_name_unique ON planning_angles(workspace_id,audience_id,normalized_name) WHERE archived_at IS NULL;
CREATE INDEX planning_angles_audience_idx ON planning_angles(workspace_id,audience_id,created_at DESC,id DESC);
CREATE TABLE planning_campaigns (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  audience_id uuid, objective_text varchar(2000), objective_version integer, audience_snapshot jsonb,
  channel varchar(16) CHECK (channel IS NULL OR channel IN ('organic','paid','both')),
  format varchar(16) CHECK (format IS NULL OR format IN ('mix','video','slideshow')),
  pace varchar(20) CHECK (pace IS NULL OR pace IN ('daily','twice_daily','three_weekly')),
  spoken_captions boolean, current_step integer NOT NULL DEFAULT 1 CHECK (current_step BETWEEN 1 AND 5),
  state varchar(16) NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','review','approved','archived')),
  review_brief_id uuid, archived_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  PRIMARY KEY (id,workspace_id),
  CONSTRAINT planning_campaigns_review_completeness CHECK (state NOT IN ('review','approved') OR (audience_id IS NOT NULL AND objective_text IS NOT NULL AND channel IS NOT NULL AND format IS NOT NULL AND pace IS NOT NULL AND spoken_captions IS NOT NULL))
);
CREATE INDEX planning_campaigns_workspace_created_idx ON planning_campaigns(workspace_id,created_at DESC,id DESC);
CREATE TABLE planning_campaign_angles (
  workspace_id uuid NOT NULL, campaign_id uuid NOT NULL, angle_id uuid NOT NULL, position integer NOT NULL CHECK (position BETWEEN 0 AND 49),
  PRIMARY KEY (workspace_id,campaign_id,angle_id), UNIQUE (workspace_id,campaign_id,position),
  FOREIGN KEY (campaign_id,workspace_id) REFERENCES planning_campaigns(id,workspace_id),
  FOREIGN KEY (angle_id,workspace_id) REFERENCES planning_angles(id,workspace_id)
);
CREATE TABLE planning_campaign_accounts (
  workspace_id uuid NOT NULL, campaign_id uuid NOT NULL, kind varchar(16) NOT NULL CHECK (kind IN ('organic','paid')),
  account_id uuid NOT NULL, source_version varchar(120) NOT NULL,
  PRIMARY KEY (workspace_id,campaign_id,kind,account_id),
  FOREIGN KEY (campaign_id,workspace_id) REFERENCES planning_campaigns(id,workspace_id)
);
CREATE TABLE planning_briefs (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, campaign_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1), source_campaign_version integer NOT NULL CHECK (source_campaign_version >= 1),
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version = 1), snapshot jsonb NOT NULL,
  created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (id,workspace_id),
  UNIQUE (workspace_id,campaign_id,revision), CONSTRAINT planning_briefs_campaign_identity_unique UNIQUE (id,workspace_id,campaign_id), FOREIGN KEY (campaign_id,workspace_id) REFERENCES planning_campaigns(id,workspace_id),
  CONSTRAINT planning_briefs_source_version_positive CHECK (source_campaign_version >= 1),
  CHECK (octet_length(planning_canonical_jsonb(snapshot)) <= 32768)
);
ALTER TABLE planning_campaigns ADD CONSTRAINT planning_campaign_current_brief_fk FOREIGN KEY (review_brief_id,workspace_id,id) REFERENCES planning_briefs(id,workspace_id,campaign_id);
CREATE TABLE planning_brief_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, brief_id uuid NOT NULL,
  kind varchar(16) NOT NULL CHECK (kind IN ('submitted','approved','superseded','archived')),
  actor_id uuid NOT NULL, campaign_version integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id,workspace_id), UNIQUE (workspace_id,brief_id,kind),
  FOREIGN KEY (brief_id,workspace_id) REFERENCES planning_briefs(id,workspace_id)
);
CREATE TABLE planning_threads (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, version integer NOT NULL DEFAULT 1,
  title varchar(120) NOT NULL, campaign_id uuid, next_sequence bigint NOT NULL DEFAULT 1 CHECK (next_sequence >= 1),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  PRIMARY KEY (id,workspace_id), FOREIGN KEY (campaign_id,workspace_id) REFERENCES planning_campaigns(id,workspace_id), CONSTRAINT planning_threads_version_positive CHECK (version >= 1)
);
CREATE INDEX planning_threads_workspace_created_idx ON planning_threads(workspace_id,created_at DESC,id DESC);
CREATE TABLE planning_requests (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, version integer NOT NULL DEFAULT 1,
  actor_id uuid NOT NULL, kind varchar(24) NOT NULL CHECK (kind IN ('chat','angle_suggestion')),
  thread_id uuid, audience_id uuid, state varchar(16) NOT NULL CHECK (state IN ('pending','running','succeeded','failed','unavailable','denied','cancelled')),
  attempt integer NOT NULL DEFAULT 1 CHECK (attempt BETWEEN 1 AND 3), input jsonb NOT NULL CHECK (octet_length(planning_canonical_jsonb(input)) <= 32768),
  input_hash varchar(64) NOT NULL, context_versions jsonb, lease_token uuid, lease_expires_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(), cancel_requested_at timestamptz, error_code varchar(64),
  provider_operation_id varchar(200), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  PRIMARY KEY (id,workspace_id), FOREIGN KEY (thread_id,workspace_id) REFERENCES planning_threads(id,workspace_id), CONSTRAINT planning_requests_version_positive CHECK (version >= 1)
);
ALTER TABLE planning_angles ADD CONSTRAINT planning_angles_request_fk FOREIGN KEY (request_id,workspace_id) REFERENCES planning_requests(id,workspace_id);
CREATE INDEX planning_requests_recovery_idx ON planning_requests(state,next_attempt_at,lease_expires_at);
CREATE INDEX planning_requests_workspace_created_idx ON planning_requests(workspace_id,created_at DESC,id DESC);
CREATE TABLE planning_messages (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, thread_id uuid NOT NULL,
  sequence bigint NOT NULL CHECK (sequence >= 1), role varchar(12) NOT NULL CHECK (role IN ('user','assistant')),
  text varchar(16000) NOT NULL CHECK (length(btrim(text)) > 0), intent varchar(16) NOT NULL CHECK (intent IN ('general','campaign','image','video','script')),
  request_id uuid, reply_to_message_id uuid, created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id,workspace_id), UNIQUE (workspace_id,thread_id,sequence),
  CONSTRAINT planning_messages_thread_fk FOREIGN KEY (thread_id,workspace_id) REFERENCES planning_threads(id,workspace_id),
  CONSTRAINT planning_messages_request_fk FOREIGN KEY (request_id,workspace_id) REFERENCES planning_requests(id,workspace_id),
  CONSTRAINT planning_messages_reply_fk FOREIGN KEY (reply_to_message_id,workspace_id) REFERENCES planning_messages(id,workspace_id)
);
CREATE TABLE planning_message_media (
  workspace_id uuid NOT NULL, message_id uuid NOT NULL, media_id uuid NOT NULL, position integer NOT NULL CHECK (position BETWEEN 0 AND 9),
  PRIMARY KEY (workspace_id,message_id,media_id), UNIQUE (workspace_id,message_id,position),
  FOREIGN KEY (message_id,workspace_id) REFERENCES planning_messages(id,workspace_id)
);
CREATE TABLE planning_request_attempts (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, request_id uuid NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 3), lease_token uuid NOT NULL,
  phase varchar(24) NOT NULL CHECK (phase IN ('prepared','dispatch_possible','completed','confirmed_no_execution','unknown')),
  dispatch_marked_at timestamptz, completed_at timestamptz, remote_operation_id varchar(200), safe_evidence varchar(500),
  billing_reservation_id varchar(200), settlement_state varchar(24) NOT NULL DEFAULT 'not_reserved'
    CHECK (settlement_state IN ('not_reserved','reserved','capture_pending','captured','release_pending','released','unknown')),
  delivery_reference varchar(200), billable_units numeric(18,6), validated_output jsonb,
  started_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz, PRIMARY KEY (id,workspace_id), UNIQUE(workspace_id,request_id,ordinal),
  FOREIGN KEY (request_id,workspace_id) REFERENCES planning_requests(id,workspace_id),
  CHECK (billable_units IS NULL OR billable_units >= 0),
  CONSTRAINT planning_attempt_validated_output_size CHECK (validated_output IS NULL OR octet_length(planning_canonical_jsonb(validated_output)) <= 32768)
);
CREATE TABLE planning_billing_settlement_outbox (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
  request_id uuid NOT NULL, attempt_id uuid NOT NULL, reservation_id varchar(200) NOT NULL,
  action varchar(16) NOT NULL,
  delivery_reference varchar(200), units numeric(18,6), reason varchar(120),
  idempotency_key varchar(200) NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'pending',
  lease_token uuid, lease_expires_at timestamptz, attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
  PRIMARY KEY (id,workspace_id),
  CONSTRAINT planning_billing_settlement_action_check CHECK (action IN ('capture','release','retain')),
  CONSTRAINT planning_billing_settlement_state_check CHECK (state IN ('pending','running','succeeded','unknown')),
  CONSTRAINT planning_billing_settlement_attempts_check CHECK (attempts >= 0),
  CONSTRAINT planning_billing_settlement_capture_evidence CHECK (action <> 'capture' OR (delivery_reference IS NOT NULL AND units IS NOT NULL AND units >= 0)),
  CONSTRAINT planning_billing_settlement_attempt_fk FOREIGN KEY (attempt_id,workspace_id) REFERENCES planning_request_attempts(id,workspace_id),
  CONSTRAINT planning_billing_settlement_request_fk FOREIGN KEY (request_id,workspace_id) REFERENCES planning_requests(id,workspace_id)
);
CREATE UNIQUE INDEX planning_billing_settlement_attempt_action_unique
  ON planning_billing_settlement_outbox(workspace_id,attempt_id,action);
CREATE UNIQUE INDEX planning_billing_settlement_idempotency_unique
  ON planning_billing_settlement_outbox(workspace_id,idempotency_key);
CREATE INDEX planning_billing_settlement_recovery_idx
  ON planning_billing_settlement_outbox(state,lease_expires_at,created_at);
CREATE TABLE planning_suggestion_results (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, request_id uuid NOT NULL,
  suggestions jsonb NOT NULL CHECK (octet_length(planning_canonical_jsonb(suggestions)) <= 32768), adapter_id varchar(120) NOT NULL, model_id varchar(120) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (id,workspace_id), UNIQUE (workspace_id,request_id),
  FOREIGN KEY (request_id,workspace_id) REFERENCES planning_requests(id,workspace_id)
);
CREATE TABLE planning_suggestion_acceptances (
  workspace_id uuid NOT NULL, result_id uuid NOT NULL, suggestion_index integer NOT NULL CHECK (suggestion_index BETWEEN 0 AND 4),
  angle_id uuid NOT NULL, actor_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,result_id,suggestion_index), FOREIGN KEY (result_id,workspace_id) REFERENCES planning_suggestion_results(id,workspace_id),
  FOREIGN KEY (angle_id,workspace_id) REFERENCES planning_angles(id,workspace_id)
);
CREATE TABLE planning_proposals (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, version integer NOT NULL DEFAULT 1,
  thread_id uuid NOT NULL, request_id uuid NOT NULL, message_id uuid NOT NULL, draft_payload jsonb NOT NULL CHECK (octet_length(planning_canonical_jsonb(draft_payload)) <= 32768),
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version = 1), state varchar(16) NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','accepted','rejected','superseded')),
  accepted_campaign_id uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  PRIMARY KEY (id,workspace_id), FOREIGN KEY (thread_id,workspace_id) REFERENCES planning_threads(id,workspace_id),
  FOREIGN KEY (request_id,workspace_id) REFERENCES planning_requests(id,workspace_id), FOREIGN KEY (message_id,workspace_id) REFERENCES planning_messages(id,workspace_id),
  FOREIGN KEY (accepted_campaign_id,workspace_id) REFERENCES planning_campaigns(id,workspace_id),
  CONSTRAINT planning_proposals_version_positive CHECK (version >= 1)
);
CREATE TABLE planning_idempotency (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, actor_id uuid NOT NULL,
  operation varchar(100) NOT NULL, key uuid NOT NULL, input_hash varchar(64) NOT NULL, result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
  PRIMARY KEY (id,workspace_id), UNIQUE (workspace_id,actor_id,operation,key)
);
CREATE TABLE planning_preferences (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, version integer NOT NULL DEFAULT 1,
  people varchar(12) NOT NULL DEFAULT 'anyone' CHECK (people IN ('anyone','women','men')),
  business_name varchar(12) NOT NULL DEFAULT 'sometimes' CHECK (business_name IN ('never','sometimes','always')),
  influencers varchar(12) NOT NULL DEFAULT 'sometimes' CHECK (influencers IN ('never','sometimes','often')),
  caption_style varchar(16) NOT NULL DEFAULT 'classic' CHECK (caption_style IN ('classic','outline','yellow_pop','headline','off')),
  text_styles jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(text_styles)='array' AND jsonb_array_length(text_styles)<=7),
  tiktok_ai_label boolean NOT NULL DEFAULT false, warmed_ad_label boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  PRIMARY KEY (id,workspace_id), UNIQUE (workspace_id), CONSTRAINT planning_preferences_version_positive CHECK (version >= 1),
  CHECK (text_styles <@ '["tiktok_classic","bold_impact","snapchat","white_box","yellow_pop","clean_karaoke","script_playful"]'::jsonb)
);
CREATE TABLE planning_relay_policies (
  workspace_id uuid NOT NULL, place varchar(24) NOT NULL CHECK (place IN ('tiktok_direct','tiktok_inbox','instagram','youtube','warmed_tiktok','warmed_instagram','linkedin')),
  enabled boolean NOT NULL DEFAULT false, daily_limit integer NOT NULL DEFAULT 1 CHECK (daily_limit BETWEEN 1 AND 10), version integer NOT NULL DEFAULT 1 CONSTRAINT planning_relay_policy_version_positive CHECK (version>=1),
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid NOT NULL, PRIMARY KEY (workspace_id,place)
);
CREATE TABLE planning_recommendation_receipts (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, request_key uuid NOT NULL,
  input_hash varchar(64) NOT NULL, recommendation_id uuid NOT NULL, source_version varchar(120) NOT NULL,
  campaign_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (id,workspace_id),
  UNIQUE (workspace_id,request_key), FOREIGN KEY (campaign_id,workspace_id) REFERENCES planning_campaigns(id,workspace_id)
);
